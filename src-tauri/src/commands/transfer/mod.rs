use crate::commands::db::resolve_connection_credentials;
use crate::models::transfer::{
    SqlExportOptions, SqlExportResult, SqlImportOptions, SqlImportResult, SqlSecurityScanReport,
};
use crate::models::{
    ExportOptions, ExportResult, ImportOptions, ImportPreview, ImportResult, TableMetadata,
};
use crate::services::connection_store::ConnectionStore;
use crate::services::data_transfer::{
    add_transfer_job_connection, cancel_transfer_job, export_data_with_progress_impl,
    import_data_impl, preview_import_file_impl, register_transfer_job, TransferJobGuard,
};
use crate::services::path_guard::validate_safe_transfer_path;
use crate::services::sql_transfer::{
    export_sql_with_progress_impl, import_sql_with_connector_impl, scan_sql_files_security_impl,
    SqlConnectionConnector,
};
use crate::services::table_list::get_table_list_metadata_impl;
use crate::session::SessionManager;
use tauri::{AppHandle, Emitter, State};

const ALLOWED_DATA_EXTS: &[&str] = &[
    "csv", "tsv", "json", "ndjson", "jsonl", "sql", "txt", "gz", "gzip", "zst", "zstd",
];
const ALLOWED_SQL_EXTS: &[&str] = &["sql", "dump", "txt", "gz", "gzip", "zst", "zstd"];

async fn resolve_connection_for_db(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    database: Option<&str>,
) -> Result<(crate::models::ConnectionConfig, Option<String>), String> {
    let (mut config, password) = resolve_connection_credentials(store, session_mgr, connection_id)
        .await
        .map_err(|e| e.to_string())?;
    if !matches!(
        config.driver,
        crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
    ) {
        if let Some(db) = database.map(str::trim).filter(|d| !d.is_empty()) {
            config.database = db.to_string();
        }
    }
    Ok((config, password))
}

mod data_io;
mod file_io;
mod sql_dump;

pub use data_io::*;
pub use file_io::*;
pub use sql_dump::*;
