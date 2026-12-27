use super::*;

#[tauri::command]
pub async fn export_sql(
    app: AppHandle,
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    options: SqlExportOptions,
) -> Result<SqlExportResult, String> {
    let _op_guard = session_mgr.begin_activity_guard();
    let _job_guard = TransferJobGuard::new(options.job_id.clone());
    let safe_path = validate_safe_transfer_path(&options.file_path, ALLOWED_SQL_EXTS)?;
    let mut options = options;
    options.file_path = safe_path.to_string_lossy().to_string();

    let (config, password) = resolve_connection_for_db(
        &store,
        &session_mgr,
        &options.connection_id,
        options.database.as_deref(),
    )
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

    export_sql_with_progress_impl(conn.as_ref(), config.driver, &options, Some(on_progress))
        .await
        .map_err(|e| e.to_string())
}

struct SessionSqlConnector {
    config: crate::models::ConnectionConfig,
    password: Option<zeroize::Zeroizing<String>>,
    job_id: Option<String>,
}

#[async_trait::async_trait]
impl SqlConnectionConnector for SessionSqlConnector {
    async fn connect_database(
        &self,
        database: &str,
    ) -> Result<std::sync::Arc<dyn crate::drivers::DatabaseConnection>, crate::error::AppError>
    {
        let mut next_config = self.config.clone();
        if !matches!(
            next_config.driver,
            crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
        ) {
            next_config.database = database.to_string();
        }
        let new_conn = SessionManager::create_connection(
            &next_config,
            self.password.as_deref().map(String::as_str),
        )
        .await?;
        if let Some(ref jid) = self.job_id {
            add_transfer_job_connection(jid, new_conn.clone());
        }
        Ok(new_conn)
    }

    fn current_database(&self) -> Option<String> {
        Some(self.config.database.clone())
    }
}

#[tauri::command]
pub async fn import_sql(
    app: AppHandle,
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    options: SqlImportOptions,
) -> Result<SqlImportResult, String> {
    let _op_guard = session_mgr.begin_activity_guard();
    let _job_guard = TransferJobGuard::new(options.job_id.clone());
    let safe_path = validate_safe_transfer_path(&options.file_path, ALLOWED_SQL_EXTS)?;
    let mut options = options;
    options.file_path = safe_path.to_string_lossy().to_string();

    let (config, password) = resolve_connection_for_db(
        &store,
        &session_mgr,
        &options.connection_id,
        options.database.as_deref(),
    )
    .await?;
    if config.read_only.unwrap_or(false) {
        return Err(
            "Connection is in read-only mode. SQL script execution is disabled.".to_string(),
        );
    }
    let conn = SessionManager::create_connection(&config, password.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    let on_progress = move |progress| {
        let _ = app.emit("transfer://progress", progress);
    };

    if let Some(ref jid) = options.job_id {
        register_transfer_job(jid, conn.clone());
    }

    let connector = SessionSqlConnector {
        config: config.clone(),
        password: password.clone().map(zeroize::Zeroizing::new),
        job_id: options.job_id.clone(),
    };
    import_sql_with_connector_impl(conn, &options, Some(&connector), Some(on_progress))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cancel_transfer(job_id: String) -> Result<bool, String> {
    Ok(cancel_transfer_job(&job_id).await)
}
