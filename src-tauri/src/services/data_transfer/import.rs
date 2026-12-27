use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::time::Instant;

use super::*;
use crate::drivers::DatabaseConnection;
use crate::error::AppError;
use crate::models::{
    ImportErrorPolicy, ImportMode, ImportOptions, ImportResult, TransferFormat, TransferProgress,
};
use crate::services::transfer_checkpoint::{
    load_checkpoint, remove_checkpoint, save_checkpoint, ImportCheckpoint, RejectsWriter,
};
use crate::services::transfer_compression::open_decompressed_reader;

const MAX_IMPORT_RECORD_BYTES: usize = 32 * 1024 * 1024;
const CSV_READER_BUFFER_CAPACITY: usize = 8 * 1024;
const DEFAULT_MAX_IMPORT_STMT_BYTES: usize = 2 * 1024 * 1024;
const JSON_SCANNER_BUF_CAPACITY: usize = 256 * 1024;

/// Caps bytes pulled from an underlying reader while parsing a single CSV record
/// so `csv::Reader` cannot allocate unbounded memory on a giant line or unclosed quote.
struct RecordBoundedReader<R: Read> {
    inner: R,
    bytes_since_reset: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    limit_exceeded: std::sync::Arc<std::sync::atomic::AtomicBool>,
    max_read_bytes: usize,
}

impl<R: Read> RecordBoundedReader<R> {
    fn new(
        inner: R,
        max_record_bytes: usize,
    ) -> (
        Self,
        std::sync::Arc<std::sync::atomic::AtomicUsize>,
        std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) {
        let bytes_since_reset = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let limit_exceeded = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let reader = Self {
            inner,
            bytes_since_reset: std::sync::Arc::clone(&bytes_since_reset),
            limit_exceeded: std::sync::Arc::clone(&limit_exceeded),
            // Allow one csv::Reader internal buffer refill beyond max_record_bytes so
            // multi-row reads into the 8 KiB buffer never trigger false positives.
            max_read_bytes: max_record_bytes.saturating_add(CSV_READER_BUFFER_CAPACITY),
        };
        (reader, bytes_since_reset, limit_exceeded)
    }
}

impl<R: Read> Read for RecordBoundedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let used = self
            .bytes_since_reset
            .load(std::sync::atomic::Ordering::Relaxed);
        if used > self.max_read_bytes {
            self.limit_exceeded
                .store(true, std::sync::atomic::Ordering::Relaxed);
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "CSV record exceeds maximum allowed size",
            ));
        }
        let remaining_plus_one = self.max_read_bytes.saturating_sub(used).saturating_add(1);
        let to_read = buf.len().min(remaining_plus_one);
        let n = self.inner.read(&mut buf[..to_read])?;
        if n == 0 {
            return Ok(0);
        }
        let next = self
            .bytes_since_reset
            .fetch_add(n, std::sync::atomic::Ordering::Relaxed)
            .saturating_add(n);
        if next > self.max_read_bytes {
            self.limit_exceeded
                .store(true, std::sync::atomic::Ordering::Relaxed);
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "CSV record exceeds maximum allowed size",
            ));
        }
        Ok(n)
    }
}

/// Typed import cell distinguishing true JSON `null` from a JSON string literal (such as `"Null"` or `""`)
/// and raw CSV string fields.
#[derive(Debug, Clone, PartialEq, Eq)]
enum ImportCell {
    /// Explicit JSON `null` or missing key -> ALWAYS SQL `NULL`.
    Null,
    /// Explicit JSON string value (e.g., `"Null"`, `""`, `"hello"`) -> never coerced from `"Null"` to SQL `NULL`.
    JsonString(String),
    /// Raw text value (from CSV or JSON numbers/booleans).
    Raw(String),
}

impl ImportCell {
    fn to_reject_string(&self) -> String {
        match self {
            ImportCell::Null => String::new(),
            ImportCell::JsonString(s) | ImportCell::Raw(s) => s.clone(),
        }
    }
}

pub(crate) fn sanitize_transfer_error(raw: &str) -> String {
    let redacted = crate::services::sql_redact::redact_sensitive_sql(raw);
    const MAX_LEN: usize = 512;
    if redacted.len() <= MAX_LEN {
        redacted
    } else {
        let mut end = MAX_LEN;
        while !redacted.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        format!("{}... [truncated]", &redacted[..end])
    }
}

fn format_import_cell_with_options(
    cell: &ImportCell,
    target_type: Option<&str>,
    empty_as_null: bool,
    dialect: &str,
) -> Result<String, ValueError> {
    match cell {
        ImportCell::Null => Ok("NULL".to_string()),
        ImportCell::JsonString(s) => {
            let trimmed = s.trim();
            let dialect_lower = dialect.to_lowercase();
            let is_mssql = dialect_lower.contains("mssql");
            let use_numeric_bool = dialect_lower.contains("sqlite") || is_mssql;
            if let Some(data_type) = target_type {
                let dt = data_type.to_lowercase();
                if is_integer_type_name(data_type) {
                    if trimmed.is_empty() {
                        return Ok("NULL".to_string());
                    }
                    if let Ok(i) = trimmed.parse::<i64>() {
                        return Ok(i.to_string());
                    }
                    return Err(ValueError {
                        column: None,
                        value: s.clone(),
                        expected_type: data_type.to_string(),
                        reason: "invalid integer value".to_string(),
                    });
                }
                if dt.contains("numeric") || dt.contains("decimal") {
                    if trimmed.is_empty() {
                        return Ok("NULL".to_string());
                    }
                    if super::sql_format::is_valid_decimal_literal(trimmed) {
                        return Ok(trimmed.to_string());
                    }
                    return Err(ValueError {
                        column: None,
                        value: s.clone(),
                        expected_type: data_type.to_string(),
                        reason: "invalid decimal/numeric value".to_string(),
                    });
                }
                if dt.contains("float") || dt.contains("double") || dt.contains("real") {
                    if trimmed.is_empty() {
                        return Ok("NULL".to_string());
                    }
                    if let Ok(f) = trimmed.parse::<f64>() {
                        if f.is_finite() {
                            return Ok(f.to_string());
                        }
                    }
                    return Err(ValueError {
                        column: None,
                        value: s.clone(),
                        expected_type: data_type.to_string(),
                        reason: "invalid floating-point/numeric value".to_string(),
                    });
                }
                if dt.contains("bool")
                    || (is_mssql && dt.split('(').next().unwrap_or(&dt).trim() == "bit")
                {
                    if trimmed.is_empty() {
                        return Ok("NULL".to_string());
                    }
                    if trimmed.eq_ignore_ascii_case("true") || trimmed == "1" {
                        return Ok(if use_numeric_bool {
                            "1".to_string()
                        } else {
                            "TRUE".to_string()
                        });
                    }
                    if trimmed.eq_ignore_ascii_case("false") || trimmed == "0" {
                        return Ok(if use_numeric_bool {
                            "0".to_string()
                        } else {
                            "FALSE".to_string()
                        });
                    }
                    return Err(ValueError {
                        column: None,
                        value: s.clone(),
                        expected_type: data_type.to_string(),
                        reason: "invalid boolean value".to_string(),
                    });
                }
            }
            if s.is_empty() {
                return Ok(if empty_as_null {
                    "NULL".to_string()
                } else {
                    "''".to_string()
                });
            }
            // Literal JSON string (including "Null" / "NULL") must NEVER be coerced to SQL NULL.
            Ok(super::sql_format::format_sql_text_literal(s, dialect))
        }
        ImportCell::Raw(s) => {
            format_sql_literal_with_options(s, target_type, empty_as_null, dialect)
        }
    }
}

fn build_insert_sql_from_tuples(
    table: &str,
    target_columns: &[String],
    tuples: &[FormattedRow<'_>],
    dialect: &str,
) -> String {
    let quoted_table = quote_table_name(table, dialect);
    let quoted_cols: Vec<String> = target_columns
        .iter()
        .map(|c| quote_identifier(c, dialect))
        .collect();
    let total_tuple_bytes: usize = tuples.iter().map(|(_, _, t)| t.len() + 2).sum();
    let mut sql =
        String::with_capacity(quoted_table.len() + quoted_cols.len() * 16 + total_tuple_bytes + 32);
    sql.push_str("INSERT INTO ");
    sql.push_str(&quoted_table);
    sql.push_str(" (");
    sql.push_str(&quoted_cols.join(", "));
    sql.push_str(") VALUES\n");
    for (idx, (_, _, tuple)) in tuples.iter().enumerate() {
        if idx > 0 {
            sql.push_str(",\n");
        }
        sql.push_str(tuple);
    }
    sql.push(';');
    sql
}

/// Validates a batch of `(row_number, row)` client-side and formats each valid row's SQL
/// value tuple once (avoiding double-formatting and avoiding `row.clone()` in both `Abort` and `Skip` modes).
/// - In `Abort` mode, returns `Err` on the first invalid cell with row number and column name.
/// - In `Skip` mode, logs invalid rows to `rejects` and returns only valid rows.
type IndexedRow = (usize, Vec<ImportCell>);
type FormattedRow<'a> = (usize, &'a [ImportCell], String);

fn validate_and_filter_chunk<'a>(
    target_columns: &[String],
    target_types: &[Option<String>],
    chunk: &'a [IndexedRow],
    treat_empty_as_null: bool,
    dialect: &str,
    error_policy: ImportErrorPolicy,
    rejects: &mut RejectsWriter,
) -> Result<(Vec<FormattedRow<'a>>, usize), AppError> {
    let mut valid = Vec::with_capacity(chunk.len());
    let mut skipped = 0usize;

    for (row_num, row) in chunk {
        let mut row_err: Option<ValueError> = None;
        let mut tuple_buf = String::with_capacity(row.len() * 16 + 2);
        tuple_buf.push('(');
        for (i, val) in row.iter().enumerate() {
            if i > 0 {
                tuple_buf.push_str(", ");
            }
            let target_type = target_types.get(i).and_then(|opt| opt.as_deref());
            match format_import_cell_with_options(val, target_type, treat_empty_as_null, dialect) {
                Ok(lit) => tuple_buf.push_str(&lit),
                Err(mut err) => {
                    err.column = target_columns.get(i).cloned();
                    row_err = Some(err);
                    break;
                }
            }
        }

        if let Some(err) = row_err {
            if error_policy == ImportErrorPolicy::Abort {
                return Err(AppError::InvalidInput(format!("Row {}: {}", row_num, err)));
            } else {
                let raw_strs: Vec<String> = row.iter().map(ImportCell::to_reject_string).collect();
                rejects.write_reject(
                    *row_num,
                    &sanitize_transfer_error(&err.to_string()),
                    &raw_strs,
                )?;
                skipped += 1;
            }
        } else {
            tuple_buf.push(')');
            valid.push((*row_num, row.as_slice(), tuple_buf));
        }
    }

    Ok((valid, skipped))
}

/// Executes a batch SQL statement inside a SAVEPOINT when `use_savepoint` is true,
/// preventing transaction-aborted states (e.g., PostgreSQL 25P02) during `Chunked` + `Skip` bisect.
/// Outer `Err` indicates a savepoint/rollback infrastructure failure (caller must abort);
/// inner `Err` indicates the batch SQL itself failed and may be bisected.
async fn execute_batch_with_savepoint(
    conn: &dyn DatabaseConnection,
    batch_sql: &str,
    use_savepoint: bool,
    dialect: &str,
) -> Result<Result<(), AppError>, AppError> {
    if !use_savepoint {
        return Ok(conn.execute_bulk_sql(batch_sql).await.map(|_| ()));
    }
    let is_mssql = dialect.to_lowercase().contains("mssql");
    let sp_begin = if is_mssql {
        "SAVE TRANSACTION sp_dc_batch;"
    } else {
        "SAVEPOINT sp_dc_batch;"
    };
    conn.execute_query(sp_begin)
        .await
        .map_err(|e| AppError::Database(format!("Failed to create import savepoint: {}", e)))?;
    match conn.execute_bulk_sql(batch_sql).await {
        Ok(_) => {
            if !is_mssql {
                conn.execute_query("RELEASE SAVEPOINT sp_dc_batch;")
                    .await
                    .map_err(|e| {
                        AppError::Database(format!("Failed to release import savepoint: {}", e))
                    })?;
            }
            Ok(Ok(()))
        }
        Err(err) => {
            if is_mssql {
                conn.execute_query("ROLLBACK TRANSACTION sp_dc_batch;")
                    .await
                    .map_err(|rb| {
                        AppError::Database(format!(
                            "Batch failed ({}); savepoint rollback also failed: {}",
                            err, rb
                        ))
                    })?;
            } else {
                conn.execute_query("ROLLBACK TO SAVEPOINT sp_dc_batch;")
                    .await
                    .map_err(|rb| {
                        AppError::Database(format!(
                            "Batch failed ({}); savepoint rollback also failed: {}",
                            err, rb
                        ))
                    })?;
                conn.execute_query("RELEASE SAVEPOINT sp_dc_batch;")
                    .await
                    .map_err(|rel| {
                        AppError::Database(format!(
                            "Failed to release savepoint after rollback: {}",
                            rel
                        ))
                    })?;
            }
            Ok(Err(err))
        }
    }
}

struct ImportExecCtx<'a> {
    conn: &'a dyn DatabaseConnection,
    table: &'a str,
    target_columns: &'a [String],
    dialect: &'a str,
    in_tx: bool,
}

/// Binary-bisect batch inserter for `Skip` mode: when a batch fails on the DB server,
/// splits the batch in half recursively to isolate only the failing rows instead of
/// falling back to row-by-row inserts for the entire batch.
fn bisect_insert_rows<'a>(
    ctx: &'a ImportExecCtx<'a>,
    rows: &'a [FormattedRow<'a>],
    rejects: &'a mut RejectsWriter,
) -> futures::future::BoxFuture<'a, Result<(usize, usize), AppError>> {
    Box::pin(async move {
        if rows.is_empty() {
            return Ok((0, 0));
        }

        let batch_sql =
            build_insert_sql_from_tuples(ctx.table, ctx.target_columns, rows, ctx.dialect);

        match execute_batch_with_savepoint(ctx.conn, &batch_sql, ctx.in_tx, ctx.dialect).await? {
            Ok(()) => Ok((rows.len(), 0)),
            Err(db_err) => {
                if rows.len() == 1 {
                    let (row_num, row, _) = &rows[0];
                    let raw_strs: Vec<String> =
                        row.iter().map(ImportCell::to_reject_string).collect();
                    rejects.write_reject(
                        *row_num,
                        &sanitize_transfer_error(&db_err.to_string()),
                        &raw_strs,
                    )?;
                    Ok((0, 1))
                } else {
                    let mid = rows.len() / 2;
                    let (left_imp, left_skp) =
                        bisect_insert_rows(ctx, &rows[..mid], rejects).await?;
                    let (right_imp, right_skp) =
                        bisect_insert_rows(ctx, &rows[mid..], rejects).await?;
                    Ok((left_imp + right_imp, left_skp + right_skp))
                }
            }
        }
    })
}

/// Splits pre-formatted rows into sub-batches that fit within `max_bytes` so wide rows
/// never exceed database packet limits (e.g. MySQL `max_allowed_packet`).
/// A single row larger than `max_bytes` is emitted as its own 1-row slice.
fn split_formatted_rows_by_byte_budget<'a>(
    rows: &'a [FormattedRow<'a>],
    max_bytes: usize,
) -> Vec<&'a [FormattedRow<'a>]> {
    if rows.is_empty() {
        return Vec::new();
    }
    let budget = max_bytes.max(1);
    let mut batches = Vec::new();
    let mut start = 0usize;
    let mut acc_bytes = 0usize;

    for (idx, (_, _, tuple)) in rows.iter().enumerate() {
        let row_bytes = tuple.len().saturating_add(2);
        if idx > start && acc_bytes.saturating_add(row_bytes) > budget {
            batches.push(&rows[start..idx]);
            start = idx;
            acc_bytes = row_bytes;
        } else {
            acc_bytes = acc_bytes.saturating_add(row_bytes);
        }
    }
    if start < rows.len() {
        batches.push(&rows[start..]);
    }
    batches
}

async fn execute_import_chunk(
    ctx: &ImportExecCtx<'_>,
    target_types: &[Option<String>],
    chunk: &[IndexedRow],
    treat_empty_as_null: bool,
    error_policy: ImportErrorPolicy,
    rejects: &mut RejectsWriter,
) -> Result<(usize, usize), AppError> {
    let (_begin_tx_sql, _commit_tx_sql, rollback_tx_sql) =
        crate::services::sql_dialect::transaction_sql(ctx.dialect);
    let (valid_rows, client_skipped) = match validate_and_filter_chunk(
        ctx.target_columns,
        target_types,
        chunk,
        treat_empty_as_null,
        ctx.dialect,
        error_policy,
        rejects,
    ) {
        Ok(res) => res,
        Err(e) => {
            if ctx.in_tx {
                let _ = ctx.conn.execute_query(rollback_tx_sql).await;
            }
            return Err(e);
        }
    };

    if valid_rows.is_empty() {
        return Ok((0, client_skipped));
    }

    let use_savepoint = ctx.in_tx && error_policy == ImportErrorPolicy::Skip;
    let mut total_imported = 0usize;
    let mut total_db_skipped = 0usize;

    for sub_rows in split_formatted_rows_by_byte_budget(&valid_rows, DEFAULT_MAX_IMPORT_STMT_BYTES)
    {
        let batch_sql =
            build_insert_sql_from_tuples(ctx.table, ctx.target_columns, sub_rows, ctx.dialect);
        let exec_result =
            execute_batch_with_savepoint(ctx.conn, &batch_sql, use_savepoint, ctx.dialect).await?;

        match exec_result {
            Ok(()) => {
                total_imported += sub_rows.len();
            }
            Err(e) => {
                if error_policy == ImportErrorPolicy::Abort {
                    if ctx.in_tx {
                        let rollback_res = ctx.conn.execute_query(rollback_tx_sql).await;
                        let rollback_msg = match rollback_res {
                            Ok(_) => "Transaction rolled back successfully.".to_string(),
                            Err(rb_err) => format!("Rollback also failed: {}.", rb_err),
                        };
                        return Err(AppError::Other(format!(
                            "Import failed during batch: {}. {}",
                            e, rollback_msg
                        )));
                    } else {
                        return Err(AppError::Other(format!(
                            "Import failed during batch: {}",
                            e
                        )));
                    }
                } else {
                    let (imp, db_skipped) = bisect_insert_rows(ctx, sub_rows, rejects).await?;
                    total_imported += imp;
                    total_db_skipped += db_skipped;
                }
            }
        }
    }

    Ok((total_imported, client_skipped + total_db_skipped))
}

/// Computes the driver-specific maximum batch size for multi-row INSERT statements.
pub fn clamp_import_batch_size(requested: Option<usize>, dialect: &str) -> usize {
    let max_batch = if dialect.to_lowercase().contains("mssql") {
        1000
    } else {
        2000
    };
    requested.unwrap_or(500).clamp(1, max_batch)
}

fn staging_table_name(dialect: &str) -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let short = &id[..12];
    if dialect.to_lowercase().contains("mssql") {
        format!("#datacore_staging_{}", short)
    } else {
        format!("__datacore_staging_{}", short)
    }
}

fn build_create_staging_sql(
    staging_table: &str,
    target_table: &str,
    target_columns: &[String],
    dialect: &str,
) -> String {
    let lower = dialect.to_lowercase();
    let quoted_target = quote_table_name(target_table, dialect);
    let quoted_cols = target_columns
        .iter()
        .map(|c| quote_identifier(c, dialect))
        .collect::<Vec<_>>()
        .join(", ");

    if lower.contains("mssql") {
        format!(
            "SELECT TOP 0 {} INTO {} FROM {};",
            quoted_cols,
            quote_identifier(staging_table, dialect),
            quoted_target
        )
    } else if lower.contains("mysql") || lower.contains("mariadb") {
        let quoted_staging = quote_identifier(staging_table, dialect);
        format!(
            "CREATE TEMPORARY TABLE {} AS SELECT {} FROM {} WHERE 1=0;",
            quoted_staging, quoted_cols, quoted_target
        )
    } else {
        let quoted_staging = quote_identifier(staging_table, dialect);
        format!(
            "CREATE TEMP TABLE {} AS SELECT {} FROM {} WHERE 1=0;",
            quoted_staging, quoted_cols, quoted_target
        )
    }
}

/// Streams and imports data from a CSV or JSON file (optionally gzip/zstd compressed)
/// into the database with support for Atomic, Chunked, and Staging modes,
/// checkpoint/resume, client-side type validation, rejects logging, and bisect skip.
pub async fn import_data_impl<F>(
    conn: &dyn DatabaseConnection,
    table: &str,
    options: &ImportOptions,
    dialect: &str,
    on_progress: Option<F>,
) -> Result<ImportResult, AppError>
where
    F: Fn(TransferProgress) + Send + Sync,
{
    let start_time = Instant::now();
    let path = Path::new(&options.file_path);
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "Import file '{}' not found",
            options.file_path
        )));
    }

    let target_columns: Vec<String> = options
        .column_mappings
        .iter()
        .map(|m| m.target_column.clone())
        .collect();
    let mut target_types: Vec<Option<String>> = options
        .column_mappings
        .iter()
        .map(|m| m.target_type.clone())
        .collect();
    if target_types.iter().any(|t| t.is_none()) {
        let quoted_tbl = quote_table_name(table, dialect);
        let probe_sql = if dialect.to_lowercase().contains("mssql") {
            format!("SELECT TOP 0 * FROM {};", quoted_tbl)
        } else {
            format!("SELECT * FROM {} WHERE 1=0;", quoted_tbl)
        };
        if let Ok(probe_res) = conn.execute_query(&probe_sql).await {
            for (idx, col_name) in target_columns.iter().enumerate() {
                if target_types[idx].is_none() {
                    if let Some(cm) = probe_res
                        .columns
                        .iter()
                        .find(|c| c.name.eq_ignore_ascii_case(col_name))
                    {
                        let dt = cm.data_type.trim();
                        if !dt.is_empty() && !dt.eq_ignore_ascii_case("UNKNOWN") {
                            target_types[idx] = Some(dt.to_string());
                        }
                    }
                }
            }
        }
    }
    let treat_empty_as_null = options.treat_empty_as_null.unwrap_or(false);

    if target_columns.is_empty() {
        return Err(AppError::Other("No column mappings provided".to_string()));
    }

    let batch_size = clamp_import_batch_size(options.batch_size, dialect);
    let job_id = options.job_id.as_deref();

    let check_cancelled = |jid: Option<&str>| -> Result<(), AppError> {
        if let Some(id) = jid {
            if is_transfer_cancelled(id) {
                return Err(AppError::Cancelled("Import cancelled by user".to_string()));
            }
        }
        Ok(())
    };

    // Checkpoint / Resume handling (checked before native COPY IN too so resumed imports never duplicate rows)
    let mut resume_skip_rows = 0usize;
    let mut imported_rows = 0usize;
    let mut skipped_rows = 0usize;
    if options.resume_from_checkpoint == Some(true) {
        if let Some(cp) = load_checkpoint(&options.file_path, table) {
            resume_skip_rows = cp.committed_rows;
            imported_rows = cp.imported_rows;
            skipped_rows = cp.skipped_rows;
        }
    }

    // Fast path: PostgreSQL native COPY IN when requested for CSV + Abort + non-Staging.
    // Projects CSV records via `column_mappings`, skips checkpointed rows, honors `treat_empty_as_null`,
    // and propagates decompression/read errors so partial data is never silently committed.
    if options.use_native_copy == Some(true)
        && options.format == TransferFormat::Csv
        && options.error_policy == ImportErrorPolicy::Abort
        && !matches!(options.import_mode, Some(ImportMode::Staging))
    {
        let delim = options.delimiter.unwrap_or(',');
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, AppError>>(16);
        let options_copy = options.clone();
        let copy_skip_rows = resume_skip_rows;
        let read_handle = tokio::task::spawn_blocking(move || -> Result<(), AppError> {
            let stream_result: Result<(), AppError> = (|| {
                let reader = open_decompressed_reader(&options_copy.file_path)?;
                let (bounded_reader, csv_bytes_since_reset, csv_limit_exceeded) =
                    RecordBoundedReader::new(reader, MAX_IMPORT_RECORD_BYTES);
                let mut csv_reader = csv::ReaderBuilder::new()
                    .buffer_capacity(CSV_READER_BUFFER_CAPACITY)
                    .delimiter(delim as u8)
                    .has_headers(options_copy.has_headers)
                    .flexible(true)
                    .from_reader(bounded_reader);

                let mut col_index_map: HashMap<String, usize> = HashMap::new();
                if options_copy.has_headers {
                    let headers = csv_reader.headers().map_err(|e| {
                        if csv_limit_exceeded.load(std::sync::atomic::Ordering::Relaxed) {
                            AppError::InvalidInput(format!(
                                "CSV header exceeds maximum allowed size ({} bytes)",
                                MAX_IMPORT_RECORD_BYTES
                            ))
                        } else {
                            AppError::Other(format!("Failed to read CSV headers: {}", e))
                        }
                    })?;
                    if headers.as_slice().len() > MAX_IMPORT_RECORD_BYTES {
                        return Err(AppError::InvalidInput(format!(
                            "CSV header exceeds maximum allowed size ({} bytes)",
                            MAX_IMPORT_RECORD_BYTES
                        )));
                    }
                    csv_bytes_since_reset.store(0, std::sync::atomic::Ordering::Relaxed);
                    for (idx, name) in headers.iter().enumerate() {
                        col_index_map.insert(name.trim().to_string(), idx);
                    }
                }

                // PostgreSQL COPY ... WITH (FORMAT csv) treats unquoted empty fields as NULL
                // and quoted empty fields ("") as empty string ''.
                let quote_style = if treat_empty_as_null {
                    csv::QuoteStyle::Necessary
                } else {
                    csv::QuoteStyle::Always
                };

                let mut writer_builder = csv::WriterBuilder::new();
                writer_builder
                    .delimiter(delim as u8)
                    .quote_style(quote_style);

                let mut csv_writer = writer_builder.from_writer(Vec::with_capacity(64 * 1024));
                let mut data_row_index = 0usize;
                let mut record = csv::StringRecord::new();
                loop {
                    if let Some(ref jid) = options_copy.job_id {
                        if is_transfer_cancelled(jid) {
                            return Err(AppError::Cancelled(
                                "Import cancelled by user".to_string(),
                            ));
                        }
                    }
                    let has_row = csv_reader.read_record(&mut record).map_err(|e| {
                        if csv_limit_exceeded.load(std::sync::atomic::Ordering::Relaxed) {
                            AppError::InvalidInput(format!(
                                "CSV record at row {} exceeds maximum allowed size ({} bytes)",
                                data_row_index + 1,
                                MAX_IMPORT_RECORD_BYTES
                            ))
                        } else {
                            AppError::Other(format!("CSV/decompression read error: {}", e))
                        }
                    })?;
                    if !has_row {
                        break;
                    }
                    csv_bytes_since_reset.store(0, std::sync::atomic::Ordering::Relaxed);
                    if record.as_slice().len() > MAX_IMPORT_RECORD_BYTES {
                        return Err(AppError::InvalidInput(format!(
                            "CSV record at row {} exceeds maximum allowed size ({} bytes)",
                            data_row_index + 1,
                            MAX_IMPORT_RECORD_BYTES
                        )));
                    }
                    data_row_index += 1;
                    if data_row_index <= copy_skip_rows {
                        continue;
                    }

                    let mut projected = Vec::with_capacity(options_copy.column_mappings.len());
                    for mapping in &options_copy.column_mappings {
                        let val = if options_copy.has_headers {
                            col_index_map
                                .get(&mapping.source_column)
                                .and_then(|&idx| record.get(idx))
                                .unwrap_or("")
                        } else {
                            mapping
                                .source_column
                                .parse::<usize>()
                                .ok()
                                .and_then(|idx| record.get(idx))
                                .unwrap_or("")
                        };
                        projected.push(val);
                    }

                    csv_writer
                        .write_record(&projected)
                        .map_err(|e| AppError::Other(format!("CSV COPY encode error: {}", e)))?;

                    if csv_writer.get_ref().len() >= 64 * 1024 {
                        let chunk = csv_writer
                            .into_inner()
                            .map_err(|e| AppError::Other(format!("CSV COPY flush error: {}", e)))?;
                        if tx.blocking_send(Ok(chunk)).is_err() {
                            return Ok(());
                        }
                        csv_writer = writer_builder.from_writer(Vec::with_capacity(64 * 1024));
                    }
                }

                let remaining = csv_writer
                    .into_inner()
                    .map_err(|e| AppError::Other(format!("CSV COPY flush error: {}", e)))?;
                if !remaining.is_empty() {
                    let _ = tx.blocking_send(Ok(remaining));
                }
                Ok(())
            })();

            if let Err(ref e) = stream_result {
                let _ = tx.blocking_send(Err(AppError::Other(e.to_string())));
            }
            stream_result
        });

        // Header row was already consumed above during column-mapping projection, so pass has_headers = false.
        let copy_res = conn
            .copy_in_csv(table, &target_columns, false, delim, rx)
            .await;
        match copy_res {
            Ok(rows_affected) => {
                match read_handle.await {
                    Ok(Ok(())) => {}
                    Ok(Err(read_err)) => {
                        if let Some(ref jid) = options.job_id {
                            remove_cancellation_token(jid);
                        }
                        return Err(read_err);
                    }
                    Err(join_err) => {
                        if let Some(ref jid) = options.job_id {
                            remove_cancellation_token(jid);
                        }
                        return Err(AppError::Other(format!(
                            "COPY IN reader task failed: {}",
                            join_err
                        )));
                    }
                }
                remove_checkpoint(&options.file_path);
                let total_imported = imported_rows + rows_affected as usize;
                let total_rows = total_imported + skipped_rows;
                let elapsed_ms = start_time.elapsed().as_millis() as u64;
                if let Some(ref progress_cb) = on_progress {
                    let copy_file_size = tokio::fs::metadata(path)
                        .await
                        .map(|m| m.len())
                        .unwrap_or(0);
                    progress_cb(TransferProgress {
                        current_row: total_rows,
                        total_rows: Some(total_rows),
                        status: "done".to_string(),
                        job_id: options.job_id.clone(),
                        rows_processed: Some(total_rows),
                        bytes_written: (copy_file_size > 0).then_some(copy_file_size),
                        total_bytes: (copy_file_size > 0).then_some(copy_file_size),
                        elapsed_ms: Some(elapsed_ms),
                        percent: Some(100.0),
                        ..Default::default()
                    });
                }
                if let Some(ref jid) = options.job_id {
                    remove_cancellation_token(jid);
                }
                return Ok(ImportResult {
                    total_rows,
                    imported_rows: total_imported,
                    skipped_rows,
                    elapsed_ms,
                    rejects_file_path: None,
                });
            }
            Err(AppError::NotSupported(_)) => {
                read_handle.abort();
                // Fall back to standard import path
            }
            Err(e) => {
                read_handle.abort();
                if let Some(ref jid) = options.job_id {
                    remove_cancellation_token(jid);
                }
                return Err(e);
            }
        }
    }

    let (file_size_bytes, file_mtime_epoch) =
        crate::services::transfer_checkpoint::file_size_and_mtime_epoch(path);

    // Determine import mode: explicit or auto-select Chunked for >64 MB files.
    let mode = options
        .import_mode
        .unwrap_or(if file_size_bytes > 64 * 1024 * 1024 {
            ImportMode::Chunked
        } else {
            ImportMode::Atomic
        });
    let chunk_commit_rows = options.chunk_commit_rows.unwrap_or(50_000).max(1);

    // Setup target table (or temporary staging table for Staging mode)
    let active_table = if mode == ImportMode::Staging {
        let st = staging_table_name(dialect);
        let create_sql = build_create_staging_sql(&st, table, &target_columns, dialect);
        conn.execute_query(&create_sql).await?;
        st
    } else {
        table.to_string()
    };

    let (begin_tx_sql, commit_tx_sql, rollback_tx_sql) =
        crate::services::sql_dialect::transaction_sql(dialect);

    let mut in_tx = false;
    if mode == ImportMode::Atomic {
        conn.execute_query(begin_tx_sql)
            .await
            .map_err(|e| AppError::Other(format!("Failed to begin transaction: {}", e)))?;
        in_tx = true;
    } else if mode == ImportMode::Chunked {
        conn.execute_query(begin_tx_sql)
            .await
            .map_err(|e| AppError::Other(format!("Failed to begin chunk transaction: {}", e)))?;
        in_tx = true;
    }

    let mut rejects = RejectsWriter::new(&options.file_path, target_columns.clone());

    // P-03: Single-pass streaming import with CountingReader byte-based progress (no double-scan/double-decompression).
    let bytes_read_counter = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let (batch_tx, mut batch_rx) =
        tokio::sync::mpsc::channel::<Result<Vec<IndexedRow>, AppError>>(4);
    let options_clone = options.clone();
    let bytes_read_for_reader = bytes_read_counter.clone();
    let parse_handle = tokio::task::spawn_blocking(move || {
        let res = stream_parsed_batches(
            &options_clone,
            batch_size,
            resume_skip_rows,
            bytes_read_for_reader,
            &batch_tx,
        );
        if let Err(e) = res {
            let _ = batch_tx.blocking_send(Err(e));
        }
    });

    let mut rows_since_commit = 0usize;
    let mut total_seen_rows = resume_skip_rows;
    let mut throttler = ProgressThrottler::default_interval();

    let mut loop_err: Option<AppError> = None;
    while let Some(batch_res) = batch_rx.recv().await {
        if let Err(err) = check_cancelled(job_id) {
            if in_tx {
                let _ = conn.execute_query(rollback_tx_sql).await;
            }
            loop_err = Some(err);
            break;
        }

        let batch = match batch_res {
            Ok(b) => b,
            Err(e) => {
                if in_tx {
                    let _ = conn.execute_query(rollback_tx_sql).await;
                }
                loop_err = Some(e);
                break;
            }
        };

        let batch_len = batch.len();
        let exec_ctx = ImportExecCtx {
            conn,
            table: &active_table,
            target_columns: &target_columns,
            dialect,
            in_tx,
        };
        match execute_import_chunk(
            &exec_ctx,
            &target_types,
            &batch,
            treat_empty_as_null,
            options.error_policy,
            &mut rejects,
        )
        .await
        {
            Ok((imp, skp)) => {
                imported_rows += imp;
                skipped_rows += skp;
                total_seen_rows += batch_len;
                rows_since_commit += batch_len;
            }
            Err(e) => {
                loop_err = Some(e);
                break;
            }
        }

        if mode == ImportMode::Chunked && rows_since_commit >= chunk_commit_rows {
            if in_tx {
                conn.execute_query(commit_tx_sql)
                    .await
                    .map_err(|e| AppError::Other(format!("Failed to commit chunk: {}", e)))?;
                let cp = ImportCheckpoint {
                    file_path: options.file_path.clone(),
                    table: table.to_string(),
                    committed_rows: total_seen_rows,
                    imported_rows,
                    skipped_rows,
                    file_size: file_size_bytes,
                    mtime_epoch: file_mtime_epoch,
                };
                save_checkpoint(&options.file_path, &cp)?;
                conn.execute_query(begin_tx_sql)
                    .await
                    .map_err(|e| AppError::Other(format!("Failed to begin next chunk: {}", e)))?;
            }
            rows_since_commit = 0;
        }

        if let Some(ref progress_cb) = on_progress {
            if throttler.should_emit() {
                let processed = imported_rows + skipped_rows;
                let bytes_read = bytes_read_counter.load(std::sync::atomic::Ordering::Relaxed);
                let pct = if file_size_bytes > 0 {
                    Some(((bytes_read as f64 / file_size_bytes as f64) * 100.0).clamp(1.0, 99.0))
                } else {
                    None
                };
                let est_total = pct
                    .filter(|&p| p > 0.0 && processed > 0)
                    .map(|p| ((processed as f64 / (p / 100.0)).round() as usize).max(processed));
                progress_cb(TransferProgress {
                    current_row: processed,
                    total_rows: est_total,
                    status: "importing".to_string(),
                    job_id: options.job_id.clone(),
                    rows_processed: Some(processed),
                    bytes_written: Some(bytes_read),
                    total_bytes: (file_size_bytes > 0).then_some(file_size_bytes),
                    elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                    percent: pct,
                    ..Default::default()
                });
            }
        }
    }

    if let Some(err) = loop_err {
        drop(batch_rx);
        parse_handle.abort();
        let _ = parse_handle.await;
        let _ = rejects.finish();
        if mode == ImportMode::Staging {
            let drop_sql = format!(
                "DROP TABLE IF EXISTS {};",
                quote_identifier(&active_table, dialect)
            );
            let _ = conn.execute_query(&drop_sql).await;
        }
        if let Some(ref jid) = options.job_id {
            remove_cancellation_token(jid);
        }
        return Err(err);
    }

    let _ = parse_handle.await;

    if in_tx {
        conn.execute_query(commit_tx_sql)
            .await
            .map_err(|e| AppError::Other(format!("Failed to commit transaction: {}", e)))?;
    }

    // Move data from staging table into target table atomically, then drop staging table.
    if mode == ImportMode::Staging {
        let quoted_target = quote_table_name(table, dialect);
        let quoted_staging = quote_identifier(&active_table, dialect);
        let quoted_cols = target_columns
            .iter()
            .map(|c| quote_identifier(c, dialect))
            .collect::<Vec<_>>()
            .join(", ");

        conn.execute_query(begin_tx_sql)
            .await
            .map_err(|e| AppError::Other(format!("Failed to begin staging swap tx: {}", e)))?;
        let move_sql = format!(
            "INSERT INTO {} ({}) SELECT {} FROM {};",
            quoted_target, quoted_cols, quoted_cols, quoted_staging
        );
        if let Err(e) = conn.execute_query(&move_sql).await {
            let _ = conn.execute_query(rollback_tx_sql).await;
            let _ = conn
                .execute_query(&format!("DROP TABLE IF EXISTS {};", quoted_staging))
                .await;
            if let Some(ref jid) = options.job_id {
                remove_cancellation_token(jid);
            }
            return Err(e);
        }
        conn.execute_query(commit_tx_sql)
            .await
            .map_err(|e| AppError::Other(format!("Failed to commit staging swap tx: {}", e)))?;
        let _ = conn
            .execute_query(&format!("DROP TABLE IF EXISTS {};", quoted_staging))
            .await;
    }

    // Clean up checkpoint on successful completion
    remove_checkpoint(&options.file_path);

    let rejects_file_path = rejects.finish()?;
    let total_rows = imported_rows + skipped_rows;
    let elapsed_ms = start_time.elapsed().as_millis() as u64;

    if let Some(ref progress_cb) = on_progress {
        progress_cb(TransferProgress {
            current_row: total_rows,
            total_rows: Some(total_rows),
            status: "done".to_string(),
            job_id: options.job_id.clone(),
            rows_processed: Some(total_rows),
            bytes_written: (file_size_bytes > 0).then_some(file_size_bytes),
            total_bytes: (file_size_bytes > 0).then_some(file_size_bytes),
            elapsed_ms: Some(elapsed_ms),
            percent: Some(100.0),
            ..Default::default()
        });
    }

    if let Some(ref jid) = options.job_id {
        remove_cancellation_token(jid);
    }

    Ok(ImportResult {
        total_rows,
        imported_rows,
        skipped_rows,
        elapsed_ms,
        rejects_file_path,
    })
}

fn stream_parsed_batches(
    options: &ImportOptions,
    batch_size: usize,
    skip_rows: usize,
    bytes_read: std::sync::Arc<std::sync::atomic::AtomicU64>,
    tx: &tokio::sync::mpsc::Sender<Result<Vec<IndexedRow>, AppError>>,
) -> Result<(), AppError> {
    stream_parsed_batches_with_limit(
        options,
        batch_size,
        skip_rows,
        bytes_read,
        tx,
        MAX_IMPORT_RECORD_BYTES,
    )
}

fn stream_parsed_batches_with_limit(
    options: &ImportOptions,
    batch_size: usize,
    skip_rows: usize,
    bytes_read: std::sync::Arc<std::sync::atomic::AtomicU64>,
    tx: &tokio::sync::mpsc::Sender<Result<Vec<IndexedRow>, AppError>>,
    max_record_bytes: usize,
) -> Result<(), AppError> {
    let reader = crate::services::transfer_compression::open_decompressed_reader_with_counter(
        &options.file_path,
        bytes_read,
    )?;
    let mut data_row_index = 0usize;

    if options.format == TransferFormat::Sql {
        return Err(AppError::InvalidInput(
            "Use SQL import for .sql files".to_string(),
        ));
    }
    if options.format == TransferFormat::Csv {
        let delim = options.delimiter.unwrap_or(',');
        let (bounded_reader, csv_bytes_since_reset, csv_limit_exceeded) =
            RecordBoundedReader::new(reader, max_record_bytes);
        let mut csv_reader = csv::ReaderBuilder::new()
            .buffer_capacity(CSV_READER_BUFFER_CAPACITY)
            .delimiter(delim as u8)
            .has_headers(options.has_headers)
            .flexible(true)
            .from_reader(bounded_reader);

        let mut col_index_map: HashMap<String, usize> = HashMap::new();
        if options.has_headers {
            let headers = csv_reader.headers().map_err(|e| {
                if csv_limit_exceeded.load(std::sync::atomic::Ordering::Relaxed) {
                    AppError::InvalidInput(format!(
                        "CSV header exceeds maximum allowed size ({} bytes)",
                        max_record_bytes
                    ))
                } else {
                    AppError::Other(format!("Failed to read CSV headers: {}", e))
                }
            })?;
            if headers.as_slice().len() > max_record_bytes {
                return Err(AppError::InvalidInput(format!(
                    "CSV header exceeds maximum allowed size ({} bytes)",
                    max_record_bytes
                )));
            }
            csv_bytes_since_reset.store(0, std::sync::atomic::Ordering::Relaxed);
            for (idx, name) in headers.iter().enumerate() {
                col_index_map.insert(name.trim().to_string(), idx);
            }
        }

        let mut current_chunk: Vec<IndexedRow> = Vec::with_capacity(batch_size);
        let mut record = csv::StringRecord::new();
        loop {
            let has_row = csv_reader.read_record(&mut record).map_err(|e| {
                if csv_limit_exceeded.load(std::sync::atomic::Ordering::Relaxed) {
                    AppError::InvalidInput(format!(
                        "CSV record at row {} exceeds maximum allowed size ({} bytes)",
                        data_row_index + 1,
                        max_record_bytes
                    ))
                } else {
                    AppError::Other(format!("CSV read error: {}", e))
                }
            })?;
            if !has_row {
                break;
            }
            csv_bytes_since_reset.store(0, std::sync::atomic::Ordering::Relaxed);
            if record.as_slice().len() > max_record_bytes {
                return Err(AppError::InvalidInput(format!(
                    "CSV record at row {} exceeds maximum allowed size ({} bytes)",
                    data_row_index + 1,
                    max_record_bytes
                )));
            }
            data_row_index += 1;
            if data_row_index <= skip_rows {
                continue;
            }
            let mut row = Vec::with_capacity(options.column_mappings.len());
            for mapping in &options.column_mappings {
                let val = if options.has_headers {
                    col_index_map
                        .get(&mapping.source_column)
                        .and_then(|&idx| record.get(idx))
                        .unwrap_or("")
                } else {
                    mapping
                        .source_column
                        .parse::<usize>()
                        .ok()
                        .and_then(|idx| record.get(idx))
                        .unwrap_or("")
                };
                row.push(ImportCell::Raw(val.to_string()));
            }
            current_chunk.push((data_row_index, row));

            if current_chunk.len() >= batch_size {
                let send_batch =
                    std::mem::replace(&mut current_chunk, Vec::with_capacity(batch_size));
                if tx.blocking_send(Ok(send_batch)).is_err() {
                    return Ok(());
                }
            }
        }
        if !current_chunk.is_empty() {
            let _ = tx.blocking_send(Ok(current_chunk));
        }
    } else {
        let mut buf_reader = BufReader::new(reader);
        let mut first_non_ws = None;
        let mut byte_buf = [0u8; 1];
        let mut leading_ws_bytes = 0usize;

        loop {
            match buf_reader.read_exact(&mut byte_buf) {
                Ok(()) => {
                    if !byte_buf[0].is_ascii_whitespace() {
                        first_non_ws = Some(byte_buf[0]);
                        break;
                    }
                    leading_ws_bytes += 1;
                    if leading_ws_bytes > max_record_bytes {
                        return Err(AppError::InvalidInput(format!(
                            "JSON leading whitespace exceeds maximum allowed size ({} bytes)",
                            max_record_bytes
                        )));
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(AppError::Other(format!("Read error: {}", e))),
            }
        }

        if let Some(first_char) = first_non_ws {
            let is_array = first_char == b'[';
            let full_reader = std::io::Cursor::new([first_char]).chain(buf_reader);
            let mut current_chunk: Vec<IndexedRow> = Vec::with_capacity(batch_size);

            let json_val_to_cell = |v: Option<&serde_json::Value>| -> ImportCell {
                match v {
                    Some(serde_json::Value::Null) | None => ImportCell::Null,
                    Some(serde_json::Value::String(s)) => ImportCell::JsonString(s.clone()),
                    Some(serde_json::Value::Number(n)) => ImportCell::Raw(n.to_string()),
                    Some(serde_json::Value::Bool(b)) => ImportCell::Raw(b.to_string()),
                    Some(other) => ImportCell::JsonString(other.to_string()),
                }
            };

            if is_array {
                struct BufByteScanner<R: BufRead> {
                    reader: R,
                }

                impl<R: BufRead> BufByteScanner<R> {
                    fn next_non_ws(&mut self, max_ws_bytes: usize) -> Result<Option<u8>, AppError> {
                        let mut ws_count = 0usize;
                        loop {
                            let buf = self
                                .reader
                                .fill_buf()
                                .map_err(|e| AppError::Other(format!("Read error: {}", e)))?;
                            if buf.is_empty() {
                                return Ok(None);
                            }
                            if let Some(pos) = buf.iter().position(|b| !b.is_ascii_whitespace()) {
                                ws_count += pos;
                                if ws_count > max_ws_bytes {
                                    return Err(AppError::InvalidInput(format!(
                                        "JSON whitespace exceeds maximum allowed size ({} bytes)",
                                        max_ws_bytes
                                    )));
                                }
                                let ch = buf[pos];
                                self.reader.consume(pos + 1);
                                return Ok(Some(ch));
                            }
                            let len = buf.len();
                            ws_count += len;
                            if ws_count > max_ws_bytes {
                                return Err(AppError::InvalidInput(format!(
                                    "JSON whitespace exceeds maximum allowed size ({} bytes)",
                                    max_ws_bytes
                                )));
                            }
                            self.reader.consume(len);
                        }
                    }

                    fn read_json_object_bytes(
                        &mut self,
                        obj_bytes: &mut Vec<u8>,
                        row_num_display: usize,
                        max_record_bytes: usize,
                    ) -> Result<(i32, bool), AppError> {
                        let mut brace_depth = 1i32;
                        let mut in_string = false;
                        let mut escape_next = false;

                        loop {
                            let buf = self
                                .reader
                                .fill_buf()
                                .map_err(|e| AppError::Other(format!("Read error: {}", e)))?;
                            if buf.is_empty() {
                                break;
                            }
                            let mut consumed = 0usize;
                            let mut finished = false;
                            for &b in buf {
                                if obj_bytes.len() >= max_record_bytes {
                                    self.reader.consume(consumed);
                                    return Err(AppError::InvalidInput(format!(
                                        "JSON object at row {} exceeds maximum allowed size ({} bytes)",
                                        row_num_display, max_record_bytes
                                    )));
                                }
                                obj_bytes.push(b);
                                consumed += 1;

                                if escape_next {
                                    escape_next = false;
                                    continue;
                                }
                                if b == b'\\' && in_string {
                                    escape_next = true;
                                    continue;
                                }
                                if b == b'"' {
                                    in_string = !in_string;
                                    continue;
                                }
                                if !in_string {
                                    if b == b'{' {
                                        brace_depth += 1;
                                    } else if b == b'}' {
                                        brace_depth -= 1;
                                        if brace_depth == 0 {
                                            finished = true;
                                            break;
                                        }
                                    }
                                }
                            }
                            self.reader.consume(consumed);
                            if finished {
                                break;
                            }
                        }

                        Ok((brace_depth, in_string))
                    }
                }

                let mut scanner = BufByteScanner {
                    reader: BufReader::with_capacity(JSON_SCANNER_BUF_CAPACITY, full_reader),
                };

                let mut next_char = scanner.next_non_ws(max_record_bytes)?;
                if next_char == Some(b'[') {
                    next_char = scanner.next_non_ws(max_record_bytes)?;
                }

                let mut saw_closing_bracket = false;
                let mut expect_comma_or_end = false;
                let mut after_comma = false;
                let mut obj_bytes = Vec::with_capacity(1024);

                while let Some(ch) = next_char {
                    if ch == b']' {
                        if after_comma {
                            return Err(AppError::InvalidInput(
                                "Malformed JSON array: trailing comma before ']'".to_string(),
                            ));
                        }
                        saw_closing_bracket = true;
                        break;
                    }
                    if ch == b',' {
                        if !expect_comma_or_end {
                            return Err(AppError::InvalidInput(format!(
                                "Malformed JSON array at row {}: unexpected ','",
                                data_row_index + 1
                            )));
                        }
                        expect_comma_or_end = false;
                        after_comma = true;
                        next_char = scanner.next_non_ws(max_record_bytes)?;
                        continue;
                    }

                    if ch == b'{' {
                        if expect_comma_or_end {
                            return Err(AppError::InvalidInput(format!(
                                "Malformed JSON array at row {}: expected ',' or ']' before next object",
                                data_row_index + 1
                            )));
                        }
                        obj_bytes.clear();
                        obj_bytes.push(b'{');
                        let (brace_depth, in_string) = scanner.read_json_object_bytes(
                            &mut obj_bytes,
                            data_row_index + 1,
                            max_record_bytes,
                        )?;

                        if brace_depth != 0 || in_string {
                            return Err(AppError::InvalidInput(format!(
                                "Truncated JSON object at row {}: unexpected end of input before closing '}}'",
                                data_row_index + 1
                            )));
                        }

                        match serde_json::from_slice::<serde_json::Value>(&obj_bytes) {
                            Ok(serde_json::Value::Object(map)) => {
                                data_row_index += 1;
                                if data_row_index > skip_rows {
                                    let mut row = Vec::with_capacity(options.column_mappings.len());
                                    for mapping in &options.column_mappings {
                                        row.push(json_val_to_cell(map.get(&mapping.source_column)));
                                    }
                                    current_chunk.push((data_row_index, row));

                                    if current_chunk.len() >= batch_size {
                                        let send_batch = std::mem::replace(
                                            &mut current_chunk,
                                            Vec::with_capacity(batch_size),
                                        );
                                        if tx.blocking_send(Ok(send_batch)).is_err() {
                                            return Ok(());
                                        }
                                    }
                                }
                            }
                            Ok(_) => {
                                return Err(AppError::InvalidInput(format!(
                                    "Malformed JSON item at row {}: expected JSON object",
                                    data_row_index + 1
                                )));
                            }
                            Err(e) => {
                                return Err(AppError::InvalidInput(format!(
                                    "Malformed JSON item at row {}: {}",
                                    data_row_index + 1,
                                    e
                                )));
                            }
                        }

                        expect_comma_or_end = true;
                        after_comma = false;
                        next_char = scanner.next_non_ws(max_record_bytes)?;
                    } else {
                        return Err(AppError::InvalidInput(format!(
                            "Malformed JSON array at row {}: expected JSON object, found '{}'",
                            data_row_index + 1,
                            ch as char
                        )));
                    }
                }

                if !saw_closing_bracket {
                    return Err(AppError::InvalidInput(
                        "Truncated JSON array: unexpected end of input before closing ']'"
                            .to_string(),
                    ));
                }
                if let Some(extra) = scanner.next_non_ws(max_record_bytes)? {
                    return Err(AppError::InvalidInput(format!(
                        "Malformed JSON: unexpected trailing character '{}' after closing ']'",
                        extra as char
                    )));
                }
            } else {
                let mut lines_reader = BufReader::new(full_reader);
                let mut line_buf: Vec<u8> = Vec::new();
                loop {
                    line_buf.clear();
                    let read_bytes = (&mut lines_reader)
                        .take((max_record_bytes + 1) as u64)
                        .read_until(b'\n', &mut line_buf)
                        .map_err(|e| AppError::Other(e.to_string()))?;
                    if read_bytes == 0 {
                        break;
                    }
                    if line_buf.len() > max_record_bytes {
                        return Err(AppError::InvalidInput(format!(
                            "NDJSON line exceeds maximum allowed size ({} bytes)",
                            max_record_bytes
                        )));
                    }
                    let line = String::from_utf8_lossy(&line_buf);
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<serde_json::Value>(trimmed) {
                        Ok(serde_json::Value::Object(map)) => {
                            data_row_index += 1;
                            if data_row_index <= skip_rows {
                                continue;
                            }
                            let mut row = Vec::with_capacity(options.column_mappings.len());
                            for mapping in &options.column_mappings {
                                row.push(json_val_to_cell(map.get(&mapping.source_column)));
                            }
                            current_chunk.push((data_row_index, row));

                            if current_chunk.len() >= batch_size {
                                let send_batch = std::mem::replace(
                                    &mut current_chunk,
                                    Vec::with_capacity(batch_size),
                                );
                                if tx.blocking_send(Ok(send_batch)).is_err() {
                                    return Ok(());
                                }
                            }
                        }
                        Ok(_) => {
                            return Err(AppError::InvalidInput(format!(
                                "Malformed NDJSON at line {}: expected JSON object",
                                data_row_index + 1
                            )));
                        }
                        Err(e) => {
                            return Err(AppError::InvalidInput(format!(
                                "Malformed NDJSON at line {}: {}",
                                data_row_index + 1,
                                e
                            )));
                        }
                    }
                }
            }

            if !current_chunk.is_empty() {
                let _ = tx.blocking_send(Ok(current_chunk));
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ColumnMapping;
    use std::io::Write;
    use tempfile::NamedTempFile;

    #[test]
    fn test_record_bounded_reader_aborts_infinite_csv_record_before_oom() {
        let (bounded, _bytes_since_reset, limit_exceeded) =
            RecordBoundedReader::new(std::io::repeat(b'a'), 1024);
        let mut csv_reader = csv::ReaderBuilder::new()
            .buffer_capacity(CSV_READER_BUFFER_CAPACITY)
            .has_headers(false)
            .from_reader(bounded);
        let mut rec = csv::StringRecord::new();
        let err = csv_reader
            .read_record(&mut rec)
            .expect_err("infinite CSV record must fail immediately without OOM");
        assert!(limit_exceeded.load(std::sync::atomic::Ordering::Relaxed));
        assert!(err.to_string().contains("maximum allowed size"));
    }

    #[test]
    fn test_stream_parsed_batches_rejects_oversized_json_object_and_csv_record() {
        // 1. Oversized JSON object in array exceeds limit inside byte loop
        let mut json_file = NamedTempFile::new().unwrap();
        write!(json_file, r#"[{{"id":1,"pad":"{}"}}]"#, "x".repeat(4096)).unwrap();
        json_file.flush().unwrap();

        let opts = ImportOptions {
            file_path: json_file.path().to_str().unwrap().to_string(),
            format: TransferFormat::Json,
            delimiter: None,
            has_headers: true,
            column_mappings: vec![ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: None,
            }],
            batch_size: Some(10),
            job_id: None,
            import_mode: None,
            chunk_commit_rows: None,
            error_policy: ImportErrorPolicy::Abort,
            resume_from_checkpoint: None,
            treat_empty_as_null: None,
            use_native_copy: None,
        };
        let (tx, _rx) = tokio::sync::mpsc::channel(4);
        let err = stream_parsed_batches_with_limit(
            &opts,
            10,
            0,
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            &tx,
            1024,
        )
        .expect_err("oversized JSON object must be rejected");
        assert!(matches!(err, AppError::InvalidInput(_)));
        assert!(err.to_string().contains("exceeds maximum allowed size"));

        // 2. Oversized CSV record rejected before reading full file
        let mut csv_file = NamedTempFile::new().unwrap();
        writeln!(csv_file, "id,payload").unwrap();
        writeln!(csv_file, "1,{}", "y".repeat(64 * 1024)).unwrap();
        csv_file.flush().unwrap();

        let mut csv_opts = opts.clone();
        csv_opts.file_path = csv_file.path().to_str().unwrap().to_string();
        csv_opts.format = TransferFormat::Csv;
        let bytes_read = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let err = stream_parsed_batches_with_limit(
            &csv_opts,
            10,
            0,
            std::sync::Arc::clone(&bytes_read),
            &tx,
            1024,
        )
        .expect_err("oversized CSV record must be rejected");
        assert!(matches!(err, AppError::InvalidInput(_)));
        assert!(err.to_string().contains("exceeds maximum allowed size"));
    }

    #[test]
    fn test_split_formatted_rows_by_byte_budget_splits_wide_rows_and_allows_single_oversized_row() {
        let cell_storage = [ImportCell::Raw("a".to_string())];
        let rows: Vec<FormattedRow<'_>> = vec![
            (1, &cell_storage, "('aaaa')".to_string()),
            (2, &cell_storage, "('bbbb')".to_string()),
            (3, &cell_storage, format!("('{}')", "c".repeat(40))),
            (4, &cell_storage, "('dddd')".to_string()),
        ];

        let batches = split_formatted_rows_by_byte_budget(&rows, 22);
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0].len(), 2);
        assert_eq!(batches[1].len(), 1);
        assert_eq!(batches[1][0].0, 3);
        assert_eq!(batches[2].len(), 1);
        assert_eq!(batches[2][0].0, 4);
    }

    #[test]
    fn test_buffered_json_array_scanner_handles_valid_and_malformed_inputs() {
        let mut valid_file = NamedTempFile::new().unwrap();
        write!(
            valid_file,
            r#"  [ {{"id": 1, "text": "a\"{{}}"}}, {{"id": 2, "text": "ok"}} ]  "#
        )
        .unwrap();
        valid_file.flush().unwrap();

        let opts = ImportOptions {
            file_path: valid_file.path().to_str().unwrap().to_string(),
            format: TransferFormat::Json,
            delimiter: None,
            has_headers: true,
            column_mappings: vec![
                ColumnMapping {
                    source_column: "id".to_string(),
                    target_column: "id".to_string(),
                    target_type: None,
                },
                ColumnMapping {
                    source_column: "text".to_string(),
                    target_column: "text".to_string(),
                    target_type: None,
                },
            ],
            batch_size: Some(10),
            job_id: None,
            import_mode: None,
            chunk_commit_rows: None,
            error_policy: ImportErrorPolicy::Abort,
            resume_from_checkpoint: None,
            treat_empty_as_null: None,
            use_native_copy: None,
        };
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        stream_parsed_batches_with_limit(
            &opts,
            10,
            0,
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            &tx,
            MAX_IMPORT_RECORD_BYTES,
        )
        .unwrap();
        drop(tx);
        let batch = rx.blocking_recv().unwrap().unwrap();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0].1[1], ImportCell::JsonString("a\"{}".to_string()));
        assert_eq!(batch[1].1[1], ImportCell::JsonString("ok".to_string()));

        let mut bad_file = NamedTempFile::new().unwrap();
        write!(bad_file, r#"[{{"id": 1}},]"#).unwrap();
        bad_file.flush().unwrap();
        let mut bad_opts = opts.clone();
        bad_opts.file_path = bad_file.path().to_str().unwrap().to_string();
        let (tx2, _rx2) = tokio::sync::mpsc::channel(4);
        let err = stream_parsed_batches_with_limit(
            &bad_opts,
            10,
            0,
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            &tx2,
            MAX_IMPORT_RECORD_BYTES,
        )
        .expect_err("trailing comma must fail");
        assert!(err.to_string().contains("trailing comma"));
    }
}
