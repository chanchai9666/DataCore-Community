fn split_sql_statements(sql: &str) -> Vec<String> {
    crate::services::sql_dialect::split_raw_sql_statements(
        sql,
        Some(crate::drivers::SqlDialect::Duckdb),
    )
}
use crate::drivers::traits::{
    build_safe_where_clause, Chunk, DatabaseConnection, SchemaNode, SchemaNodeType, StreamOutcome,
};
use crate::error::AppError;
use crate::models::connection::ConnectionConfig;
use crate::models::query::{CellValue, ColumnMeta, QueryResult};
use async_trait::async_trait;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Clone)]
pub struct DuckdbConnection {
    conn: Arc<Mutex<duckdb::Connection>>,
    interrupt_handle: Arc<duckdb::InterruptHandle>,
    database_name: String,
    read_only: bool,
    autocommit: Arc<AtomicBool>,
    in_tx: Arc<AtomicBool>,
    pk_meta_cache: crate::drivers::PkMetaCache,
}

impl DuckdbConnection {
    pub fn from_config(config: &ConnectionConfig) -> Result<Self, AppError> {
        let is_memory = config.database == ":memory:" || config.database.is_empty();
        let read_only = config.read_only.unwrap_or(false);

        let duck_conn = if is_memory {
            duckdb::Connection::open_in_memory().map_err(|e| {
                AppError::Database(format!("Failed to open in-memory DuckDB: {}", e))
            })?
        } else {
            let path = std::path::Path::new(&config.database);
            if read_only {
                let cfg = duckdb::Config::default()
                    .access_mode(duckdb::AccessMode::ReadOnly)
                    .map_err(|e| AppError::Database(format!("Invalid DuckDB config: {}", e)))?;
                duckdb::Connection::open_with_flags(path, cfg).map_err(|e| {
                    AppError::Database(format!(
                        "Failed to open DuckDB file '{}': {}",
                        config.database, e
                    ))
                })?
            } else {
                duckdb::Connection::open(path).map_err(|e| {
                    AppError::Database(format!(
                        "Failed to open DuckDB file '{}': {}",
                        config.database, e
                    ))
                })?
            }
        };

        let db_name = if is_memory {
            "memory".to_string()
        } else {
            std::path::Path::new(&config.database)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("duckdb")
                .to_string()
        };

        let interrupt_handle = duck_conn.interrupt_handle();

        Ok(Self {
            conn: Arc::new(Mutex::new(duck_conn)),
            interrupt_handle,
            database_name: db_name,
            read_only,
            autocommit: Arc::new(AtomicBool::new(true)),
            in_tx: Arc::new(AtomicBool::new(false)),
            pk_meta_cache: Arc::new(Mutex::new(std::collections::HashMap::new())),
        })
    }

    fn value_ref_to_cell(val: duckdb::types::ValueRef) -> CellValue {
        use duckdb::types::ValueRef;
        match val {
            ValueRef::Null => CellValue::Null,
            ValueRef::Boolean(b) => CellValue::Boolean(b),
            ValueRef::TinyInt(n) => CellValue::Integer(n as i64),
            ValueRef::SmallInt(n) => CellValue::Integer(n as i64),
            ValueRef::Int(n) => CellValue::Integer(n as i64),
            ValueRef::BigInt(n) => CellValue::Integer(n),
            ValueRef::HugeInt(n) => CellValue::Text(n.to_string()),
            ValueRef::UTinyInt(n) => CellValue::Integer(n as i64),
            ValueRef::USmallInt(n) => CellValue::Integer(n as i64),
            ValueRef::UInt(n) => CellValue::Integer(n as i64),
            ValueRef::UBigInt(n) => CellValue::Text(n.to_string()),
            ValueRef::Float(f) => CellValue::Float(f as f64),
            ValueRef::Double(d) => CellValue::Float(d),
            ValueRef::Text(bytes) => CellValue::Text(String::from_utf8_lossy(bytes).into_owned()),
            ValueRef::Blob(b) => {
                use base64::Engine;
                CellValue::Bytes(base64::engine::general_purpose::STANDARD.encode(b))
            }
            ValueRef::Date32(days) => CellValue::Text(format_duckdb_date32(days)),
            ValueRef::Time64(unit, val) => CellValue::Text(format_duckdb_time64(unit, val)),
            ValueRef::Timestamp(unit, val) => CellValue::Text(format_duckdb_timestamp(unit, val)),
            ValueRef::Decimal(d) => CellValue::Text(d.to_string()),
            _ => CellValue::Text(format!("{:?}", val)),
        }
    }

    fn execute_single_stmt(
        conn: &duckdb::Connection,
        sql: &str,
    ) -> Result<QueryResult, duckdb::Error> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Ok(QueryResult::new(Vec::new(), Vec::new(), 0, Some(0)));
        }

        let mut stmt = conn.prepare(trimmed)?;
        let is_select = is_duckdb_row_returning_sql(trimmed);

        if is_select {
            let mut rows = stmt.query([])?;
            let (col_count, columns) = if let Some(stmt_ref) = rows.as_ref() {
                let count = stmt_ref.column_count();
                let cols: Vec<ColumnMeta> = (0..count)
                    .map(|i| {
                        let name = stmt_ref
                            .column_name(i)
                            .map(|s| s.to_string())
                            .unwrap_or_else(|_| format!("col_{}", i));
                        let data_type = stmt_ref.column_type(i).to_string();
                        ColumnMeta::new(name, data_type, true)
                    })
                    .collect();
                (count, cols)
            } else {
                (0, Vec::new())
            };

            let mut rows_out = Vec::new();
            while let Some(row) = rows.next()? {
                let mut row_values = Vec::with_capacity(col_count);
                for i in 0..col_count {
                    let val_ref = row.get_ref(i)?;
                    row_values.push(Self::value_ref_to_cell(val_ref));
                }
                rows_out.push(row_values);
            }

            Ok(QueryResult::new(columns, rows_out, 0, None))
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
        conn: &duckdb::Connection,
        sql: &str,
        start: std::time::Instant,
    ) -> Result<QueryResult, duckdb::Error> {
        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            let elapsed = start.elapsed().as_millis() as u64;
            return Ok(QueryResult::new(Vec::new(), Vec::new(), elapsed, Some(0)));
        }

        if statements.len() > 1 {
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
        conn: &duckdb::Connection,
        sql: &str,
        chunk_rows: usize,
        tx: &tokio::sync::mpsc::Sender<Chunk>,
    ) -> Result<StreamOutcome, duckdb::Error> {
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

        let trimmed = statements[last_idx].trim();
        if trimmed.is_empty() {
            return Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            });
        }

        let mut stmt = conn.prepare(trimmed)?;
        let is_select = is_duckdb_row_returning_sql(trimmed);

        if !is_select {
            stmt.execute([])?;
            return Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            });
        }

        let mut rows = stmt.query([])?;
        let (col_count, columns) = if let Some(stmt_ref) = rows.as_ref() {
            let count = stmt_ref.column_count();
            let cols: Vec<ColumnMeta> = (0..count)
                .map(|i| {
                    let name = stmt_ref
                        .column_name(i)
                        .map(|s| s.to_string())
                        .unwrap_or_else(|_| format!("col_{}", i));
                    let data_type = stmt_ref.column_type(i).to_string();
                    ColumnMeta::new(name, data_type, true)
                })
                .collect();
            (count, Arc::new(cols))
        } else {
            (0, Arc::new(Vec::new()))
        };

        let mut batch: Vec<Vec<CellValue>> = Vec::with_capacity(chunk_rows);
        let mut rows_sent: u64 = 0;

        while let Some(row) = rows.next()? {
            let mut row_values = Vec::with_capacity(col_count);
            for i in 0..col_count {
                let val_ref = row.get_ref(i)?;
                row_values.push(Self::value_ref_to_cell(val_ref));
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
impl DatabaseConnection for DuckdbConnection {
    async fn test_connection(&self) -> Result<u64, AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            conn_guard
                .execute_batch("SELECT 1;")
                .map_err(|e| AppError::Database(format!("DuckDB test_connection failed: {}", e)))?;
            Ok(start.elapsed().as_millis() as u64)
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB test_connection task failed: {}", e)))?
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        if self.read_only
            && crate::drivers::is_read_only_blocked_sql_for_dialect(
                sql,
                crate::drivers::SqlDialect::Duckdb,
            )
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let sql_owned = sql.to_string();
        let in_tx = Arc::clone(&self.in_tx);
        let res = tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            let res = Self::execute_on_conn(&conn_guard, &sql_owned, start)
                .map_err(|e| AppError::Database(format!("DuckDB query error: {}", e)))?;
            if let Some(next_tx) = crate::drivers::sql_transaction_transition(
                &sql_owned,
                crate::drivers::SqlDialect::Duckdb,
            ) {
                in_tx.store(next_tx, Ordering::SeqCst);
            }
            Ok::<QueryResult, AppError>(res)
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB execute_query task failed: {}", e)))??;
        if crate::drivers::should_invalidate_pk_cache_for_sql(
            sql,
            crate::drivers::SqlDialect::Duckdb,
        ) {
            self.pk_meta_cache.lock().await.clear();
        }
        Ok(res)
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
                crate::drivers::SqlDialect::Duckdb,
            )
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let sql_owned = sql.to_string();

        tokio::task::spawn_blocking(move || {
            Self::stream_on_conn(&conn_guard, &sql_owned, chunk_rows, &tx)
                .map_err(|e| AppError::Database(format!("DuckDB query error: {}", e)))
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB streaming task failed: {}", e)))?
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
        let from_clause = match schema {
            Some(s) if !s.is_empty() => {
                format!("\"{}\".\"{}\"", s.replace('"', "\"\""), escaped_table)
            }
            _ => format!("\"{}\"", escaped_table),
        };

        let where_clause = build_safe_where_clause(filter, "duckdb")?;
        let order_clause = crate::drivers::traits::build_order_by_clause(sort_rules, "duckdb");

        let total_count = if skip_count {
            None
        } else {
            let count_sql = format!("SELECT COUNT(*) FROM {}{};", from_clause, where_clause);
            match self.execute_query(&count_sql).await {
                Ok(count_res) => {
                    if let Some(first_row) = count_res.rows.first() {
                        match first_row.first() {
                            Some(CellValue::Integer(n)) => Some(*n as u64),
                            _ => None,
                        }
                    } else {
                        None
                    }
                }
                Err(_) => None,
            }
        };

        let sql = format!(
            "SELECT * FROM {}{}{} LIMIT {} OFFSET {};",
            from_clause, where_clause, order_clause, limit, offset
        );
        let mut res = self.execute_query(&sql).await?;
        super::reconcile_page_row_count(&mut res, total_count, false, limit, offset);

        if !res.columns.is_empty() {
            let sch = schema.filter(|s| !s.is_empty()).unwrap_or("main");
            let cache_key = format!("{}.{}", sch, table);
            let cached_flags = crate::drivers::get_cached_pk_meta(
                &self.pk_meta_cache,
                &cache_key,
                crate::drivers::PK_META_CACHE_TTL,
            )
            .await;
            let flags = if let Some(f) = cached_flags {
                f
            } else {
                let pk_sql = format!(
                    "SELECT array_to_string(constraint_column_names, ',') AS pk_cols \
                     FROM duckdb_constraints() \
                     WHERE schema_name = '{}' AND table_name = '{}' AND constraint_type = 'PRIMARY KEY';",
                    sch.replace('\'', "''"),
                    table.replace('\'', "''")
                );
                let mut fetched: std::collections::HashMap<String, (bool, bool)> =
                    std::collections::HashMap::new();
                if let Ok(pk_res) = self.execute_query(&pk_sql).await {
                    for row in &pk_res.rows {
                        if let Some(CellValue::Text(cols_csv)) = row.first() {
                            for col_name in
                                cols_csv.split(',').map(str::trim).filter(|s| !s.is_empty())
                            {
                                fetched.insert(col_name.to_string(), (true, false));
                            }
                        }
                    }
                    crate::drivers::put_cached_pk_meta(
                        &self.pk_meta_cache,
                        cache_key,
                        fetched.clone(),
                    )
                    .await;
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
            let sql = "SELECT table_schema, table_name, 'table' as type, '' as table_name_meta FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') \
                       UNION ALL \
                       SELECT table_schema, table_name, 'view' as type, '' as table_name_meta FROM information_schema.views WHERE table_schema NOT IN ('pg_catalog', 'information_schema') \
                       UNION ALL \
                       SELECT schema_name, sequence_name, 'sequence' as type, '' as table_name_meta FROM duckdb_sequences() WHERE schema_name NOT IN ('pg_catalog', 'information_schema') \
                       UNION ALL \
                       SELECT DISTINCT schema_name, function_name, 'function' as type, '' as table_name_meta FROM duckdb_functions() WHERE NOT internal \
                       UNION ALL \
                       SELECT schema_name, index_name, 'index' as type, table_name as table_name_meta FROM duckdb_indexes() WHERE schema_name NOT IN ('pg_catalog', 'information_schema') \
                       ORDER BY type, table_name;";

            let mut stmt = conn_guard
                .prepare(sql)
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(e.to_string()))?;

            let mut children = Vec::new();
            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let schema_name: String = row.get(0).unwrap_or_else(|_| "main".to_string());
                let name: String = row.get(1).map_err(|e| AppError::Database(e.to_string()))?;
                let type_str: String = row.get(2).map_err(|e| AppError::Database(e.to_string()))?;
                let meta_table: String = row.get(3).unwrap_or_default();

                let node_type = match type_str.as_str() {
                    "view" => SchemaNodeType::View,
                    "sequence" => SchemaNodeType::Sequence,
                    "function" => SchemaNodeType::Function,
                    "index" => SchemaNodeType::Index,
                    _ => SchemaNodeType::Table,
                };

                let mut node = SchemaNode::new(name, node_type).with_schema(schema_name);
                if node_type == SchemaNodeType::Index && !meta_table.is_empty() {
                    node = node.with_meta("table_name", meta_table);
                }
                children.push(node);
            }

            let db_node =
                SchemaNode::new(&db_name, SchemaNodeType::Database).with_children(children);
            Ok(vec![db_node])
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB fetch_schema_tree task failed: {}", e)))?
    }

    async fn commit(&self) -> Result<(), AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let ac = self.autocommit.load(Ordering::SeqCst);
        let in_tx = Arc::clone(&self.in_tx);
        tokio::task::spawn_blocking(move || {
            conn_guard
                .execute_batch("COMMIT;")
                .map_err(|e| AppError::Database(format!("Commit failed: {}", e)))?;
            if !ac {
                let started = conn_guard.execute_batch("BEGIN TRANSACTION;").is_ok();
                in_tx.store(started, Ordering::SeqCst);
            } else {
                in_tx.store(false, Ordering::SeqCst);
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB commit task failed: {}", e)))?
    }

    async fn rollback(&self) -> Result<(), AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let ac = self.autocommit.load(Ordering::SeqCst);
        let in_tx = Arc::clone(&self.in_tx);
        tokio::task::spawn_blocking(move || {
            conn_guard
                .execute_batch("ROLLBACK;")
                .map_err(|e| AppError::Database(format!("Rollback failed: {}", e)))?;
            if !ac {
                let started = conn_guard.execute_batch("BEGIN TRANSACTION;").is_ok();
                in_tx.store(started, Ordering::SeqCst);
            } else {
                in_tx.store(false, Ordering::SeqCst);
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB rollback task failed: {}", e)))?
    }

    async fn cancel(&self) -> Result<(), AppError> {
        self.interrupt_handle.interrupt();
        Ok(())
    }

    async fn set_autocommit(&self, enabled: bool) -> Result<(), AppError> {
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let in_tx = Arc::clone(&self.in_tx);
        let autocommit = Arc::clone(&self.autocommit);
        tokio::task::spawn_blocking(move || {
            if !enabled {
                if !in_tx.load(Ordering::SeqCst) {
                    conn_guard
                        .execute_batch("BEGIN TRANSACTION;")
                        .map_err(|e| {
                            AppError::Database(format!("Failed to begin DuckDB transaction: {}", e))
                        })?;
                    in_tx.store(true, Ordering::SeqCst);
                }
            } else if in_tx.load(Ordering::SeqCst) {
                conn_guard.execute_batch("COMMIT;").map_err(|e| {
                    AppError::Database(format!("Failed to commit DuckDB transaction: {}", e))
                })?;
                in_tx.store(false, Ordering::SeqCst);
            }
            autocommit.store(enabled, Ordering::SeqCst);
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB set_autocommit task failed: {}", e)))?
    }

    async fn execute_bulk_sql(&self, sql: &str) -> Result<u64, AppError> {
        if self.read_only {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let conn_guard = Arc::clone(&self.conn).lock_owned().await;
        let sql_owned = sql.to_string();
        let affected = tokio::task::spawn_blocking(move || {
            let statements = split_sql_statements(&sql_owned);
            if statements.is_empty() {
                return Ok(0u64);
            }
            if statements.len() > 1 {
                conn_guard
                    .execute_batch(&sql_owned)
                    .map(|()| 0u64)
                    .map_err(|e| AppError::Database(format!("DuckDB bulk execute error: {}", e)))
            } else {
                conn_guard
                    .execute(&statements[0], [])
                    .map(|n| n as u64)
                    .map_err(|e| AppError::Database(format!("DuckDB bulk execute error: {}", e)))
            }
        })
        .await
        .map_err(|e| AppError::Other(format!("DuckDB bulk execute task failed: {}", e)))??;
        if crate::drivers::should_invalidate_pk_cache_for_sql(
            sql,
            crate::drivers::SqlDialect::Duckdb,
        ) {
            self.pk_meta_cache.lock().await.clear();
        }
        Ok(affected)
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }

    fn driver_type(&self) -> Option<crate::models::DatabaseDriver> {
        Some(crate::models::DatabaseDriver::Duckdb)
    }

    fn is_in_transaction(&self) -> Option<bool> {
        Some(self.in_tx.load(Ordering::SeqCst))
    }

    async fn get_object_ddl(
        &self,
        schema: Option<&str>,
        name: &str,
        object_type: &str,
    ) -> Result<String, AppError> {
        let safe_name = name.replace('\'', "''");
        let schema_filter = schema
            .filter(|s| !s.trim().is_empty())
            .map(|s| format!(" AND schema_name = '{}'", s.replace('\'', "''")))
            .unwrap_or_default();

        let is_view = object_type.to_lowercase().contains("view");
        if is_view {
            let view_sql = format!(
                "SELECT sql FROM duckdb_views() WHERE view_name = '{}'{};",
                safe_name, schema_filter
            );
            let res = self.execute_query(&view_sql).await?;
            if let Some(row) = res.rows.first() {
                if let Some(CellValue::Text(ddl)) = row.first() {
                    return Ok(ddl.clone());
                }
            }
        } else {
            let table_sql = format!(
                "SELECT sql FROM duckdb_tables() WHERE table_name = '{}'{};",
                safe_name, schema_filter
            );
            let res = self.execute_query(&table_sql).await?;
            if let Some(row) = res.rows.first() {
                if let Some(CellValue::Text(ddl)) = row.first() {
                    return Ok(ddl.clone());
                }
            }
            let view_sql = format!(
                "SELECT sql FROM duckdb_views() WHERE view_name = '{}'{};",
                safe_name, schema_filter
            );
            let res = self.execute_query(&view_sql).await?;
            if let Some(row) = res.rows.first() {
                if let Some(CellValue::Text(ddl)) = row.first() {
                    return Ok(ddl.clone());
                }
            }
        }
        Err(AppError::NotFound(format!(
            "DDL for object '{}' not found",
            name
        )))
    }
}

/// Formats DuckDB `Date32` (days since 1970-01-01) as ISO-8601 `YYYY-MM-DD`.
pub(crate) fn format_duckdb_date32(days: i32) -> String {
    let epoch = chrono::DateTime::UNIX_EPOCH.date_naive();
    epoch
        .checked_add_signed(chrono::TimeDelta::days(days as i64))
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| format!("Day {}", days))
}

/// Formats DuckDB `Timestamp(unit, val)` as ISO-8601 `YYYY-MM-DDTHH:MM:SS[.fractional]`.
pub(crate) fn format_duckdb_timestamp(unit: duckdb::types::TimeUnit, val: i64) -> String {
    use duckdb::types::TimeUnit;
    let (secs, nanos) = match unit {
        TimeUnit::Second => (val, 0u32),
        TimeUnit::Millisecond => (
            val.div_euclid(1_000),
            (val.rem_euclid(1_000) * 1_000_000) as u32,
        ),
        TimeUnit::Microsecond => (
            val.div_euclid(1_000_000),
            (val.rem_euclid(1_000_000) * 1_000) as u32,
        ),
        TimeUnit::Nanosecond => (
            val.div_euclid(1_000_000_000),
            val.rem_euclid(1_000_000_000) as u32,
        ),
    };
    match chrono::DateTime::from_timestamp(secs, nanos) {
        Some(dt) => {
            if nanos == 0 {
                dt.naive_utc().format("%Y-%m-%dT%H:%M:%S").to_string()
            } else {
                let frac = format!("{:09}", nanos);
                let trimmed_frac = frac.trim_end_matches('0');
                format!(
                    "{}.{}",
                    dt.naive_utc().format("%Y-%m-%dT%H:%M:%S"),
                    trimmed_frac
                )
            }
        }
        None => format!("{}: {:?}", val, unit),
    }
}

/// Formats DuckDB `Time64(unit, val)` as ISO-8601 `HH:MM:SS[.fractional]`.
pub(crate) fn format_duckdb_time64(unit: duckdb::types::TimeUnit, val: i64) -> String {
    use duckdb::types::TimeUnit;
    let (secs, nanos) = match unit {
        TimeUnit::Second => (val, 0u32),
        TimeUnit::Millisecond => (
            val.div_euclid(1_000),
            (val.rem_euclid(1_000) * 1_000_000) as u32,
        ),
        TimeUnit::Microsecond => (
            val.div_euclid(1_000_000),
            (val.rem_euclid(1_000_000) * 1_000) as u32,
        ),
        TimeUnit::Nanosecond => (
            val.div_euclid(1_000_000_000),
            val.rem_euclid(1_000_000_000) as u32,
        ),
    };
    if !(0..86_400).contains(&secs) {
        return format!("{}: {:?}", val, unit);
    }
    match chrono::NaiveTime::from_num_seconds_from_midnight_opt(secs as u32, nanos) {
        Some(t) => {
            if nanos == 0 {
                t.format("%H:%M:%S").to_string()
            } else {
                let frac = format!("{:09}", nanos);
                let trimmed_frac = frac.trim_end_matches('0');
                format!("{}.{}", t.format("%H:%M:%S"), trimmed_frac)
            }
        }
        None => format!("{}: {:?}", val, unit),
    }
}

/// Detects whether a DuckDB SQL statement returns rows after stripping leading
/// single-line (`--`) and nested block (`/* ... */`) comments.
pub(crate) fn is_duckdb_row_returning_sql(sql: &str) -> bool {
    let stmts = crate::drivers::tokenize_sql_statements_for_dialect(
        sql,
        crate::drivers::SqlDialect::Duckdb,
    );
    let Some(tokens) = stmts.first() else {
        return false;
    };
    let Some((first, _)) = tokens.first() else {
        return false;
    };
    if matches!(
        first.as_str(),
        "SELECT"
            | "WITH"
            | "SHOW"
            | "DESCRIBE"
            | "DESC"
            | "EXPLAIN"
            | "PRAGMA"
            | "VALUES"
            | "FROM"
            | "SUMMARIZE"
            | "TABLE"
            | "PIVOT"
            | "UNPIVOT"
            | "CALL"
    ) {
        return true;
    }
    tokens
        .iter()
        .any(|(w, depth)| *depth == 0 && w == "RETURNING")
}
