use super::coalesce::{build_coalesced_insert_batch_sql, is_batchable_insert_sql};
use super::source_stream::{
    build_use_schema_sql, pre_scan_sql_sources, stream_sql_file_statements, SqlStreamContext,
    SqlStreamItem,
};
use super::{is_non_transactional_sql, is_psql_meta_command, parse_psql_connect_directive};
use crate::drivers::{DatabaseConnection, SqlDialect};
use crate::error::AppError;
use crate::models::transfer::{SqlImportOptions, SqlImportResult, TransferProgress};
use crate::services::data_transfer::{is_transfer_cancelled, remove_cancellation_token};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Truncate a SQL statement snippet to at most `max_chars` Unicode scalar values
/// so error payloads do not embed multi-kilobyte comment headers or bulk inserts.
pub(super) fn truncate_sql_snippet(sql: &str, max_chars: usize) -> String {
    let redacted = crate::services::sql_redact::redact_sensitive_sql(sql);
    let trimmed = redacted.trim();
    let mut chars = trimmed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}... (truncated)", prefix)
    } else {
        prefix
    }
}

/// Convert MySQL backtick identifiers (`` `col` ``) into PostgreSQL double-quoted identifiers
/// (`"col"`) in a quote-aware and comment-aware manner so backticks inside `'...'` string
/// literals or SQL comments (`-- ...`, `/* ... */`) are preserved untouched.
pub(crate) fn convert_mysql_backticks_to_pg_quotes(sql: &str) -> String {
    if !sql.contains('`') {
        return sql.to_string();
    }
    let mut out = String::with_capacity(sql.len());
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;
    let mut in_backtick = false;

    while i < chars.len() {
        let ch = chars[i];

        if in_line_comment {
            out.push(ch);
            if ch == '\n' {
                in_line_comment = false;
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            out.push(ch);
            if ch == '*' && i + 1 < chars.len() && chars[i + 1] == '/' {
                out.push('/');
                in_block_comment = false;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if in_single {
            out.push(ch);
            if ch == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 2;
            } else if ch == '\'' {
                if i + 1 < chars.len() && chars[i + 1] == '\'' {
                    out.push('\'');
                    i += 2;
                } else {
                    in_single = false;
                    i += 1;
                }
            } else {
                i += 1;
            }
            continue;
        }
        if in_double {
            out.push(ch);
            if ch == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 2;
            } else if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    out.push('"');
                    i += 2;
                } else {
                    in_double = false;
                    i += 1;
                }
            } else {
                i += 1;
            }
            continue;
        }
        if in_backtick {
            if ch == '`' {
                if i + 1 < chars.len() && chars[i + 1] == '`' {
                    out.push('`');
                    i += 2;
                } else {
                    out.push('"');
                    in_backtick = false;
                    i += 1;
                }
            } else if ch == '"' {
                out.push_str("\"\"");
                i += 1;
            } else {
                out.push(ch);
                i += 1;
            }
            continue;
        }

        if ch == '-' && i + 1 < chars.len() && chars[i + 1] == '-' {
            out.push_str("--");
            in_line_comment = true;
            i += 2;
        } else if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            out.push_str("/*");
            in_block_comment = true;
            i += 2;
        } else if ch == '\'' {
            out.push('\'');
            in_single = true;
            i += 1;
        } else if ch == '"' {
            out.push('"');
            in_double = true;
            i += 1;
        } else if ch == '`' {
            out.push('"');
            in_backtick = true;
            i += 1;
        } else {
            out.push(ch);
            i += 1;
        }
    }
    out
}

async fn flush_insert_batch(
    conn: &dyn DatabaseConnection,
    batch_sql: &str,
    batch_stmts: &[String],
    continue_on_error: bool,
    tx_sql: (&str, &str, &str),
    executed_count_after: usize,
) -> Result<(usize, usize, u64), AppError> {
    let (begin_sql, commit_sql, rollback_sql) = tx_sql;
    if !continue_on_error {
        return match conn.execute_bulk_sql(batch_sql).await {
            Ok(rows) => Ok((batch_stmts.len(), 0, rows)),
            Err(e) => Err(AppError::Other(format!(
                "SQL Import failed at statement batch ending {}: {}",
                executed_count_after, e
            ))),
        };
    }

    // In continue-on-error mode, wrap the fast bulk batch in a transaction so any mid-batch
    // error rolls back cleanly before falling back to per-statement execution.
    if conn.execute_query(begin_sql).await.is_ok() {
        if let Ok(rows) = conn.execute_bulk_sql(batch_sql).await {
            if conn.execute_query(commit_sql).await.is_ok() {
                return Ok((batch_stmts.len(), 0, rows));
            }
        }
        let _ = conn.execute_query(rollback_sql).await;
    }

    let mut ok = 0usize;
    let mut fail = 0usize;
    let mut rows = 0u64;
    for stmt in batch_stmts {
        match conn.execute_query(stmt).await {
            Ok(res) => {
                ok += 1;
                rows += res.rows_affected.unwrap_or(0);
            }
            Err(_) => fail += 1,
        }
    }
    Ok((ok, fail, rows))
}

struct PendingInsertBatchState {
    stmts: Vec<String>,
    bytes: usize,
    executed_count: usize,
    successful_statements: usize,
    failed_statements: usize,
    total_rows_affected: u64,
    in_tx: bool,
}

#[allow(clippy::too_many_arguments)]
async fn flush_pending_insert_stmts<P>(
    conn: &dyn DatabaseConnection,
    state: &mut PendingInsertBatchState,
    bytes_read: u64,
    file_name: &str,
    file_index: usize,
    continue_on_error: bool,
    tx_sql: (&str, &str, &str),
    job_id: Option<&str>,
    emit_post_progress: bool,
    emit_progress: &P,
) -> Result<(), AppError>
where
    P: Fn(usize, u64, &str, usize, u64),
{
    if state.stmts.is_empty() {
        return Ok(());
    }
    let batch_count = state.stmts.len();
    state.bytes = 0;
    let batch_stmts = std::mem::take(&mut state.stmts);
    let batch_sql = build_coalesced_insert_batch_sql(&batch_stmts);
    state.executed_count += batch_count;
    emit_progress(
        state.executed_count,
        bytes_read,
        file_name,
        file_index,
        state.total_rows_affected,
    );
    ensure_tx_begun(conn, &mut state.in_tx, continue_on_error, tx_sql.0, job_id).await?;
    let (ok, fail, rows) = flush_insert_batch(
        conn,
        &batch_sql,
        &batch_stmts,
        continue_on_error,
        tx_sql,
        state.executed_count,
    )
    .await?;
    state.successful_statements += ok;
    state.failed_statements += fail;
    state.total_rows_affected += rows;
    if emit_post_progress {
        emit_progress(
            state.executed_count,
            bytes_read,
            file_name,
            file_index,
            state.total_rows_affected,
        );
    }
    Ok(())
}

/// Abstraction for switching the active database connection during SQL script import
/// (e.g., PostgreSQL `psql` `\connect <database>` meta-commands).
#[async_trait::async_trait]
pub trait SqlConnectionConnector: Send + Sync {
    async fn connect_database(
        &self,
        database: &str,
    ) -> Result<std::sync::Arc<dyn DatabaseConnection>, AppError>;

    fn current_database(&self) -> Option<String> {
        None
    }
}

enum ActiveImportConn<'a> {
    Borrowed(&'a dyn DatabaseConnection),
    Owned(std::sync::Arc<dyn DatabaseConnection>),
}

impl<'a> ActiveImportConn<'a> {
    fn as_ref(&self) -> &dyn DatabaseConnection {
        match self {
            Self::Borrowed(c) => *c,
            Self::Owned(c) => c.as_ref(),
        }
    }
}

/// Reads and executes SQL script via `spawn_blocking` streaming reader + dialect-aware splitter.
/// Consecutive `INSERT` statements are batched and executed via `execute_bulk_sql` (`P-02`, `P-03`).
pub async fn import_sql_impl<F>(
    conn: &dyn DatabaseConnection,
    options: &SqlImportOptions,
    on_progress: Option<F>,
) -> Result<SqlImportResult, AppError>
where
    F: Fn(TransferProgress) + Send + 'static,
{
    import_sql_inner(ActiveImportConn::Borrowed(conn), options, None, on_progress).await
}

/// Same as `import_sql_impl`, but accepts an owned `Arc<dyn DatabaseConnection>` and an optional
/// `SqlConnectionConnector` to support PostgreSQL `\connect <db>` database switching mid-script.
pub async fn import_sql_with_connector_impl<F>(
    conn: std::sync::Arc<dyn DatabaseConnection>,
    options: &SqlImportOptions,
    connector: Option<&dyn SqlConnectionConnector>,
    on_progress: Option<F>,
) -> Result<SqlImportResult, AppError>
where
    F: Fn(TransferProgress) + Send + 'static,
{
    import_sql_inner(
        ActiveImportConn::Owned(conn),
        options,
        connector,
        on_progress,
    )
    .await
}

async fn ensure_tx_begun(
    conn: &dyn DatabaseConnection,
    in_tx: &mut bool,
    continue_on_error: bool,
    begin_sql: &str,
    job_id: Option<&str>,
) -> Result<(), AppError> {
    if !continue_on_error && !*in_tx {
        conn.execute_query(begin_sql).await.map_err(|e| {
            if let Some(jid) = job_id {
                remove_cancellation_token(jid);
            }
            AppError::Other(format!("Failed to begin SQL import transaction: {}", e))
        })?;
        *in_tx = true;
    }
    Ok(())
}

async fn commit_active_tx(
    conn: &dyn DatabaseConnection,
    in_tx: &mut bool,
    commit_sql: &str,
    rollback_sql: &str,
    job_id: Option<&str>,
) -> Result<(), AppError> {
    if *in_tx {
        *in_tx = false;
        if let Err(e) = conn.execute_query(commit_sql).await {
            let _ = conn.execute_query(rollback_sql).await;
            if let Some(jid) = job_id {
                remove_cancellation_token(jid);
            }
            return Err(AppError::Other(format!(
                "Failed to commit SQL import transaction: {}",
                e
            )));
        }
    }
    Ok(())
}

async fn import_sql_inner<F>(
    mut active_conn: ActiveImportConn<'_>,
    options: &SqlImportOptions,
    connector: Option<&dyn SqlConnectionConnector>,
    on_progress: Option<F>,
) -> Result<SqlImportResult, AppError>
where
    F: Fn(TransferProgress) + Send + 'static,
{
    let scan_path = PathBuf::from(&options.file_path);
    let (total_file_bytes, total_files) =
        tokio::task::spawn_blocking(move || pre_scan_sql_sources(&scan_path))
            .await
            .map_err(|e| AppError::Other(format!("SQL import pre-scan task failed: {}", e)))??;

    let start_time = std::time::Instant::now();
    let continue_on_error = options.error_policy.to_lowercase() == "continue";

    let dialect = active_conn.as_ref().driver_type().map(SqlDialect::from);
    let (b, c, r) = crate::services::sql_dialect::transaction_sql(
        if matches!(dialect, Some(SqlDialect::Mssql)) {
            "mssql"
        } else {
            "postgres"
        },
    );
    let tx_sql = (
        b.trim_end_matches(';'),
        c.trim_end_matches(';'),
        r.trim_end_matches(';'),
    );
    let (begin_sql, commit_sql, rollback_sql) = tx_sql;

    let job_id = options.job_id.as_deref();
    let mut state = PendingInsertBatchState {
        stmts: Vec::new(),
        bytes: 0,
        executed_count: 0,
        successful_statements: 0,
        failed_statements: 0,
        total_rows_affected: 0,
        in_tx: false,
    };
    let mut current_db = connector.and_then(|c| c.current_database());

    if let Some(ref schema_name) = options.schema {
        if let Some(use_sql) = build_use_schema_sql(schema_name, dialect) {
            active_conn
                .as_ref()
                .execute_query(&use_sql)
                .await
                .map_err(|e| {
                    if let Some(jid) = job_id {
                        remove_cancellation_token(jid);
                    }
                    AppError::Other(format!(
                        "Failed to select target database/schema '{}': {}",
                        schema_name, e
                    ))
                })?;
        }
    }

    let disable_mysql_fk = matches!(dialect, Some(SqlDialect::Mysql));
    if disable_mysql_fk {
        let _ = active_conn
            .as_ref()
            .execute_query("SET FOREIGN_KEY_CHECKS = 0;")
            .await;
    }

    // Offload blocking file reading + SQL script splitting to `spawn_blocking` (`P-02`).
    let (stmt_tx, mut stmt_rx) = tokio::sync::mpsc::channel::<Result<SqlStreamItem, AppError>>(64);
    let reader_path = PathBuf::from(&options.file_path);
    let reader_job_id = options.job_id.clone();
    let reader_handle = tokio::task::spawn_blocking(move || {
        let mut active_stack = HashSet::new();
        let mut bytes_read: u64 = 0;
        let mut file_counter: usize = 0;
        let mut ctx = SqlStreamContext {
            dialect,
            active_stack: &mut active_stack,
            bytes_read: &mut bytes_read,
            file_counter: &mut file_counter,
            job_id: reader_job_id.as_deref(),
            stmt_tx: &stmt_tx,
        };
        let _ = stream_sql_file_statements(&reader_path, 0, &mut ctx);
    });

    const MAX_INSERT_BATCH_STMTS: usize = 2000;
    const MAX_INSERT_BATCH_BYTES: usize = 1024 * 1024;
    let mut last_bytes_read: u64 = 0;
    let mut last_file_name = Path::new(&options.file_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| options.file_path.clone());
    let mut last_file_index: usize = 1;

    let emit_progress = |executed: usize,
                         bytes_read: u64,
                         file_name: &str,
                         file_index: usize,
                         rows_imported: u64| {
        if let Some(ref cb) = on_progress {
            let pct = ((bytes_read as f64 / total_file_bytes as f64) * 100.0).clamp(0.0, 99.5);
            cb(TransferProgress {
                current_row: executed,
                total_rows: None,
                status: format!(
                    "File {}/{}: {} ({} stmts)",
                    file_index, total_files, file_name, executed
                ),
                job_id: options.job_id.clone(),
                rows_processed: Some(executed),
                rows_imported: Some(rows_imported),
                bytes_written: Some(bytes_read),
                total_bytes: Some(total_file_bytes),
                elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                percent: Some(pct),
                current_file: Some(file_name.to_string()),
                current_file_index: Some(file_index),
                total_files: Some(total_files),
            });
        }
    };

    let mut abort_err: Option<AppError> = None;

    while let Some(item) = stmt_rx.recv().await {
        if let Some(jid) = job_id {
            if is_transfer_cancelled(jid) {
                abort_err = Some(AppError::Cancelled(
                    "SQL import cancelled by user".to_string(),
                ));
                break;
            }
        }

        let stream_item = match item {
            Ok(it) => it,
            Err(e) => {
                abort_err = Some(e);
                break;
            }
        };
        let mut stmt_to_exec = stream_item.stmt;
        let bytes_read = stream_item.bytes_read;
        last_bytes_read = bytes_read;
        last_file_name = stream_item.file_name;
        last_file_index = stream_item.file_index;

        if let Some(reason) = super::is_hard_blocked_sql_statement(&stmt_to_exec) {
            abort_err = Some(AppError::InvalidInput(reason.to_string()));
            break;
        }

        // Handle PostgreSQL `psql` \connect / \c database switch directives.
        if matches!(dialect, Some(SqlDialect::Postgres)) {
            if let Some(target_db) = parse_psql_connect_directive(&stmt_to_exec) {
                if let Err(e) = flush_pending_insert_stmts(
                    active_conn.as_ref(),
                    &mut state,
                    bytes_read,
                    &last_file_name,
                    last_file_index,
                    continue_on_error,
                    tx_sql,
                    job_id,
                    false,
                    &emit_progress,
                )
                .await
                {
                    abort_err = Some(e);
                    break;
                }

                if let Err(e) = commit_active_tx(
                    active_conn.as_ref(),
                    &mut state.in_tx,
                    commit_sql,
                    rollback_sql,
                    job_id,
                )
                .await
                {
                    abort_err = Some(e);
                    break;
                }

                if let Some(conn_factory) = connector {
                    if current_db.as_deref() != Some(target_db.as_str()) {
                        match conn_factory.connect_database(&target_db).await {
                            Ok(new_conn) => {
                                active_conn = ActiveImportConn::Owned(new_conn);
                                current_db = Some(target_db);
                            }
                            Err(e) => {
                                abort_err = Some(AppError::Other(format!(
                                    "SQL Import failed at \\connect {}: {}",
                                    target_db, e
                                )));
                                break;
                            }
                        }
                    }
                }
                continue;
            }
        }

        // Safely skip other `psql` backslash meta-commands (e.g. \echo, \set, \timing)
        if is_psql_meta_command(&stmt_to_exec, dialect) {
            continue;
        }

        if matches!(dialect, Some(SqlDialect::Postgres)) && stmt_to_exec.contains('`') {
            stmt_to_exec = convert_mysql_backticks_to_pg_quotes(&stmt_to_exec);
        }

        // Statements like DROP DATABASE / CREATE DATABASE / VACUUM / CONCURRENTLY cannot run
        // inside a transaction block on PostgreSQL. Commit any active transaction first and
        // execute them in autocommit mode.
        if is_non_transactional_sql(&stmt_to_exec, dialect) {
            if let Err(e) = flush_pending_insert_stmts(
                active_conn.as_ref(),
                &mut state,
                bytes_read,
                &last_file_name,
                last_file_index,
                continue_on_error,
                tx_sql,
                job_id,
                false,
                &emit_progress,
            )
            .await
            {
                abort_err = Some(e);
                break;
            }

            if let Err(e) = commit_active_tx(
                active_conn.as_ref(),
                &mut state.in_tx,
                commit_sql,
                rollback_sql,
                job_id,
            )
            .await
            {
                abort_err = Some(e);
                break;
            }

            state.executed_count += 1;
            emit_progress(
                state.executed_count,
                bytes_read,
                &last_file_name,
                last_file_index,
                state.total_rows_affected,
            );

            match active_conn.as_ref().execute_query(&stmt_to_exec).await {
                Ok(res) => {
                    state.successful_statements += 1;
                    state.total_rows_affected += res.rows_affected.unwrap_or(0);
                }
                Err(e) => {
                    state.failed_statements += 1;
                    if !continue_on_error {
                        let err_str = e.to_string();
                        let hint = if err_str.contains("cannot drop the currently open database") {
                            " (Hint: connect to a maintenance database such as 'postgres' before running DROP DATABASE)"
                        } else {
                            ""
                        };
                        abort_err = Some(AppError::Other(format!(
                            "SQL Import failed at statement {}: {}{}\nStatement: {}",
                            state.executed_count,
                            err_str,
                            hint,
                            truncate_sql_snippet(&stmt_to_exec, 400)
                        )));
                        break;
                    }
                }
            }
            continue;
        }

        // Batch consecutive INSERT statements via `execute_bulk_sql` (`P-03`) and coalesce
        // matching single-row INSERTs into multi-row INSERTs (`#368`).
        if is_batchable_insert_sql(&stmt_to_exec, dialect) {
            state.bytes += stmt_to_exec.len() + 2;
            state.stmts.push(stmt_to_exec);

            if state.stmts.len() >= MAX_INSERT_BATCH_STMTS || state.bytes >= MAX_INSERT_BATCH_BYTES
            {
                if let Err(e) = flush_pending_insert_stmts(
                    active_conn.as_ref(),
                    &mut state,
                    bytes_read,
                    &last_file_name,
                    last_file_index,
                    continue_on_error,
                    tx_sql,
                    job_id,
                    true,
                    &emit_progress,
                )
                .await
                {
                    abort_err = Some(e);
                    break;
                }
            }
            continue;
        }

        // Flush any buffered INSERT batch before executing a non-INSERT statement.
        if let Err(e) = flush_pending_insert_stmts(
            active_conn.as_ref(),
            &mut state,
            bytes_read,
            &last_file_name,
            last_file_index,
            continue_on_error,
            tx_sql,
            job_id,
            true,
            &emit_progress,
        )
        .await
        {
            abort_err = Some(e);
            break;
        }

        if let Err(e) = ensure_tx_begun(
            active_conn.as_ref(),
            &mut state.in_tx,
            continue_on_error,
            begin_sql,
            job_id,
        )
        .await
        {
            abort_err = Some(e);
            break;
        }

        state.executed_count += 1;
        emit_progress(
            state.executed_count,
            bytes_read,
            &last_file_name,
            last_file_index,
            state.total_rows_affected,
        );

        match active_conn.as_ref().execute_query(&stmt_to_exec).await {
            Ok(res) => {
                state.successful_statements += 1;
                state.total_rows_affected += res.rows_affected.unwrap_or(0);
            }
            Err(e) => {
                state.failed_statements += 1;
                if !continue_on_error {
                    abort_err = Some(AppError::Other(format!(
                        "SQL Import failed at statement {}: {}\nStatement: {}",
                        state.executed_count,
                        e,
                        truncate_sql_snippet(&stmt_to_exec, 400)
                    )));
                    break;
                }
            }
        }
    }

    // Flush trailing buffered INSERT batch if no error occurred.
    if abort_err.is_none() && !state.stmts.is_empty() {
        if let Some(jid) = job_id {
            if is_transfer_cancelled(jid) {
                abort_err = Some(AppError::Cancelled(
                    "SQL import cancelled by user".to_string(),
                ));
            }
        }
        if abort_err.is_none() {
            if let Err(e) = flush_pending_insert_stmts(
                active_conn.as_ref(),
                &mut state,
                last_bytes_read,
                &last_file_name,
                last_file_index,
                continue_on_error,
                tx_sql,
                job_id,
                true,
                &emit_progress,
            )
            .await
            {
                abort_err = Some(e);
            }
        }
    }

    drop(stmt_rx);
    if abort_err.is_some() {
        reader_handle.abort();
    }
    let _ = reader_handle.await;

    if let Some(err) = abort_err {
        if state.in_tx {
            let _ = active_conn.as_ref().execute_query(rollback_sql).await;
        }
        if disable_mysql_fk {
            let _ = active_conn
                .as_ref()
                .execute_query("SET FOREIGN_KEY_CHECKS = 1;")
                .await;
        }
        if let Some(jid) = job_id {
            remove_cancellation_token(jid);
        }
        return Err(err);
    }

    let commit_res = commit_active_tx(
        active_conn.as_ref(),
        &mut state.in_tx,
        commit_sql,
        rollback_sql,
        job_id,
    )
    .await;
    if disable_mysql_fk {
        let _ = active_conn
            .as_ref()
            .execute_query("SET FOREIGN_KEY_CHECKS = 1;")
            .await;
    }
    commit_res?;

    if let Some(ref cb) = on_progress {
        cb(TransferProgress {
            current_row: state.executed_count,
            total_rows: Some(state.executed_count.max(1)),
            status: "done".to_string(),
            job_id: options.job_id.clone(),
            rows_processed: Some(state.executed_count),
            rows_imported: Some(state.total_rows_affected),
            bytes_written: Some(total_file_bytes),
            total_bytes: Some(total_file_bytes),
            elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
            percent: Some(100.0),
            current_file: Some(last_file_name),
            current_file_index: Some(total_files),
            total_files: Some(total_files),
        });
    }

    if let Some(jid) = job_id {
        remove_cancellation_token(jid);
    }

    Ok(SqlImportResult {
        total_statements: state.executed_count,
        successful_statements: state.successful_statements,
        failed_statements: state.failed_statements,
        total_rows_affected: state.total_rows_affected,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drivers::sqlite::SqliteConnection;
    use crate::models::CellValue;
    use crate::services::data_transfer::{has_transfer_job, register_cancellation_token};

    #[tokio::test]
    async fn test_import_sql_blocks_insert_select_load_file_and_cleans_up_tx_and_job() {
        let conn = SqliteConnection::open_in_memory().expect("open sqlite");
        conn.execute_query("CREATE TABLE a (x TEXT);")
            .await
            .expect("create table");

        let dir = tempfile::tempdir().expect("tempdir");
        let file_path = dir.path().join("evasion.sql");
        std::fs::write(
            &file_path,
            "INSERT INTO a VALUES ('before_block');\nCREATE TABLE b (id INT);\nINSERT INTO a SELECT LOAD_FILE('/etc/passwd');\n",
        )
        .expect("write sql");

        let job_id = "sec001_import_cleanup_test";
        register_cancellation_token(job_id);
        assert!(has_transfer_job(job_id));

        let opts = SqlImportOptions {
            connection_id: "c1".to_string(),
            database: None,
            schema: None,
            file_path: file_path.to_string_lossy().to_string(),
            error_policy: "abort".to_string(),
            job_id: Some(job_id.to_string()),
        };

        let err = import_sql_impl(&conn, &opts, None::<fn(TransferProgress)>)
            .await
            .expect_err("INSERT INTO ... SELECT LOAD_FILE must be blocked");
        assert!(
            matches!(err, AppError::InvalidInput(_)),
            "expected InvalidInput, got: {:?}",
            err
        );
        assert!(
            !has_transfer_job(job_id),
            "cancellation token / transfer job must be cleaned up on hard-block abort"
        );

        let count_res = conn
            .execute_query("SELECT COUNT(*) FROM a;")
            .await
            .expect("count rows");
        assert_eq!(
            count_res.rows[0][0],
            CellValue::Integer(0),
            "open transaction must be rolled back on hard-block abort"
        );

        // Also verify continue-on-error cannot bypass hard-block on batchable INSERT
        let continue_opts = SqlImportOptions {
            connection_id: "c1".to_string(),
            database: None,
            schema: None,
            file_path: file_path.to_string_lossy().to_string(),
            error_policy: "continue".to_string(),
            job_id: None,
        };
        let err_continue = import_sql_impl(&conn, &continue_opts, None::<fn(TransferProgress)>)
            .await
            .expect_err("INSERT INTO ... SELECT LOAD_FILE must be blocked even in continue mode");
        assert!(matches!(err_continue, AppError::InvalidInput(_)));
    }

    #[tokio::test]
    async fn test_import_sql_blocks_comment_and_multiline_evasion() {
        let conn = SqliteConnection::open_in_memory().expect("open sqlite");
        let dir = tempfile::tempdir().expect("tempdir");

        for (name, sql) in [
            ("outfile.sql", "SELECT 1 INTO/**/OUTFILE '/tmp/leak.txt';"),
            ("program.sql", "COPY t TO\nPROGRAM 'id';"),
        ] {
            let file_path = dir.path().join(name);
            std::fs::write(&file_path, sql).expect("write sql");
            let opts = SqlImportOptions {
                connection_id: "c1".to_string(),
                database: None,
                schema: None,
                file_path: file_path.to_string_lossy().to_string(),
                error_policy: "abort".to_string(),
                job_id: None,
            };
            let err = import_sql_impl(&conn, &opts, None::<fn(TransferProgress)>)
                .await
                .expect_err("must block lexical evasion");
            assert!(matches!(err, AppError::InvalidInput(_)));
        }
    }
}
