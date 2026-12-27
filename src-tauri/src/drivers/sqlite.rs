use crate::drivers::traits::{
    build_safe_where_clause, Chunk, DatabaseConnection, SchemaNode, SchemaNodeType, StreamOutcome,
};
use crate::error::AppError;
use crate::models::connection::ConnectionConfig;
use crate::models::query::{CellValue, ColumnMeta, QueryResult};
use async_trait::async_trait;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Clone)]
pub struct SqliteConnection {
    conn: Arc<Mutex<rusqlite::Connection>>,
    interrupt_handle: Arc<Mutex<rusqlite::InterruptHandle>>,
    database_name: String,
    file_path: Option<String>,
    auto_reconnect: bool,
    read_only: bool,
    autocommit: Arc<AtomicBool>,
    in_tx: Arc<AtomicBool>,
    reconnect_count: Arc<AtomicU64>,
    pk_meta_cache: crate::drivers::PkMetaCache,
}

/// Splits a SQL string into individual statements while respecting single quotes,
/// double quotes, backticks, bracketed identifiers ([...]), line comments (--),
/// and block comments (/* ... */).
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    crate::services::sql_dialect::split_raw_sql_statements(
        sql,
        Some(crate::drivers::SqlDialect::Sqlite),
    )
}

impl SqliteConnection {
    pub fn open_in_memory() -> Result<Self, AppError> {
        let conn = rusqlite::Connection::open_in_memory()?;
        let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
        let interrupt_handle = Arc::new(Mutex::new(conn.get_interrupt_handle()));
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            interrupt_handle,
            database_name: "main".to_string(),
            file_path: None,
            auto_reconnect: false,
            read_only: false,
            autocommit: Arc::new(AtomicBool::new(true)),
            in_tx: Arc::new(AtomicBool::new(false)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            pk_meta_cache: Arc::new(Mutex::new(std::collections::HashMap::new())),
        })
    }

    pub fn open(path: &str) -> Result<Self, AppError> {
        let conn = rusqlite::Connection::open(path)?;
        let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
        let interrupt_handle = Arc::new(Mutex::new(conn.get_interrupt_handle()));
        let db_name = std::path::Path::new(path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("main")
            .to_string();
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            interrupt_handle,
            database_name: db_name,
            file_path: Some(path.to_string()),
            auto_reconnect: true,
            read_only: false,
            autocommit: Arc::new(AtomicBool::new(true)),
            in_tx: Arc::new(AtomicBool::new(false)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            pk_meta_cache: Arc::new(Mutex::new(std::collections::HashMap::new())),
        })
    }

    /// Only genuine file/connection handle loss errors may trigger auto-reconnect.
    /// Never reconnect on syntax errors, constraint violations, busy/locked, or interrupts.
    pub(crate) fn is_reconnectable_error(err: &rusqlite::Error) -> bool {
        matches!(
            err,
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error {
                    code: rusqlite::ErrorCode::CannotOpen | rusqlite::ErrorCode::SystemIoFailure,
                    ..
                },
                _
            )
        )
    }

    pub fn from_config(config: &ConnectionConfig) -> Result<Self, AppError> {
        let mut instance =
            if config.database == ":memory:" || config.database.starts_with("sqlite::memory:") {
                Self::open_in_memory()?
            } else {
                Self::open(&config.database)?
            };
        instance.auto_reconnect = config.auto_reconnect.unwrap_or(true);
        if config.read_only.unwrap_or(false) {
            instance.read_only = true;
            let conn = instance
                .conn
                .try_lock()
                .map_err(|e| AppError::Other(e.to_string()))?;
            conn.execute_batch("PRAGMA query_only = ON;")?;
        }
        Ok(instance)
    }

    fn execute_single_stmt(
        conn: &rusqlite::Connection,
        sql: &str,
    ) -> Result<QueryResult, rusqlite::Error> {
        Self::execute_single_stmt_with_budget(conn, sql, None)
    }

    fn execute_single_stmt_with_budget(
        conn: &rusqlite::Connection,
        sql: &str,
        page_byte_budget: Option<(usize, usize)>,
    ) -> Result<QueryResult, rusqlite::Error> {
        let mut stmt = conn.prepare(sql)?;
        let col_count = stmt.column_count();

        if col_count > 0 {
            let columns: Vec<ColumnMeta> = stmt
                .columns()
                .map(|col| ColumnMeta::new(col.name(), col.decl_type().unwrap_or("TEXT"), true))
                .collect();

            let mut rows = stmt.query([])?;
            let mut rows_out = Vec::new();
            let mut total_bytes: usize = 0;
            let mut raw_total_bytes: u64 = 0;
            let mut truncated_any = false;

            while let Some(row) = rows.next()? {
                let mut row_values = Vec::with_capacity(col_count);
                for i in 0..col_count {
                    let val_ref = row.get_ref(i)?;
                    let cell_val = match val_ref {
                        rusqlite::types::ValueRef::Null => CellValue::Null,
                        rusqlite::types::ValueRef::Integer(n) => CellValue::Integer(n),
                        rusqlite::types::ValueRef::Real(f) => CellValue::Float(f),
                        rusqlite::types::ValueRef::Text(bytes) => {
                            raw_total_bytes += bytes.len() as u64;
                            if let Some((budget, cap)) = page_byte_budget {
                                if total_bytes + bytes.len() > budget && bytes.len() > cap {
                                    let mut end = cap;
                                    while end > 0 && (bytes[end] & 0xC0) == 0x80 {
                                        end -= 1;
                                    }
                                    let mut text =
                                        String::from_utf8_lossy(&bytes[..end]).into_owned();
                                    text.push_str(&format!(
                                        "… [truncated {} bytes]",
                                        bytes.len() - end
                                    ));
                                    total_bytes += cap;
                                    truncated_any = true;
                                    CellValue::Text(text)
                                } else {
                                    total_bytes += bytes.len();
                                    CellValue::Text(String::from_utf8_lossy(bytes).into_owned())
                                }
                            } else {
                                CellValue::Text(String::from_utf8_lossy(bytes).into_owned())
                            }
                        }
                        rusqlite::types::ValueRef::Blob(b) => {
                            use base64::Engine;
                            raw_total_bytes += b.len() as u64;
                            if let Some((budget, cap)) = page_byte_budget {
                                if total_bytes + b.len() > budget && b.len() > cap {
                                    total_bytes += cap;
                                    truncated_any = true;
                                    CellValue::Bytes(
                                        base64::engine::general_purpose::STANDARD.encode(&b[..cap]),
                                    )
                                } else {
                                    total_bytes += b.len();
                                    CellValue::Bytes(
                                        base64::engine::general_purpose::STANDARD.encode(b),
                                    )
                                }
                            } else {
                                CellValue::Bytes(
                                    base64::engine::general_purpose::STANDARD.encode(b),
                                )
                            }
                        }
                    };
                    row_values.push(cell_val);
                }
                rows_out.push(row_values);
            }

            let rows_affected = if crate::drivers::is_write_sql_for_dialect(
                sql,
                crate::drivers::SqlDialect::Sqlite,
            ) {
                Some(conn.changes().max(rows_out.len() as u64))
            } else {
                None
            };
            let mut res = QueryResult::new(columns, rows_out, 0, rows_affected);
            if truncated_any {
                res.truncated = Some(true);
                res.truncation_reason = Some(crate::models::TruncationReason::ByteCapReached);
                res.truncated_bytes = Some(raw_total_bytes);
            }
            Ok(res)
        } else {
            let rows_affected = stmt.execute([])? as u64;
            Ok(QueryResult::new(
                Vec::new(),
                Vec::new(),
                0,
                Some(rows_affected),
            ))
        }
    }

    fn execute_on_conn(
        conn: &rusqlite::Connection,
        sql: &str,
        start: std::time::Instant,
    ) -> Result<QueryResult, rusqlite::Error> {
        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            let elapsed = start.elapsed().as_millis() as u64;
            return Ok(QueryResult::new(Vec::new(), Vec::new(), elapsed, Some(0)));
        }

        if statements.len() > 1 {
            let has_select = statements.iter().any(|s| {
                let up = s.trim().to_uppercase();
                up.starts_with("SELECT") || up.starts_with("WITH") || up.starts_with("PRAGMA")
            });

            if !has_select {
                conn.execute_batch(sql)?;
                let elapsed = start.elapsed().as_millis() as u64;
                return Ok(QueryResult::new(Vec::new(), Vec::new(), elapsed, Some(0)));
            }

            let mut last_result = QueryResult::new(Vec::new(), Vec::new(), 0, Some(0));
            for stmt_sql in statements {
                last_result = Self::execute_single_stmt(conn, &stmt_sql)?;
            }
            let elapsed = start.elapsed().as_millis() as u64;
            last_result.execution_time_ms = elapsed;
            return Ok(last_result);
        }

        let mut res = Self::execute_single_stmt(conn, &statements[0])?;
        res.execution_time_ms = start.elapsed().as_millis() as u64;
        Ok(res)
    }

    fn stream_on_conn(
        conn: &rusqlite::Connection,
        sql: &str,
        chunk_rows: usize,
        tx: &tokio::sync::mpsc::Sender<Chunk>,
    ) -> Result<StreamOutcome, rusqlite::Error> {
        let chunk_rows = chunk_rows.max(1);
        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            return Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            });
        }

        let last_idx = statements.len() - 1;
        for stmt_sql in &statements[..last_idx] {
            Self::execute_single_stmt(conn, stmt_sql)?;
        }

        let mut stmt = conn.prepare(&statements[last_idx])?;
        let col_count = stmt.column_count();
        if col_count == 0 {
            stmt.execute([])?;
            return Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            });
        }

        let columns: Arc<Vec<ColumnMeta>> = Arc::new(
            stmt.columns()
                .map(|col| ColumnMeta::new(col.name(), col.decl_type().unwrap_or("TEXT"), true))
                .collect(),
        );

        let mut rows = stmt.query([])?;
        let mut batch: Vec<Vec<CellValue>> = Vec::with_capacity(chunk_rows);
        let mut rows_sent: u64 = 0;

        while let Some(row) = rows.next()? {
            let mut row_values = Vec::with_capacity(col_count);
            for i in 0..col_count {
                let val_ref = row.get_ref(i)?;
                let cell_val = match val_ref {
                    rusqlite::types::ValueRef::Null => CellValue::Null,
                    rusqlite::types::ValueRef::Integer(n) => CellValue::Integer(n),
                    rusqlite::types::ValueRef::Real(f) => CellValue::Float(f),
                    rusqlite::types::ValueRef::Text(bytes) => {
                        CellValue::Text(String::from_utf8_lossy(bytes).into_owned())
                    }
                    rusqlite::types::ValueRef::Blob(b) => {
                        use base64::Engine;
                        CellValue::Bytes(base64::engine::general_purpose::STANDARD.encode(b))
                    }
                };
                row_values.push(cell_val);
            }
            batch.push(row_values);

            if batch.len() >= chunk_rows {
                let count = batch.len() as u64;
                let chunk = Chunk {
                    columns: Arc::clone(&columns),
                    rows: std::mem::replace(&mut batch, Vec::with_capacity(chunk_rows)),
                };
                if tx.blocking_send(chunk).is_err() {
                    return Ok(StreamOutcome {
                        rows_sent,
                        stopped_early: true,
                    });
                }
                rows_sent += count;
            }
        }

        if !batch.is_empty() {
            let count = batch.len() as u64;
            let chunk = Chunk {
                columns: Arc::clone(&columns),
                rows: batch,
            };
            if tx.blocking_send(chunk).is_err() {
                return Ok(StreamOutcome {
                    rows_sent,
                    stopped_early: true,
                });
            }
            rows_sent += count;
        } else if rows_sent == 0 && !columns.is_empty() {
            let chunk = Chunk {
                columns,
                rows: Vec::new(),
            };
            if tx.blocking_send(chunk).is_err() {
                return Ok(StreamOutcome {
                    rows_sent: 0,
                    stopped_early: true,
                });
            }
        }

        Ok(StreamOutcome {
            rows_sent,
            stopped_early: false,
        })
    }
}

#[async_trait]
impl DatabaseConnection for SqliteConnection {
    async fn test_connection(&self) -> Result<u64, AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            conn_guard.query_row("SELECT 1;", [], |_| Ok(()))?;
            let elapsed = start.elapsed().as_millis() as u64;
            Ok(elapsed)
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite test_connection task failed: {}", e)))?
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        if self.read_only
            && crate::drivers::is_read_only_blocked_sql_for_dialect(
                sql,
                crate::drivers::SqlDialect::Sqlite,
            )
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let mut conn = Arc::clone(&self.conn).lock_owned().await;
        let this = self.clone();
        let sql_owned = sql.to_string();
        let res = tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            match Self::execute_on_conn(&conn, &sql_owned, start) {
                Ok(res) => {
                    this.in_tx.store(!conn.is_autocommit(), Ordering::SeqCst);
                    Ok(res)
                }
                Err(err) => {
                    let ac = this.autocommit.load(Ordering::SeqCst);
                    let conn_is_autocommit = conn.is_autocommit();
                    this.in_tx.store(!conn_is_autocommit, Ordering::SeqCst);
                    if this.auto_reconnect
                        && ac
                        && conn_is_autocommit
                        && Self::is_reconnectable_error(&err)
                    {
                        if let Some(ref path) = this.file_path {
                            if let Ok(new_conn) = rusqlite::Connection::open(path) {
                                let _ =
                                    new_conn.busy_timeout(std::time::Duration::from_millis(5000));
                                if this.read_only {
                                    let _ = new_conn.execute_batch("PRAGMA query_only = ON;");
                                }
                                let new_handle = new_conn.get_interrupt_handle();
                                *conn = new_conn;
                                *this.interrupt_handle.blocking_lock() = new_handle;
                                this.reconnect_count.fetch_add(1, Ordering::SeqCst);
                                let retry_res = Self::execute_on_conn(
                                    &conn,
                                    &sql_owned,
                                    std::time::Instant::now(),
                                );
                                this.in_tx.store(!conn.is_autocommit(), Ordering::SeqCst);
                                return retry_res.map_err(AppError::from);
                            }
                        }
                    }
                    Err(AppError::from(err))
                }
            }
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite execute_query task failed: {}", e)))??;
        if crate::drivers::should_invalidate_pk_cache_for_sql(
            sql,
            crate::drivers::SqlDialect::Sqlite,
        ) {
            self.pk_meta_cache.lock().await.clear();
        }
        Ok(res)
    }

    async fn execute_bulk_sql(&self, sql: &str) -> Result<u64, AppError> {
        if self.read_only {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let in_tx = Arc::clone(&self.in_tx);
        let sql_owned = sql.to_string();
        tokio::task::spawn_blocking(move || {
            let before = conn_guard.total_changes();
            let res = conn_guard.execute_batch(&sql_owned);
            in_tx.store(!conn_guard.is_autocommit(), Ordering::SeqCst);
            res.map(|()| conn_guard.total_changes().saturating_sub(before))
                .map_err(AppError::from)
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite bulk execute task failed: {}", e)))?
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }

    async fn stream_query(
        &self,
        sql: &str,
        chunk_rows: usize,
        tx: tokio::sync::mpsc::Sender<Chunk>,
    ) -> Result<StreamOutcome, AppError> {
        if self.read_only
            && crate::drivers::is_read_only_blocked_sql_for_dialect(
                sql,
                crate::drivers::SqlDialect::Sqlite,
            )
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let sql_owned = sql.to_string();

        tokio::task::spawn_blocking(move || {
            Self::stream_on_conn(&conn_guard, &sql_owned, chunk_rows, &tx).map_err(AppError::from)
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite streaming task failed: {}", e)))?
    }

    async fn fetch_table_data(
        &self,
        schema: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
        filter: Option<&str>,
        sort_col: Option<&str>,
        sort_dir: Option<&str>,
    ) -> Result<QueryResult, AppError> {
        self.fetch_table_data_with_options(
            schema, table, limit, offset, filter, sort_col, sort_dir, false,
        )
        .await
    }

    async fn fetch_table_data_with_options(
        &self,
        schema: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
        filter: Option<&str>,
        sort_col: Option<&str>,
        sort_dir: Option<&str>,
        skip_count: bool,
    ) -> Result<QueryResult, AppError> {
        let rules = crate::drivers::traits::single_sort_rules(sort_col, sort_dir);
        self.fetch_table_data_with_sort_rules(
            schema, table, limit, offset, filter, &rules, skip_count,
        )
        .await
    }

    async fn fetch_table_data_with_sort_rules(
        &self,
        schema: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
        filter: Option<&str>,
        sort_rules: &[crate::drivers::traits::SortRule],
        skip_count: bool,
    ) -> Result<QueryResult, AppError> {
        let escaped_table = table.replace('"', "\"\"");
        let from_clause = if let Some(sch) = schema {
            let escaped_schema = sch.replace('"', "\"\"");
            format!("\"{}\".\"{}\"", escaped_schema, escaped_table)
        } else {
            format!("\"{}\"", escaped_table)
        };

        let where_clause = build_safe_where_clause(filter, "sqlite")?;
        let order_clause = crate::drivers::traits::build_order_by_clause(sort_rules, "sqlite");

        let (total_count, is_approx_count) = if skip_count {
            (None, false)
        } else if where_clause.is_empty() {
            // O(log N) approximate row count via MAX(_rowid_) avoids full B-tree scans on multi-GB tables
            let max_rowid_sql = format!("SELECT COALESCE(MAX(_rowid_), 0) FROM {};", from_clause);
            match self.execute_query(&max_rowid_sql).await {
                Ok(est_res) => match est_res.rows.first().and_then(|r| r.first()) {
                    Some(CellValue::Integer(n)) => (Some((*n).max(0) as u64), true),
                    _ => (None, false),
                },
                Err(_) => {
                    // Fallback to COUNT(*) for WITHOUT ROWID tables
                    let count_sql = format!("SELECT COUNT(*) FROM {};", from_clause);
                    match self.execute_query(&count_sql).await {
                        Ok(count_res) => match count_res.rows.first().and_then(|r| r.first()) {
                            Some(CellValue::Integer(n)) => (Some((*n).max(0) as u64), false),
                            _ => (None, false),
                        },
                        Err(_) => (None, false),
                    }
                }
            }
        } else {
            let count_sql = format!("SELECT COUNT(*) FROM {}{};", from_clause, where_clause);
            match self.execute_query(&count_sql).await {
                Ok(count_res) => match count_res.rows.first().and_then(|r| r.first()) {
                    Some(CellValue::Integer(n)) => (Some((*n).max(0) as u64), false),
                    _ => (None, false),
                },
                Err(_) => (None, false),
            }
        };

        let sql = format!(
            "SELECT * FROM {}{}{} LIMIT {} OFFSET {};",
            from_clause, where_clause, order_clause, limit, offset
        );
        let start = std::time::Instant::now();
        let mut res = {
            let conn_guard = Arc::clone(&self.conn).lock_owned().await;
            tokio::task::spawn_blocking(move || {
                Self::execute_single_stmt_with_budget(
                    &conn_guard,
                    &sql,
                    Some((16 * 1024 * 1024, 262_144)),
                )
            })
            .await
            .map_err(|e| AppError::Other(format!("SQLite fetch_table_data task failed: {}", e)))?
            .map_err(AppError::from)?
        };
        res.execution_time_ms = start.elapsed().as_millis() as u64;
        crate::drivers::reconcile_page_row_count(
            &mut res,
            total_count,
            is_approx_count,
            limit,
            offset,
        );

        // Populate is_primary_key and is_auto_increment from TTL-cached PRAGMA table_info
        if !res.columns.is_empty() {
            let cache_key = format!("{}.{}", schema.unwrap_or("main"), table);
            let cached_flags = crate::drivers::get_cached_pk_meta(
                &self.pk_meta_cache,
                &cache_key,
                crate::drivers::PK_META_CACHE_TTL,
            )
            .await;
            let flags = if let Some(f) = cached_flags {
                f
            } else {
                let pragma_sql = if let Some(sch) = schema {
                    format!(
                        "PRAGMA \"{}\".table_info(\"{}\");",
                        sch.replace('"', "\"\""),
                        escaped_table
                    )
                } else {
                    format!("PRAGMA table_info(\"{}\");", escaped_table)
                };
                let pragma_res = {
                    let conn_guard = Arc::clone(&self.conn).lock_owned().await;
                    tokio::task::spawn_blocking(move || {
                        Self::execute_on_conn(&conn_guard, &pragma_sql, std::time::Instant::now())
                    })
                    .await
                    .map_err(|e| AppError::Other(format!("SQLite pragma task failed: {}", e)))?
                };
                let mut fetched: std::collections::HashMap<String, (bool, bool)> =
                    std::collections::HashMap::new();
                if let Ok(info_res) = pragma_res {
                    let mut pk_count = 0usize;
                    let mut raw_flags: Vec<(String, bool, bool)> = Vec::new();
                    for row in &info_res.rows {
                        if let (
                            Some(CellValue::Text(name)),
                            Some(CellValue::Text(col_type)),
                            Some(CellValue::Integer(pk)),
                        ) = (row.get(1), row.get(2), row.get(5))
                        {
                            let is_pk = *pk > 0;
                            if is_pk {
                                pk_count += 1;
                            }
                            let is_int_pk = is_pk && col_type.eq_ignore_ascii_case("INTEGER");
                            raw_flags.push((name.clone(), is_pk, is_int_pk));
                        }
                    }
                    for (name, is_pk, is_int_pk) in raw_flags {
                        fetched.insert(name, (is_pk, is_int_pk && pk_count == 1));
                    }
                    if !fetched.is_empty() {
                        crate::drivers::put_cached_pk_meta(
                            &self.pk_meta_cache,
                            cache_key,
                            fetched.clone(),
                        )
                        .await;
                    }
                }
                fetched
            };
            for col in &mut res.columns {
                if let Some(&(is_pk, is_auto)) = flags.get(&col.name) {
                    col.is_primary_key = Some(is_pk);
                    col.is_auto_increment = Some(is_auto);
                }
            }
        }

        Ok(res)
    }

    async fn invalidate_metadata_cache(&self) {
        self.pk_meta_cache.lock().await.clear();
    }

    async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, AppError> {
        self.pk_meta_cache.lock().await.clear();
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let db_name = self.database_name.clone();
        tokio::task::spawn_blocking(move || {
            let mut stmt = conn_guard.prepare(
                "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name;"
            )?;
            let mut rows = stmt.query([])?;
            let mut children = Vec::new();
            while let Some(row) = rows.next()? {
                let type_str: String = row.get(0)?;
                let name: String = row.get(1)?;
                let tbl_name: Option<String> = row.get(2).ok();
                let sql_ddl: Option<String> = row.get(3).ok();

                let node_type = match type_str.as_str() {
                    "view" => SchemaNodeType::View,
                    "trigger" => SchemaNodeType::Trigger,
                    _ => SchemaNodeType::Table,
                };

                let mut node = SchemaNode::new(name, node_type).with_schema("main");
                if let Some(ddl) = sql_ddl {
                    node = node.with_meta("ddl", ddl);
                }
                if let Some(target_table) = tbl_name {
                    node = node.with_meta("table_name", target_table);
                }
                children.push(node);
            }
            let db_node =
                SchemaNode::new(&db_name, SchemaNodeType::Database).with_children(children);
            Ok(vec![db_node])
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite fetch_schema_tree task failed: {}", e)))?
    }

    async fn commit(&self) -> Result<(), AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let ac = self.autocommit.load(Ordering::SeqCst);
        let in_tx = Arc::clone(&self.in_tx);
        tokio::task::spawn_blocking(move || {
            let res = (|| -> Result<(), rusqlite::Error> {
                if !conn_guard.is_autocommit() {
                    conn_guard.execute_batch("COMMIT;")?;
                }
                if !ac {
                    conn_guard.execute_batch("BEGIN;")?;
                }
                Ok(())
            })();
            in_tx.store(!conn_guard.is_autocommit(), Ordering::SeqCst);
            res.map_err(AppError::from)
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite commit task failed: {}", e)))?
    }

    async fn rollback(&self) -> Result<(), AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let ac = self.autocommit.load(Ordering::SeqCst);
        let in_tx = Arc::clone(&self.in_tx);
        tokio::task::spawn_blocking(move || {
            let res = (|| -> Result<(), rusqlite::Error> {
                if !conn_guard.is_autocommit() {
                    conn_guard.execute_batch("ROLLBACK;")?;
                }
                if !ac {
                    conn_guard.execute_batch("BEGIN;")?;
                }
                Ok(())
            })();
            in_tx.store(!conn_guard.is_autocommit(), Ordering::SeqCst);
            res.map_err(AppError::from)
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite rollback task failed: {}", e)))?
    }

    async fn cancel(&self) -> Result<(), AppError> {
        self.interrupt_handle.lock().await.interrupt();
        Ok(())
    }

    async fn set_autocommit(&self, enabled: bool) -> Result<(), AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let in_tx = Arc::clone(&self.in_tx);
        let autocommit = Arc::clone(&self.autocommit);
        tokio::task::spawn_blocking(move || {
            let res = (|| -> Result<(), rusqlite::Error> {
                if !enabled {
                    if conn_guard.is_autocommit() {
                        conn_guard.execute_batch("BEGIN;")?;
                    }
                } else if !conn_guard.is_autocommit() {
                    conn_guard.execute_batch("COMMIT;")?;
                }
                Ok(())
            })();
            in_tx.store(!conn_guard.is_autocommit(), Ordering::SeqCst);
            res?;
            autocommit.store(enabled, Ordering::SeqCst);
            Ok::<(), AppError>(())
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite set_autocommit task failed: {}", e)))?
    }

    fn driver_type(&self) -> Option<crate::models::DatabaseDriver> {
        Some(crate::models::DatabaseDriver::Sqlite)
    }

    fn reconnect_count(&self) -> u64 {
        self.reconnect_count.load(Ordering::SeqCst)
    }

    fn is_in_transaction(&self) -> Option<bool> {
        Some(self.in_tx.load(Ordering::SeqCst))
    }

    async fn get_object_ddl(
        &self,
        _schema: Option<&str>,
        name: &str,
        _object_type: &str,
    ) -> Result<String, AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let name_owned = name.to_string();
        tokio::task::spawn_blocking(move || {
            let mut stmt = conn_guard.prepare("SELECT sql FROM sqlite_master WHERE name = ?;")?;
            let mut rows = stmt.query([name_owned.as_str()])?;
            if let Some(row) = rows.next()? {
                let sql: Option<String> = row.get(0)?;
                if let Some(s) = sql {
                    return Ok(s);
                }
            }
            Err(AppError::NotFound(format!(
                "Object '{}' not found in schema",
                name_owned
            )))
        })
        .await
        .map_err(|e| AppError::Other(format!("SQLite get_object_ddl task failed: {}", e)))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_sqlite_sets_busy_timeout() {
        let db = SqliteConnection::open_in_memory().unwrap();
        let res = db.execute_query("PRAGMA busy_timeout;").await.unwrap();
        assert_eq!(res.rows[0][0], CellValue::Integer(5000));
    }

    #[tokio::test]
    async fn test_fetch_table_data_uses_approx_rowid_and_budget_caps_oversized_cells() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_query("CREATE TABLE big_tbl (id INTEGER PRIMARY KEY, body TEXT);")
            .await
            .unwrap();
        db.execute_query("INSERT INTO big_tbl (body) VALUES ('hello');")
            .await
            .unwrap();

        let page = db
            .fetch_table_data(None, "big_tbl", 100, 0, None, None, None)
            .await
            .unwrap();
        assert_eq!(page.is_approximate_count, None);
        assert_eq!(page.rows_affected, Some(1));
        assert_eq!(page.truncated, None);

        // Test execute_single_stmt_with_budget directly with a small budget (100 bytes, cap 20 bytes)
        let conn = db.conn.lock().await;
        conn.execute(
            "INSERT INTO big_tbl (body) VALUES (?1);",
            [&"x".repeat(500)],
        )
        .unwrap();
        let budgeted = SqliteConnection::execute_single_stmt_with_budget(
            &conn,
            "SELECT id, body FROM big_tbl ORDER BY id;",
            Some((100, 20)),
        )
        .unwrap();
        assert_eq!(budgeted.truncated, Some(true));
        assert_eq!(
            budgeted.truncation_reason,
            Some(crate::models::TruncationReason::ByteCapReached)
        );
        if let CellValue::Text(s) = &budgeted.rows[1][1] {
            assert!(s.len() < 80);
            assert!(s.contains("[truncated"));
        } else {
            panic!("Expected Text cell");
        }
    }

    #[test]
    fn test_sqlite_returning_dml_captures_rows_affected() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT);")
            .unwrap();
        let res = SqliteConnection::execute_single_stmt_with_budget(
            &conn,
            "INSERT INTO t (val) VALUES ('a'), ('b') RETURNING id, val;",
            None,
        )
        .unwrap();
        assert_eq!(res.rows.len(), 2);
        assert_eq!(res.rows_affected, Some(2));
    }
}
