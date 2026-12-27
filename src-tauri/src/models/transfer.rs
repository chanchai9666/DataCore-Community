use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransferFormat {
    Csv,
    Json,
    Sql,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum JsonStructure {
    Array,
    Ndjson,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ImportErrorPolicy {
    Abort,
    Skip,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ImportMode {
    Atomic,
    Chunked,
    Staging,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ImportPreview {
    pub detected_delimiter: char,
    pub headers: Vec<String>,
    pub preview_rows: Vec<Vec<String>>,
    pub total_preview_rows: usize,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ExportOptions {
    pub format: TransferFormat,
    #[serde(default)]
    pub delimiter: Option<char>,
    #[serde(default = "default_true")]
    pub include_headers: bool,
    #[serde(default)]
    pub json_structure: Option<JsonStructure>,
    #[serde(default, alias = "job_id", alias = "jobId")]
    pub job_id: Option<String>,
    #[serde(default, alias = "useNativeCopy")]
    pub use_native_copy: Option<bool>,
    #[serde(default, alias = "totalRows")]
    pub total_rows: Option<usize>,
    #[serde(default, alias = "tableName")]
    pub table_name: Option<String>,
    #[serde(default, alias = "schemaName")]
    pub schema_name: Option<String>,
    #[serde(default, alias = "maskPii")]
    pub mask_pii: Option<bool>,
    #[serde(default, alias = "maskRules")]
    pub mask_rules: Option<std::collections::HashMap<String, String>>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ExportResult {
    pub total_rows: usize,
    pub file_size_bytes: u64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ColumnMapping {
    pub source_column: String,
    pub target_column: String,
    #[serde(default)]
    pub target_type: Option<String>,
}

fn default_error_policy() -> ImportErrorPolicy {
    ImportErrorPolicy::Abort
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ImportOptions {
    pub file_path: String,
    pub format: TransferFormat,
    #[serde(default)]
    pub delimiter: Option<char>,
    #[serde(default = "default_true")]
    pub has_headers: bool,
    pub column_mappings: Vec<ColumnMapping>,
    #[serde(default = "default_error_policy")]
    pub error_policy: ImportErrorPolicy,
    #[serde(default)]
    pub batch_size: Option<usize>,
    #[serde(default)]
    pub treat_empty_as_null: Option<bool>,
    #[serde(default)]
    pub job_id: Option<String>,
    #[serde(default, alias = "importMode")]
    pub import_mode: Option<ImportMode>,
    #[serde(default, alias = "chunkCommitRows")]
    pub chunk_commit_rows: Option<usize>,
    #[serde(default, alias = "resumeFromCheckpoint")]
    pub resume_from_checkpoint: Option<bool>,
    #[serde(default, alias = "useNativeCopy")]
    pub use_native_copy: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ImportResult {
    pub total_rows: usize,
    pub imported_rows: usize,
    pub skipped_rows: usize,
    pub elapsed_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rejects_file_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Default)]
pub struct TransferProgress {
    pub current_row: usize,
    pub total_rows: Option<usize>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows_processed: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows_imported: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes_written: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_file_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_files: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TableMetadata {
    pub name: String,
    #[serde(alias = "approx_row_count")]
    pub approx_row_count: i64,
    #[serde(alias = "data_size_bytes")]
    pub data_size_bytes: u64,
    #[serde(alias = "index_size_bytes")]
    pub index_size_bytes: u64,
    #[serde(alias = "total_size_bytes")]
    pub total_size_bytes: u64,
    pub engine: Option<String>,
    pub collation: Option<String>,
    pub comment: Option<String>,
    #[serde(alias = "created_at")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", alias = "dead_rows")]
    pub dead_rows: Option<i64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        alias = "free_size_bytes"
    )]
    pub free_size_bytes: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlExportOptions {
    #[serde(alias = "connection_id")]
    pub connection_id: String,
    #[serde(default)]
    pub database: Option<String>,
    pub schema: Option<String>,
    pub tables: Vec<String>,
    #[serde(alias = "file_path")]
    pub file_path: String,
    #[serde(alias = "include_drop_table")]
    pub include_drop_table: bool,
    #[serde(alias = "include_structure")]
    pub include_structure: bool,
    #[serde(alias = "include_data")]
    pub include_data: bool,
    #[serde(default, alias = "batch_size")]
    pub batch_size: Option<usize>,
    #[serde(default, alias = "job_id")]
    pub job_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlImportOptions {
    #[serde(alias = "connection_id")]
    pub connection_id: String,
    #[serde(default)]
    pub database: Option<String>,
    pub schema: Option<String>,
    #[serde(alias = "file_path")]
    pub file_path: String,
    #[serde(alias = "error_policy")]
    pub error_policy: String, // "abort" | "continue"
    #[serde(default, alias = "job_id")]
    pub job_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlExportResult {
    #[serde(alias = "total_tables")]
    pub total_tables: usize,
    #[serde(alias = "total_rows")]
    pub total_rows: usize,
    #[serde(alias = "file_size_bytes")]
    pub file_size_bytes: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SqlImportResult {
    #[serde(alias = "total_statements")]
    pub total_statements: usize,
    #[serde(alias = "successful_statements")]
    pub successful_statements: usize,
    #[serde(alias = "failed_statements")]
    pub failed_statements: usize,
    #[serde(default, alias = "total_rows_affected")]
    pub total_rows_affected: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SecurityFindingSeverity {
    Blocked,
    Warning,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecurityFinding {
    pub severity: SecurityFindingSeverity,
    pub category: String,
    pub line_number: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    pub snippet: String,
    pub message: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlSecurityScanReport {
    pub files_scanned: usize,
    pub total_findings: usize,
    pub has_blocked_statements: bool,
    #[serde(default)]
    pub findings: Vec<SecurityFinding>,
    #[serde(default)]
    pub truncated_findings_count: usize,
}
