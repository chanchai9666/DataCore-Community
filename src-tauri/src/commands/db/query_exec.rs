use crate::drivers::{
    build_keyset_clause, build_safe_where_clause, quote_keyset_table_ref, Chunk,
    DatabaseConnection, KeysetDirection,
};
use crate::error::AppError;
use crate::models::{CellValue, ColumnMeta, DatabaseDriver, QueryResult, TruncationReason};
use crate::session::SessionManager;

pub const DEFAULT_QUERY_ROW_CAP: usize = 10_000;
pub const DEFAULT_QUERY_BYTE_CAP: usize = 64 * 1024 * 1024;
pub const DEFAULT_METADATA_TIMEOUT_SECS: u64 = 120;
pub const STREAM_CHUNK_ROWS: usize = 500;

pub(crate) async fn run_with_timeout<T, F>(
    conn: &dyn DatabaseConnection,
    timeout_secs: Option<u64>,
    fut: F,
) -> Result<T, AppError>
where
    F: std::future::Future<Output = Result<T, AppError>>,
{
    match timeout_secs.filter(|&s| s > 0) {
        Some(secs) => match tokio::time::timeout(std::time::Duration::from_secs(secs), fut).await {
            Ok(res) => res,
            Err(_) => {
                let _ = conn.cancel().await;
                Err(AppError::Cancelled(format!(
                    "Query timed out after {} seconds",
                    secs
                )))
            }
        },
        None => fut.await,
    }
}

fn estimate_json_value_bytes(v: &serde_json::Value) -> usize {
    match v {
        serde_json::Value::Null => 4,
        serde_json::Value::Bool(_) => 5,
        serde_json::Value::Number(_) => 16,
        serde_json::Value::String(s) => s.len() + 2,
        serde_json::Value::Array(arr) => {
            2 + arr
                .iter()
                .map(|item| estimate_json_value_bytes(item) + 1)
                .sum::<usize>()
        }
        serde_json::Value::Object(map) => {
            2 + map
                .iter()
                .map(|(k, val)| k.len() + 4 + estimate_json_value_bytes(val))
                .sum::<usize>()
        }
    }
}

fn estimate_cell_bytes(cell: &CellValue) -> usize {
    match cell {
        CellValue::Null | CellValue::Boolean(_) => 8,
        CellValue::Integer(_) | CellValue::Float(_) => 16,
        CellValue::Text(s) => 24 + s.len(),
        CellValue::Bytes(b) => 24 + b.len(),
        CellValue::Json(v) => 32 + estimate_json_value_bytes(v),
    }
}

pub(crate) fn is_streaming_read_query(
    sql: &str,
    dialect: Option<crate::drivers::SqlDialect>,
) -> bool {
    use crate::drivers::{AnalyzedSql, SqlDialect};

    let dialects: &[SqlDialect] = match dialect {
        Some(SqlDialect::Postgres) => &[SqlDialect::Postgres],
        Some(SqlDialect::Mysql) => &[SqlDialect::Mysql],
        Some(SqlDialect::Sqlite) => &[SqlDialect::Sqlite],
        Some(SqlDialect::Duckdb) => &[SqlDialect::Duckdb],
        Some(SqlDialect::Mssql) => &[SqlDialect::Mssql],
        None => &[
            SqlDialect::Postgres,
            SqlDialect::Mysql,
            SqlDialect::Sqlite,
            SqlDialect::Duckdb,
            SqlDialect::Mssql,
        ],
    };

    dialects
        .iter()
        .all(|&d| AnalyzedSql::analyze(sql, d).is_streaming_read_eligible)
}

/// Executes a read query using `stream_query` while enforcing hard row and byte caps.
/// When a cap is reached, drops the receiver channel and calls `conn.cancel().await`
/// so the connection is clean for subsequent queries.
pub async fn execute_query_with_cap(
    conn: &dyn DatabaseConnection,
    sql: &str,
    row_cap: usize,
    byte_cap: usize,
) -> Result<QueryResult, AppError> {
    let start = std::time::Instant::now();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(8);

    let stream_fut = conn.stream_query(sql, STREAM_CHUNK_ROWS, tx);
    let collect_fut = async {
        let mut columns: Vec<ColumnMeta> = Vec::new();
        let mut rows: Vec<Vec<CellValue>> = Vec::with_capacity(row_cap.min(STREAM_CHUNK_ROWS));
        let mut total_bytes: usize = 0;
        let mut truncation_reason: Option<TruncationReason> = None;

        while let Some(chunk) = rx.recv().await {
            if columns.is_empty() && !chunk.columns.is_empty() {
                columns = (*chunk.columns).clone();
            }
            for row in chunk.rows {
                if rows.len() >= row_cap {
                    truncation_reason = Some(TruncationReason::RowCapReached);
                    break;
                }
                let row_bytes: usize = row.iter().map(estimate_cell_bytes).sum();
                if !rows.is_empty() && total_bytes.saturating_add(row_bytes) > byte_cap {
                    truncation_reason = Some(TruncationReason::ByteCapReached);
                    break;
                }
                total_bytes = total_bytes.saturating_add(row_bytes);
                rows.push(row);
            }
            if truncation_reason.is_some() {
                drop(rx);
                break;
            }
        }
        (columns, rows, total_bytes, truncation_reason)
    };

    tokio::pin!(stream_fut);
    tokio::pin!(collect_fut);

    let (columns, rows, total_bytes, truncation_reason, stream_res) = tokio::select! {
        res = &mut stream_fut => {
            // Stream finished before collector hit cap (normal completion or stream error).
            let (columns, rows, total_bytes, truncation_reason) = collect_fut.await;
            (columns, rows, total_bytes, truncation_reason, Some(res))
        }
        collected = &mut collect_fut => {
            let (columns, rows, total_bytes, truncation_reason) = collected;
            if truncation_reason.is_some() {
                // Collector stopped early due to row_cap or byte_cap and dropped `rx`.
                // Give `stream_fut` a brief window to wind down cleanly on `tx.send()` error,
                // and cancel on the connection whenever it timed out, errored, or stopped early
                // with unread server rows so they do not stall the next query.
                let timed_res = tokio::time::timeout(
                    std::time::Duration::from_millis(250),
                    &mut stream_fut,
                )
                .await;
                let needs_cancel = match timed_res {
                    Ok(Ok(outcome)) => outcome.stopped_early,
                    _ => true,
                };
                if needs_cancel {
                    let _ = conn.cancel().await;
                }
                (columns, rows, total_bytes, truncation_reason, None)
            } else {
                // Stream closed `tx` (normal completion or stream error) before hitting any cap;
                // always await `stream_fut` so database errors are never swallowed.
                let res = stream_fut.await;
                (columns, rows, total_bytes, truncation_reason, Some(res))
            }
        }
    };

    let elapsed = start.elapsed().as_millis() as u64;

    if let Some(reason) = truncation_reason {
        return Ok(QueryResult::new(columns, rows, elapsed, None)
            .with_truncation(reason, total_bytes as u64));
    }

    if let Some(res) = stream_res {
        res?;
    }
    Ok(QueryResult::new(columns, rows, elapsed, None))
}

// ============================================================================

pub async fn execute_query_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
    sql: &str,
) -> Result<QueryResult, AppError> {
    execute_query_with_options(session_mgr, tab_id, sql, None).await
}

pub fn enforce_query_result_cap(res: &mut QueryResult, row_cap: usize, byte_cap: usize) {
    if res.rows.is_empty() {
        return;
    }

    let mut total_bytes: usize = 0;
    let mut truncation_reason: Option<TruncationReason> = None;
    let mut keep_count: usize = 0;

    for row in &res.rows {
        if keep_count >= row_cap {
            truncation_reason = Some(TruncationReason::RowCapReached);
            break;
        }
        let row_bytes: usize = row.iter().map(estimate_cell_bytes).sum();
        if keep_count > 0 && total_bytes.saturating_add(row_bytes) > byte_cap {
            truncation_reason = Some(TruncationReason::ByteCapReached);
            break;
        }
        total_bytes = total_bytes.saturating_add(row_bytes);
        keep_count += 1;
    }

    if let Some(reason) = truncation_reason {
        res.rows.truncate(keep_count);
        res.truncated = Some(true);
        res.truncation_reason = Some(reason);
        res.truncated_bytes = Some(total_bytes as u64);
    }
}

pub async fn execute_query_with_options(
    session_mgr: &SessionManager,
    tab_id: &str,
    sql: &str,
    max_rows: Option<usize>,
) -> Result<QueryResult, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let session_entry = session_mgr.get_session_entry(tab_id).await?;
    let timeout_secs = session_entry.query_timeout_seconds.map(u64::from);
    let conn = session_entry.connection;

    let dialect = conn.driver_type().map(crate::drivers::SqlDialect::from);

    let effective_row_cap = max_rows
        .map(|n| n.clamp(1, DEFAULT_QUERY_ROW_CAP))
        .unwrap_or(DEFAULT_QUERY_ROW_CAP);
    if is_streaming_read_query(sql, dialect) {
        run_with_timeout(
            &*conn,
            timeout_secs,
            execute_query_with_cap(&*conn, sql, effective_row_cap, DEFAULT_QUERY_BYTE_CAP),
        )
        .await
    } else {
        run_with_timeout(&*conn, timeout_secs, async {
            match conn.execute_query(sql).await {
                Ok(mut qr) => {
                    enforce_query_result_cap(&mut qr, effective_row_cap, DEFAULT_QUERY_BYTE_CAP);
                    Ok(qr)
                }
                Err(e) => Err(e),
            }
        })
        .await
    }
}

const MAX_PAGE_IPC_BYTES: usize = 32 * 1024 * 1024;
const CELL_PREVIEW_CAP_BYTES: usize = 262_144;

fn cell_byte_len(cell: &crate::models::CellValue) -> usize {
    match cell {
        crate::models::CellValue::Text(s) => s.len(),
        crate::models::CellValue::Bytes(b) => b.len(),
        crate::models::CellValue::Json(v) => v.to_string().len(),
        _ => 0,
    }
}

/// Guards Tauri IPC & WebView memory when a fetched table page exceeds 32 MB total
/// by truncating oversized individual cells (> 256 KB) in that page response and, if
/// the total payload still exceeds 32 MiB, truncating trailing rows to stay within budget.
pub(crate) fn cap_oversized_page_payload(res: &mut QueryResult) {
    let total_bytes: usize = res
        .rows
        .iter()
        .flat_map(|row| row.iter())
        .map(cell_byte_len)
        .sum();
    if total_bytes <= MAX_PAGE_IPC_BYTES {
        return;
    }

    let mut truncated_any = false;
    for row in &mut res.rows {
        for cell in row.iter_mut() {
            match cell {
                crate::models::CellValue::Text(s) if s.len() > CELL_PREVIEW_CAP_BYTES => {
                    let mut end = CELL_PREVIEW_CAP_BYTES;
                    while end > 0 && !s.is_char_boundary(end) {
                        end -= 1;
                    }
                    let orig_len = s.len();
                    s.truncate(end);
                    s.push_str(&format!("… [truncated {} bytes]", orig_len - end));
                    truncated_any = true;
                }
                crate::models::CellValue::Bytes(b) if b.len() > CELL_PREVIEW_CAP_BYTES => {
                    b.truncate(CELL_PREVIEW_CAP_BYTES);
                    truncated_any = true;
                }
                crate::models::CellValue::Json(v) => {
                    let serialized = v.to_string();
                    if serialized.len() > CELL_PREVIEW_CAP_BYTES {
                        let mut end = CELL_PREVIEW_CAP_BYTES;
                        while end > 0 && !serialized.is_char_boundary(end) {
                            end -= 1;
                        }
                        let truncated_str = format!(
                            "{}… [truncated {} bytes]",
                            &serialized[..end],
                            serialized.len() - end
                        );
                        *cell = crate::models::CellValue::Json(serde_json::Value::String(
                            truncated_str,
                        ));
                        truncated_any = true;
                    }
                }
                _ => {}
            }
        }
    }

    // Hard 32 MiB total page budget fallback (e.g. many medium-sized cells under 256 KB each).
    let mut kept_bytes: usize = 0;
    let mut keep_rows: usize = 0;
    for row in &res.rows {
        let row_bytes: usize = row.iter().map(cell_byte_len).sum();
        if keep_rows > 0 && kept_bytes.saturating_add(row_bytes) > MAX_PAGE_IPC_BYTES {
            truncated_any = true;
            break;
        }
        kept_bytes = kept_bytes.saturating_add(row_bytes);
        keep_rows += 1;
    }
    if keep_rows < res.rows.len() {
        res.rows.truncate(keep_rows);
    }

    if truncated_any {
        res.truncated = Some(true);
        res.truncation_reason = Some(crate::models::TruncationReason::ByteCapReached);
        res.truncated_bytes = Some(total_bytes as u64);
    }
}

pub struct TableDataQueryParams<'a> {
    pub schema: Option<&'a str>,
    pub table: &'a str,
    pub limit: u32,
    pub offset: u32,
    pub filter: Option<&'a str>,
    pub sort_col: Option<&'a str>,
    pub sort_dir: Option<&'a str>,
}

pub struct KeysetTableQueryParams<'a> {
    pub schema: Option<&'a str>,
    pub table: &'a str,
    pub limit: u32,
    pub filter: Option<&'a str>,
    pub key_columns: Vec<String>,
    pub cursor_values: Option<Vec<CellValue>>,
    pub direction: Option<&'a str>,
    pub sort_dir: Option<&'a str>,
    pub driver: Option<&'a str>,
}

pub async fn fetch_table_data_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
    params: TableDataQueryParams<'_>,
) -> Result<QueryResult, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let clamped_limit = params.limit.clamp(1, DEFAULT_QUERY_ROW_CAP as u32);
    let session_entry = session_mgr.get_session_entry(tab_id).await?;
    let timeout_secs = session_entry.query_timeout_seconds.map(u64::from);
    let conn = session_entry.connection;
    let mut res = run_with_timeout(
        &*conn,
        timeout_secs,
        conn.fetch_table_data(
            params.schema,
            params.table,
            clamped_limit,
            params.offset,
            params.filter,
            params.sort_col,
            params.sort_dir,
        ),
    )
    .await?;
    cap_oversized_page_payload(&mut res);
    Ok(res)
}

pub async fn fetch_table_data_with_sort_rules_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
    params: TableDataQueryParams<'_>,
    sort_rules: &[crate::drivers::traits::SortRule],
    skip_count: bool,
) -> Result<QueryResult, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let clamped_limit = params.limit.clamp(1, DEFAULT_QUERY_ROW_CAP as u32);
    let session_entry = session_mgr.get_session_entry(tab_id).await?;
    let timeout_secs = session_entry.query_timeout_seconds.map(u64::from);
    let conn = session_entry.connection;
    let mut res = run_with_timeout(
        &*conn,
        timeout_secs,
        conn.fetch_table_data_with_sort_rules(
            params.schema,
            params.table,
            clamped_limit,
            params.offset,
            params.filter,
            sort_rules,
            skip_count,
        ),
    )
    .await?;
    cap_oversized_page_payload(&mut res);
    Ok(res)
}

fn canonical_driver_str(driver: Option<DatabaseDriver>, fallback: Option<&str>) -> &str {
    match driver {
        Some(d) => d.as_dialect_str(),
        None => fallback.unwrap_or("postgres"),
    }
}

pub async fn count_table_rows_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
    schema: Option<&str>,
    table: &str,
    filter: Option<&str>,
    driver: Option<&str>,
) -> Result<u64, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let session_entry = session_mgr.get_session_entry(tab_id).await?;
    let timeout_secs = session_entry
        .query_timeout_seconds
        .map(u64::from)
        .or(Some(DEFAULT_METADATA_TIMEOUT_SECS));
    let in_tx = session_entry.connection.is_in_transaction() == Some(true);
    let conn = if in_tx {
        session_entry.connection
    } else {
        let meta_conn = match session_entry.database.as_deref() {
            Some(db) => {
                session_mgr
                    .get_db_metadata_session(&session_entry.connection_id, db)
                    .await
            }
            None => None,
        };
        match meta_conn {
            Some(c) => c,
            None => session_mgr
                .get_cached_metadata_session(&session_entry.connection_id)
                .await
                .unwrap_or(session_entry.connection),
        }
    };
    let drv = canonical_driver_str(conn.driver_type(), driver);
    let from_clause = quote_keyset_table_ref(schema, table, drv);
    let where_clause = build_safe_where_clause(filter, drv)?;
    let count_sql = format!("SELECT COUNT(*) FROM {}{};", from_clause, where_clause);
    let res = run_with_timeout(&*conn, timeout_secs, conn.execute_query(&count_sql)).await?;
    let count = res
        .rows
        .first()
        .and_then(|r| r.first())
        .and_then(|v| v.as_i64())
        .map(|n| n.max(0) as u64)
        .unwrap_or(0);
    Ok(count)
}

pub async fn fetch_table_data_keyset_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
    params: KeysetTableQueryParams<'_>,
) -> Result<QueryResult, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let limit = params.limit.clamp(1, DEFAULT_QUERY_ROW_CAP as u32);
    let session_entry = session_mgr.get_session_entry(tab_id).await?;
    let timeout_secs = session_entry.query_timeout_seconds.map(u64::from);
    let conn = session_entry.connection;
    let schema = params.schema;
    let table = params.table;
    let filter = params.filter;
    let key_columns = params.key_columns;
    let cursor_values = params.cursor_values;
    let direction = params.direction;
    let sort_dir = params.sort_dir;
    let driver = params.driver;
    if key_columns.is_empty() {
        let mut res = run_with_timeout(
            &*conn,
            timeout_secs,
            conn.fetch_table_data(schema, table, limit, 0, filter, None, sort_dir),
        )
        .await?;
        cap_oversized_page_payload(&mut res);
        return Ok(res);
    }

    let drv = canonical_driver_str(conn.driver_type(), driver);
    let from_clause = quote_keyset_table_ref(schema, table, drv);
    let base_where = build_safe_where_clause(filter, drv)?;
    let dir = if cursor_values.is_none() {
        KeysetDirection::Next
    } else {
        KeysetDirection::from_str_opt(direction)
    };
    let (keyset_pred, order_clause, needs_reverse) = build_keyset_clause(
        &key_columns,
        cursor_values.as_deref(),
        dir,
        sort_dir.unwrap_or("ASC"),
        drv,
    )?;

    let combined_where = match (base_where.is_empty(), keyset_pred) {
        (true, None) => String::new(),
        (true, Some(pred)) => format!(" WHERE {}", pred),
        (false, None) => base_where,
        (false, Some(pred)) => {
            let inner = base_where.strip_prefix(" WHERE ").unwrap_or(&base_where);
            format!(" WHERE ({}) AND ({})", inner, pred)
        }
    };

    let fetch_limit = limit.saturating_add(1);
    let sql = if drv == "mssql" {
        format!(
            "SELECT TOP {} * FROM {}{}{};",
            fetch_limit, from_clause, combined_where, order_clause
        )
    } else {
        format!(
            "SELECT * FROM {}{}{} LIMIT {};",
            from_clause, combined_where, order_clause, fetch_limit
        )
    };

    let mut res = run_with_timeout(&*conn, timeout_secs, conn.execute_query(&sql)).await?;
    for col in &mut res.columns {
        if key_columns
            .iter()
            .any(|k| k.eq_ignore_ascii_case(&col.name))
        {
            col.is_primary_key = Some(true);
        }
    }

    let has_more = res.rows.len() > limit as usize;
    if has_more {
        res.rows.truncate(limit as usize);
    }
    if needs_reverse {
        res.rows.reverse();
    }

    let has_more_forward = if dir == KeysetDirection::Prev {
        !res.rows.is_empty()
    } else {
        has_more
    };

    let next_cursor = if let Some(last_row) = res.rows.last() {
        let mut vals = Vec::with_capacity(key_columns.len());
        let mut all_found = true;
        for key_col in &key_columns {
            if let Some(idx) = res
                .columns
                .iter()
                .position(|c| c.name.eq_ignore_ascii_case(key_col))
            {
                if let Some(val) = last_row.get(idx) {
                    vals.push(val.clone());
                } else {
                    all_found = false;
                    break;
                }
            } else {
                all_found = false;
                break;
            }
        }
        if all_found {
            Some(vals)
        } else {
            None
        }
    } else {
        None
    };

    cap_oversized_page_payload(&mut res);
    Ok(res.with_keyset_cursor(next_cursor, has_more_forward))
}

pub async fn cancel_query_impl(session_mgr: &SessionManager, tab_id: &str) -> Result<(), AppError> {
    let conn = session_mgr.get_session(tab_id).await?;
    conn.cancel().await
}

pub async fn set_autocommit_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
    enabled: bool,
) -> Result<(), AppError> {
    let conn = session_mgr.get_session(tab_id).await?;
    conn.set_autocommit(enabled).await
}

pub async fn commit_transaction_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
) -> Result<(), AppError> {
    let conn = session_mgr.get_session(tab_id).await?;
    conn.commit().await
}

pub async fn rollback_transaction_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
) -> Result<(), AppError> {
    let conn = session_mgr.get_session(tab_id).await?;
    conn.rollback().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{CellValue, ColumnMeta, TruncationReason};

    #[test]
    fn test_cap_oversized_page_payload_leaves_normal_pages_untouched_and_caps_huge_pages() {
        let mut normal = QueryResult::new(
            vec![ColumnMeta::new("Data", "TEXT", false)],
            vec![vec![CellValue::Text("a".repeat(1_000_000))]],
            1,
            None,
        );
        cap_oversized_page_payload(&mut normal);
        assert_eq!(normal.truncated, None);
        if let CellValue::Text(s) = &normal.rows[0][0] {
            assert_eq!(s.len(), 1_000_000);
        }

        // 2 rows x 18 MB = 36 MB (> 32 MB cap)
        let huge_str = "b".repeat(18 * 1024 * 1024);
        let mut huge = QueryResult::new(
            vec![ColumnMeta::new("Data", "TEXT", false)],
            vec![
                vec![CellValue::Text(huge_str.clone())],
                vec![CellValue::Text(huge_str)],
            ],
            1,
            None,
        );
        cap_oversized_page_payload(&mut huge);
        assert_eq!(huge.truncated, Some(true));
        assert_eq!(
            huge.truncation_reason,
            Some(TruncationReason::ByteCapReached)
        );
        if let CellValue::Text(s) = &huge.rows[0][0] {
            assert!(s.len() < 300_000);
            assert!(s.contains("[truncated"));
        }
    }

    #[test]
    fn test_cap_oversized_page_payload_truncates_json_and_enforces_total_budget() {
        // 1. Oversized CellValue::Json (> 256 KB) in a > 32 MiB page
        let big_json = serde_json::json!({ "payload": "x".repeat(33 * 1024 * 1024) });
        let mut json_page = QueryResult::new(
            vec![ColumnMeta::new("Doc", "JSON", false)],
            vec![vec![CellValue::Json(big_json)]],
            1,
            None,
        );
        cap_oversized_page_payload(&mut json_page);
        assert_eq!(json_page.truncated, Some(true));
        assert_eq!(
            json_page.truncation_reason,
            Some(TruncationReason::ByteCapReached)
        );
        match &json_page.rows[0][0] {
            CellValue::Json(serde_json::Value::String(s)) => {
                assert!(s.len() < 300_000);
                assert!(s.contains("[truncated"));
            }
            other => panic!("expected truncated Json(String), got {:?}", other),
        }

        // 2. Many medium cells (< 256 KB each) whose sum exceeds 32 MiB -> row-level budget cap
        let chunk = "m".repeat(200_000); // 200 KB < 256 KB per cell
        let rows: Vec<Vec<CellValue>> = (0..180)
            .map(|_| vec![CellValue::Text(chunk.clone())])
            .collect(); // 180 * 200 KB = 36 MB > 32 MiB
        let mut many_rows =
            QueryResult::new(vec![ColumnMeta::new("Data", "TEXT", false)], rows, 1, None);
        cap_oversized_page_payload(&mut many_rows);
        assert_eq!(many_rows.truncated, Some(true));
        assert_eq!(
            many_rows.truncation_reason,
            Some(TruncationReason::ByteCapReached)
        );
        assert!(many_rows.rows.len() < 180);
        let remaining: usize = many_rows
            .rows
            .iter()
            .flat_map(|r| r.iter())
            .map(cell_byte_len)
            .sum();
        assert!(remaining <= MAX_PAGE_IPC_BYTES);
    }

    #[tokio::test]
    async fn test_fetch_table_data_keyset_matches_key_columns_case_insensitively() {
        let mgr = SessionManager::new();
        let conn = std::sync::Arc::new(
            crate::drivers::SqliteConnection::open_in_memory().expect("open sqlite"),
        );
        conn.execute_query("CREATE TABLE items (ID INTEGER PRIMARY KEY, Name TEXT);")
            .await
            .unwrap();
        conn.execute_query("INSERT INTO items VALUES (1, 'a'), (2, 'b'), (3, 'c');")
            .await
            .unwrap();
        mgr.register_session("tab-ks", "conn-ks", conn).await;

        let res = fetch_table_data_keyset_impl(
            &mgr,
            "tab-ks",
            KeysetTableQueryParams {
                schema: None,
                table: "items",
                limit: 2,
                filter: None,
                key_columns: vec!["id".to_string()], // lowercase vs schema column "ID"
                cursor_values: None,
                direction: Some("next"),
                sort_dir: Some("ASC"),
                driver: Some("sqlite"),
            },
        )
        .await
        .expect("keyset fetch should succeed");
        assert_eq!(res.rows.len(), 2);
        assert_eq!(res.has_more, Some(true));
        assert_eq!(res.next_cursor, Some(vec![CellValue::Integer(2)]));
    }
}
