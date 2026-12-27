use super::*;

#[tauri::command]
pub async fn get_table_list_metadata(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    schema: Option<String>,
    database: Option<String>,
) -> Result<Vec<TableMetadata>, String> {
    let target_db = database.as_deref().map(str::trim).filter(|d| !d.is_empty());
    let config = store
        .get(&connection_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Connection '{}' not found", connection_id))?;

    if let Some(db) = target_db {
        if let Some(conn) = session_mgr
            .get_db_metadata_session(&connection_id, db)
            .await
        {
            if let Ok(meta) =
                get_table_list_metadata_impl(conn.as_ref(), config.driver, schema.as_deref()).await
            {
                return Ok(meta);
            }
        }
        let (config, password) =
            resolve_connection_for_db(&store, &session_mgr, &connection_id, Some(db)).await?;
        let conn = SessionManager::create_connection(&config, password.as_deref())
            .await
            .map_err(|e| e.to_string())?;
        session_mgr
            .cache_db_metadata_session(&connection_id, db, conn.clone())
            .await;
        return get_table_list_metadata_impl(conn.as_ref(), config.driver, schema.as_deref())
            .await
            .map_err(|e| e.to_string());
    }

    if let Some(conn) = session_mgr.get_connection_session(&connection_id).await {
        if let Ok(meta) =
            get_table_list_metadata_impl(conn.as_ref(), config.driver, schema.as_deref()).await
        {
            return Ok(meta);
        }
        session_mgr.evict_metadata_session(&connection_id).await;
    }
    let (config, password) =
        resolve_connection_for_db(&store, &session_mgr, &connection_id, None).await?;
    let conn = SessionManager::create_connection(&config, password.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    session_mgr
        .cache_metadata_session(&connection_id, conn.clone())
        .await;

    get_table_list_metadata_impl(conn.as_ref(), config.driver, schema.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn preview_import_file(
    file_path: String,
    delimiter: Option<char>,
) -> Result<ImportPreview, String> {
    let safe_path = validate_safe_transfer_path(&file_path, ALLOWED_DATA_EXTS)?;
    let safe_str = safe_path.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || preview_import_file_impl(&safe_str, delimiter))
        .await
        .map_err(|e| format!("Preview task failed: {}", e))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_is_pg_binary_dump(file_path: String) -> Result<bool, String> {
    let safe_path = validate_safe_transfer_path(&file_path, ALLOWED_SQL_EXTS)?;
    tokio::task::spawn_blocking(move || {
        crate::services::data_transfer::is_pg_custom_binary_dump(&safe_path)
    })
    .await
    .map_err(|e| format!("Dump inspection failed: {}", e))
}

#[tauri::command]
pub async fn scan_sql_import_security(
    file_paths: Vec<String>,
) -> Result<SqlSecurityScanReport, String> {
    let mut safe_paths = Vec::with_capacity(file_paths.len());
    for p in &file_paths {
        safe_paths.push(validate_safe_transfer_path(p, ALLOWED_SQL_EXTS)?);
    }
    tokio::task::spawn_blocking(move || scan_sql_files_security_impl(&safe_paths))
        .await
        .map_err(|e| format!("SQL security scan task failed: {}", e))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn export_data(
    app: AppHandle,
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    sql: String,
    file_path: String,
    options: ExportOptions,
    database: Option<String>,
) -> Result<ExportResult, String> {
    let _op_guard = session_mgr.begin_activity_guard();
    let _job_guard = TransferJobGuard::new(options.job_id.clone());
    let safe_path = validate_safe_transfer_path(&file_path, ALLOWED_DATA_EXTS)?;
    let safe_str = safe_path.to_string_lossy().to_string();

    let (config, password) =
        resolve_connection_for_db(&store, &session_mgr, &connection_id, database.as_deref())
            .await?;
    let conn = SessionManager::create_connection(&config, password.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    if let Some(ref jid) = options.job_id {
        register_transfer_job(jid, conn.clone());
    }

    let on_progress = move |progress| {
        let _ = app.emit("transfer://progress", progress);
    };

    export_data_with_progress_impl(conn.as_ref(), &sql, &safe_str, &options, Some(on_progress))
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn import_data(
    app: AppHandle,
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    table: String,
    options: ImportOptions,
    database: Option<String>,
) -> Result<ImportResult, String> {
    let _op_guard = session_mgr.begin_activity_guard();
    let _job_guard = TransferJobGuard::new(options.job_id.clone());
    let safe_path = validate_safe_transfer_path(&options.file_path, ALLOWED_DATA_EXTS)?;
    let mut options = options;
    options.file_path = safe_path.to_string_lossy().to_string();

    let (config, password) =
        resolve_connection_for_db(&store, &session_mgr, &connection_id, database.as_deref())
            .await?;
    if config.read_only.unwrap_or(false) {
        return Err("Connection is in read-only mode. Import operations are disabled.".to_string());
    }
    let conn = SessionManager::create_connection(&config, password.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    let dialect = config.driver.as_dialect_str();

    let on_progress = move |progress| {
        let _ = app.emit("transfer://progress", progress);
    };

    if let Some(ref jid) = options.job_id {
        register_transfer_job(jid, conn.clone());
    }

    import_data_impl(conn.as_ref(), &table, &options, dialect, Some(on_progress))
        .await
        .map_err(|e| e.to_string())
}
