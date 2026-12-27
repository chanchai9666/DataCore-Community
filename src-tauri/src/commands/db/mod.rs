use crate::drivers::{RoutineParameter, SchemaNode};
use crate::error::AppError;
use crate::models::{CellValue, ConnectionConfig, QueryResult, WorkspaceState};
use crate::services::{AppPreferencesService, ConnectionStore, WorkspaceStore};
use crate::session::SessionManager;
use tauri::State;

mod connection_session;
mod query_exec;
mod schema_metadata;

pub use connection_session::{
    clear_session_password_impl, close_session_impl, delete_connection_impl,
    disconnect_connection_impl, duplicate_connection_impl, get_connections_impl,
    get_server_profile_impl, open_session_impl, reap_idle_connections_impl,
    resolve_connection_credentials, save_connection_impl, set_session_password_impl,
    test_connection_impl, IdleDisconnectedConnection,
};
#[cfg(test)]
pub(crate) use query_exec::is_streaming_read_query;
pub use query_exec::{
    cancel_query_impl, commit_transaction_impl, count_table_rows_impl, enforce_query_result_cap,
    execute_query_impl, execute_query_with_cap, execute_query_with_options, fetch_table_data_impl,
    fetch_table_data_keyset_impl, fetch_table_data_with_sort_rules_impl, rollback_transaction_impl,
    set_autocommit_impl, KeysetTableQueryParams, TableDataQueryParams, DEFAULT_QUERY_BYTE_CAP,
    DEFAULT_QUERY_ROW_CAP, STREAM_CHUNK_ROWS,
};
pub use schema_metadata::{
    execute_metadata_query_for_db_impl, execute_metadata_query_impl,
    fetch_database_schema_tree_impl, get_object_ddl_for_db_impl,
    get_object_ddl_for_db_with_identity_impl, get_object_ddl_impl, get_routine_parameters_impl,
    get_schema_tree_impl,
};

#[tauri::command]
pub async fn test_connection(
    store: State<'_, ConnectionStore>,
    config: ConnectionConfig,
    password: Option<String>,
) -> Result<u64, String> {
    test_connection_impl(&store, &config, password.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_connections(
    store: State<'_, ConnectionStore>,
) -> Result<Vec<ConnectionConfig>, String> {
    get_connections_impl(&store).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_connection(
    store: State<'_, ConnectionStore>,
    session_manager: State<'_, SessionManager>,
    config: ConnectionConfig,
    password: Option<String>,
) -> Result<(), String> {
    let store = store.inner().clone();
    let conn_id = config.id.clone();
    let password = password.map(zeroize::Zeroizing::new);
    tokio::task::spawn_blocking(move || {
        save_connection_impl(&store, &config, password.as_ref().map(|p| p.as_str()))
    })
    .await
    .map_err(|e| format!("Save connection task failed: {}", e))?
    .map_err(|e| e.to_string())?;
    session_manager.evict_metadata_session(&conn_id).await;
    Ok(())
}

#[tauri::command]
pub async fn delete_connection(
    store: State<'_, ConnectionStore>,
    session_manager: State<'_, SessionManager>,
    connection_id: String,
) -> Result<(), String> {
    let store = store.inner().clone();
    let conn_id = connection_id.clone();
    tokio::task::spawn_blocking(move || delete_connection_impl(&store, &conn_id))
        .await
        .map_err(|e| format!("Delete connection task failed: {}", e))?
        .map_err(|e| e.to_string())?;
    let _ = session_manager
        .close_sessions_for_connection(&connection_id)
        .await;
    Ok(())
}

#[tauri::command]
pub async fn has_stored_password(
    store: State<'_, ConnectionStore>,
    connection_id: String,
) -> Result<bool, String> {
    let store = store.inner().clone();
    tokio::task::spawn_blocking(move || store.get_password(&connection_id).map(|opt| opt.is_some()))
        .await
        .map_err(|e| format!("Vault read task failed: {}", e))?
        .map_err(|e| e.to_string())
}

pub fn delete_stored_password_impl(
    store: &ConnectionStore,
    connection_id: &str,
) -> Result<(), AppError> {
    store.delete_password(connection_id)
}

#[tauri::command]
pub async fn delete_stored_password(
    store: State<'_, ConnectionStore>,
    connection_id: String,
) -> Result<(), String> {
    let store = store.inner().clone();
    tokio::task::spawn_blocking(move || delete_stored_password_impl(&store, &connection_id))
        .await
        .map_err(|e| format!("Vault delete task failed: {}", e))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn duplicate_connection(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    source_connection_id: String,
    new_name: Option<String>,
) -> Result<ConnectionConfig, String> {
    duplicate_connection_impl(
        &store,
        &session_mgr,
        &source_connection_id,
        new_name.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_session(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    tab_id: String,
    database: Option<String>,
) -> Result<(), String> {
    open_session_impl(
        &store,
        &session_mgr,
        &connection_id,
        &tab_id,
        database.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_session(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
) -> Result<(), String> {
    close_session_impl(&session_mgr, &tab_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn disconnect_connection(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
) -> Result<usize, String> {
    disconnect_connection_impl(&store, &session_mgr, &connection_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_idle_disconnect_minutes(
    prefs: State<'_, AppPreferencesService>,
) -> Result<u32, String> {
    Ok(prefs.get_idle_disconnect_minutes())
}

#[tauri::command]
pub async fn set_idle_disconnect_minutes(
    prefs: State<'_, AppPreferencesService>,
    session_mgr: State<'_, SessionManager>,
    minutes: u32,
) -> Result<u32, String> {
    let updated = prefs
        .set_idle_disconnect_minutes(minutes)
        .map_err(|e| e.to_string())?;
    session_mgr.touch_activity();
    Ok(updated)
}

#[tauri::command]
pub async fn touch_session_activity(session_mgr: State<'_, SessionManager>) -> Result<(), String> {
    session_mgr.touch_activity();
    Ok(())
}

#[tauri::command]
pub async fn execute_query(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
    sql: String,
    max_rows: Option<u32>,
) -> Result<QueryResult, String> {
    execute_query_with_options(&session_mgr, &tab_id, &sql, max_rows.map(|n| n as usize))
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn fetch_table_data(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
    schema: Option<String>,
    table: String,
    limit: u32,
    offset: u32,
    filter: Option<String>,
    sort_col: Option<String>,
    sort_dir: Option<String>,
    skip_count: Option<bool>,
    sort_rules: Option<Vec<crate::drivers::traits::SortRule>>,
) -> Result<QueryResult, String> {
    let effective_rules = match sort_rules {
        Some(rules) if !rules.is_empty() => rules,
        _ => crate::drivers::traits::single_sort_rules(sort_col.as_deref(), sort_dir.as_deref()),
    };
    fetch_table_data_with_sort_rules_impl(
        &session_mgr,
        &tab_id,
        TableDataQueryParams {
            schema: schema.as_deref(),
            table: &table,
            limit,
            offset,
            filter: filter.as_deref(),
            sort_col: None,
            sort_dir: None,
        },
        &effective_rules,
        skip_count.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn count_table_rows(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
    schema: Option<String>,
    table: String,
    filter: Option<String>,
    driver: Option<String>,
) -> Result<u64, String> {
    count_table_rows_impl(
        &session_mgr,
        &tab_id,
        schema.as_deref(),
        &table,
        filter.as_deref(),
        driver.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn fetch_table_data_keyset(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
    schema: Option<String>,
    table: String,
    limit: u32,
    filter: Option<String>,
    key_columns: Vec<String>,
    cursor_values: Option<Vec<CellValue>>,
    direction: Option<String>,
    sort_dir: Option<String>,
    driver: Option<String>,
) -> Result<QueryResult, String> {
    fetch_table_data_keyset_impl(
        &session_mgr,
        &tab_id,
        KeysetTableQueryParams {
            schema: schema.as_deref(),
            table: &table,
            limit,
            filter: filter.as_deref(),
            key_columns,
            cursor_values,
            direction: direction.as_deref(),
            sort_dir: sort_dir.as_deref(),
            driver: driver.as_deref(),
        },
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cancel_query(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
) -> Result<(), String> {
    cancel_query_impl(&session_mgr, &tab_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_autocommit(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
    enabled: bool,
) -> Result<(), String> {
    set_autocommit_impl(&session_mgr, &tab_id, enabled)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn commit_transaction(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
) -> Result<(), String> {
    commit_transaction_impl(&session_mgr, &tab_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rollback_transaction(
    session_mgr: State<'_, SessionManager>,
    tab_id: String,
) -> Result<(), String> {
    rollback_transaction_impl(&session_mgr, &tab_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_schema_tree(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
) -> Result<Vec<SchemaNode>, String> {
    get_schema_tree_impl(&store, &session_mgr, &connection_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fetch_database_schema_tree(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    database: String,
) -> Result<Vec<SchemaNode>, String> {
    fetch_database_schema_tree_impl(&store, &session_mgr, &connection_id, &database)
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn get_object_ddl(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    schema: Option<String>,
    object_name: String,
    object_type: String,
    database: Option<String>,
    identity_args: Option<String>,
) -> Result<String, String> {
    get_object_ddl_for_db_with_identity_impl(
        &store,
        &session_mgr,
        &connection_id,
        schema.as_deref(),
        &object_name,
        &object_type,
        database.as_deref(),
        identity_args.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn get_routine_parameters(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    schema: Option<String>,
    name: String,
    routine_type: String,
    identity_args: Option<String>,
    database: Option<String>,
) -> Result<Vec<RoutineParameter>, String> {
    get_routine_parameters_impl(
        &store,
        &session_mgr,
        &connection_id,
        schema.as_deref(),
        &name,
        &routine_type,
        identity_args.as_deref(),
        database.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn execute_metadata_query(
    store: State<'_, ConnectionStore>,
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    sql: String,
    database: Option<String>,
) -> Result<QueryResult, String> {
    execute_metadata_query_for_db_impl(
        &store,
        &session_mgr,
        &connection_id,
        &sql,
        database.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_session_password(
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
    password: String,
) -> Result<(), String> {
    set_session_password_impl(&session_mgr, &connection_id, &password)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clear_session_password(
    session_mgr: State<'_, SessionManager>,
    connection_id: String,
) -> Result<(), String> {
    clear_session_password_impl(&session_mgr, &connection_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_workspace_state(
    workspace_store: State<'_, WorkspaceStore>,
) -> Result<Option<WorkspaceState>, String> {
    let store = workspace_store.inner().clone();
    tokio::task::spawn_blocking(move || store.load())
        .await
        .map_err(|e| format!("Workspace load task failed: {}", e))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_workspace_state(
    workspace_store: State<'_, WorkspaceStore>,
    state: WorkspaceState,
) -> Result<(), String> {
    let store = workspace_store.inner().clone();
    tokio::task::spawn_blocking(move || store.save(&state))
        .await
        .map_err(|e| format!("Workspace save task failed: {}", e))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clear_workspace_state(
    workspace_store: State<'_, WorkspaceStore>,
) -> Result<(), String> {
    let store = workspace_store.inner().clone();
    tokio::task::spawn_blocking(move || store.clear())
        .await
        .map_err(|e| format!("Workspace clear task failed: {}", e))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_server_profile(
    session_manager: State<'_, SessionManager>,
    connection_id: String,
) -> Result<Option<crate::drivers::capabilities::ServerProfile>, String> {
    Ok(get_server_profile_impl(&session_manager, &connection_id).await)
}
