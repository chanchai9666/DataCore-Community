pub mod commands;
pub mod drivers;
pub mod error;
pub mod menu;
pub mod models;
pub mod services;
pub mod session;

pub use commands::*;
pub use drivers::*;
pub use error::*;
pub use models::*;
pub use services::*;
pub use session::*;
use tauri::{Emitter, Manager};

macro_rules! define_ipc_commands {
    ($($cmd:ident),* $(,)?) => {
        /// Complete list of all registered Tauri IPC command names (single source of truth).
        pub const ALL_IPC_COMMANDS: &[&str] = &[
            $(stringify!($cmd)),*
        ];

        fn build_raw_invoke_handler(
        ) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
            tauri::generate_handler![
                $($cmd),*
            ]
        }
    };
}

define_ipc_commands![
    test_connection,
    get_connections,
    save_connection,
    delete_connection,
    duplicate_connection,
    has_stored_password,
    delete_stored_password,
    open_session,
    close_session,
    disconnect_connection,
    get_server_profile,
    get_idle_disconnect_minutes,
    set_idle_disconnect_minutes,
    touch_session_activity,
    execute_query,
    fetch_table_data,
    count_table_rows,
    fetch_table_data_keyset,
    cancel_query,
    set_autocommit,
    commit_transaction,
    rollback_transaction,
    get_schema_tree,
    fetch_database_schema_tree,
    get_object_ddl,
    get_routine_parameters,
    execute_metadata_query,
    set_session_password,
    clear_session_password,
    preview_import_file,
    check_is_pg_binary_dump,
    scan_sql_import_security,
    export_data,
    import_data,
    get_table_list_metadata,
    export_sql,
    import_sql,
    cancel_transfer,
    save_text_file,
    save_base64_binary_file,
    read_file_as_base64,
    read_text_file,
    get_workspace_state,
    save_workspace_state,
    clear_workspace_state,
];

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let raw_handler = build_raw_invoke_handler();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app_menu = menu::build_app_menu(app.handle())?;
            app.set_menu(app_menu)?;

            // Background idle connection reaper (runs every 30s)
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30));
                ticker.tick().await; // skip immediate tick on startup
                loop {
                    ticker.tick().await;
                    let timeout_minutes = app_handle
                        .try_state::<AppPreferencesService>()
                        .map(|p| p.get_idle_disconnect_minutes())
                        .unwrap_or(0);
                    if timeout_minutes == 0 {
                        continue;
                    }
                    let (Some(store), Some(session_mgr)) = (
                        app_handle.try_state::<ConnectionStore>(),
                        app_handle.try_state::<SessionManager>(),
                    ) else {
                        continue;
                    };
                    let disconnected = reap_idle_connections_impl(
                        store.inner(),
                        session_mgr.inner(),
                        timeout_minutes,
                        current_epoch_secs(),
                    )
                    .await;
                    for item in disconnected {
                        let _ = app_handle.emit("session://idle-disconnected", item);
                    }
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if menu::is_known_menu_action(id) {
                let _ = app.emit("menu://action", id);
            }
        })
        .manage(AppPreferencesService::default())
        .manage(ConnectionStore::default())
        .manage(SessionManager::default())
        .manage(WorkspaceStore::default())
        .invoke_handler(raw_handler)
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_community_ipc_command_count() {
        assert_eq!(ALL_IPC_COMMANDS.len(), 45);
    }
}
