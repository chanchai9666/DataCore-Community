use async_trait::async_trait;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tiberius::{AuthMethod, Client, ColumnData, ColumnType, Config, Query};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};
use zeroize::Zeroizing;

use crate::drivers::capabilities::{
    map_legacy_connection_error, resolve_server_profile, ServerProfile,
};
use crate::drivers::traits::{
    build_safe_where_clause, Chunk, DatabaseConnection, RoutineParameter, SchemaNode,
    SchemaNodeType, StreamOutcome,
};
use crate::drivers::{is_write_sql_for_dialect, SqlDialect};
use crate::error::AppError;
use crate::models::connection::ConnectionConfig;
use crate::models::query::{CellValue, ColumnMeta, QueryResult};

type TiberiusClient = Client<Compat<TcpStream>>;

#[derive(Clone)]
pub struct MssqlConnection {
    client: Arc<Mutex<TiberiusClient>>,
    config: ConnectionConfig,
    active_database: Arc<Mutex<Option<String>>>,
    password: Arc<Option<Zeroizing<String>>>,
    read_only: bool,
    autocommit: Arc<AtomicBool>,
    in_explicit_tx: Arc<AtomicBool>,
    stream_dirty: Arc<AtomicBool>,
    reconnect_count: Arc<AtomicU64>,
    session_spid: Arc<AtomicU64>,
    cancelled: Arc<AtomicBool>,
    pk_meta_cache: crate::drivers::PkMetaCache,
    server_profile: ServerProfile,
}

pub(crate) fn build_mssql_kill_sql(spid: u64) -> Option<String> {
    if spid == 0 {
        None
    } else {
        Some(format!("KILL {};", spid))
    }
}

/// Returns `true` ONLY when `ssl_mode` explicitly opts out of TLS certificate validation.
/// Defaults to `false` (validate server certificates) for `None`, `"require"`,
/// and any unrecognized mode.
pub(crate) fn should_trust_mssql_cert(ssl_mode: Option<&str>) -> bool {
    matches!(
        ssl_mode.map(|s| s.to_lowercase()).as_deref(),
        Some("disable") | Some("disabled") | Some("allow") | Some("prefer")
    )
}

pub(crate) fn configure_mssql_tls(t_config: &mut Config, config: &ConnectionConfig) {
    if should_trust_mssql_cert(config.ssl_mode.as_deref()) {
        t_config.trust_cert();
    }
}

pub(crate) fn build_mssql_config(
    config: &ConnectionConfig,
    target_host: &str,
    target_port: u16,
    password: Option<&str>,
    database_override: Option<&str>,
) -> Config {
    let user = config.user.as_deref().unwrap_or("sa");
    let pwd = password.unwrap_or("");

    let mut t_config = Config::new();
    t_config.host(target_host);
    t_config.port(target_port);
    let effective_db = database_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let trimmed = config.database.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        });
    if let Some(db) = effective_db {
        t_config.database(db);
    }
    t_config.authentication(AuthMethod::sql_server(user, pwd));
    configure_mssql_tls(&mut t_config, config);
    t_config
}

pub(crate) fn parse_mssql_schema_qualifier(schema: Option<&str>) -> (Option<&str>, &str) {
    let Some(raw) = schema.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, "dbo");
    };
    if let Some((db, sch)) = raw.split_once('.') {
        let db = db.trim();
        let sch = sch.trim();
        if !db.is_empty() && !sch.is_empty() {
            return (Some(db), sch);
        }
    }
    (None, raw)
}

impl MssqlConnection {
    async fn establish_client(
        config: &ConnectionConfig,
        password: Option<&str>,
        database_override: Option<&str>,
    ) -> Result<TiberiusClient, AppError> {
        let timeout_secs = config.timeout_seconds.unwrap_or(15).max(1) as u64;
        let target_host = config.host.as_deref().unwrap_or("127.0.0.1").to_string();
        let target_port = config.port.unwrap_or(1433);

        let t_config = build_mssql_config(
            config,
            &target_host,
            target_port,
            password,
            database_override,
        );

        let connect_timeout = Duration::from_secs(timeout_secs);
        let target_host_err = target_host.clone();
        let client = tokio::time::timeout(connect_timeout, async move {
            let tcp = TcpStream::connect(t_config.get_addr()).await.map_err(|e| {
                AppError::Database(format!(
                    "MSSQL connection to {}:{} failed: {}",
                    target_host_err, target_port, e
                ))
            })?;
            tcp.set_nodelay(true)
                .map_err(|e| AppError::Database(format!("Failed to set TCP nodelay: {}", e)))?;

            let driver = config.driver;
            Client::connect(t_config, tcp.compat_write())
                .await
                .map_err(|e| {
                    let msg = e.to_string();
                    let mapped = map_legacy_connection_error(driver, &msg)
                        .unwrap_or_else(|| format!("MSSQL handshake failed: {}", msg));
                    AppError::Database(mapped)
                })
        })
        .await
        .map_err(|_| {
            AppError::Database(format!(
                "MSSQL connection to {}:{} timed out after {} seconds",
                target_host, target_port, timeout_secs
            ))
        })??;

        Ok(client)
    }

    pub async fn connect(
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<Self, AppError> {
        let initial_db = {
            let trimmed = config.database.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        };
        let mut client = Self::establish_client(config, password, initial_db.as_deref()).await?;

        let spid = Self::fetch_spid(&mut client).await;
        let probed_raw = Self::fetch_product_version(&mut client).await;
        let server_profile = resolve_server_profile(
            config.driver,
            config.compatibility_preset.as_deref(),
            probed_raw.as_deref(),
            None,
        );

        Ok(Self {
            client: Arc::new(Mutex::new(client)),
            config: config.clone(),
            active_database: Arc::new(Mutex::new(initial_db)),
            password: Arc::new(password.map(|s| Zeroizing::new(s.to_string()))),
            read_only: config.read_only.unwrap_or(false),
            autocommit: Arc::new(AtomicBool::new(true)),
            in_explicit_tx: Arc::new(AtomicBool::new(false)),
            stream_dirty: Arc::new(AtomicBool::new(false)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            session_spid: Arc::new(AtomicU64::new(spid)),
            cancelled: Arc::new(AtomicBool::new(false)),
            pk_meta_cache: Arc::new(Mutex::new(std::collections::HashMap::new())),
            server_profile,
        })
    }

    async fn fetch_product_version(client: &mut TiberiusClient) -> Option<String> {
        let stream = Query::new("SELECT CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(128));")
            .query(client)
            .await
            .ok()?;
        let row = stream.into_row().await.ok()??;
        row.try_get::<&str, _>(0)
            .ok()
            .flatten()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    }

    async fn fetch_spid(client: &mut TiberiusClient) -> u64 {
        let Ok(stream) = Query::new("SELECT CAST(@@SPID AS BIGINT);")
            .query(client)
            .await
        else {
            return 0;
        };
        let Ok(Some(row)) = stream.into_row().await else {
            return 0;
        };
        row.try_get::<i64, _>(0)
            .ok()
            .flatten()
            .filter(|&v| v > 0)
            .map(|v| v as u64)
            .unwrap_or(0)
    }

    fn is_tx_active(&self) -> bool {
        self.in_explicit_tx.load(Ordering::SeqCst) || !self.autocommit.load(Ordering::SeqCst)
    }

    async fn ensure_clean_client(&self, client: &mut TiberiusClient) -> Result<(), AppError> {
        if !self.stream_dirty.load(Ordering::SeqCst) {
            return Ok(());
        }
        check_mssql_reconnect_allowed(self.config.auto_reconnect)?;
        let was_in_tx = self.is_tx_active();
        let pwd = self.password.as_ref().as_deref().map(String::as_str);
        let db_override = self.active_database.lock().await.clone();
        let mut new_client =
            Self::establish_client(&self.config, pwd, db_override.as_deref()).await?;
        let new_spid = Self::fetch_spid(&mut new_client).await;
        self.session_spid.store(new_spid, Ordering::SeqCst);
        *client = new_client;
        finalize_mssql_reconnect(
            was_in_tx,
            &self.in_explicit_tx,
            &self.autocommit,
            &self.stream_dirty,
            &self.reconnect_count,
        )
    }

    fn row_to_cells(row: &tiberius::Row) -> Vec<CellValue> {
        let mut cells = Vec::with_capacity(row.len());
        for (i, (col, data)) in row.cells().enumerate() {
            let col_type = col.column_type();
            if is_mssql_column_data_null(data) {
                cells.push(CellValue::Null);
                continue;
            }
            if let Some(cell) = decode_mssql_column_data(data, col_type) {
                cells.push(cell);
                continue;
            }
            // Temporal types decoded via tiberius chrono FromSql implementations
            if let Ok(Some(dt)) = row.try_get::<chrono::DateTime<chrono::FixedOffset>, _>(i) {
                cells.push(CellValue::Text(dt.to_rfc3339()));
            } else if let Ok(Some(dt)) = row.try_get::<chrono::NaiveDateTime, _>(i) {
                cells.push(CellValue::Text(
                    dt.format("%Y-%m-%dT%H:%M:%S%.f").to_string(),
                ));
            } else if let Ok(Some(d)) = row.try_get::<chrono::NaiveDate, _>(i) {
                cells.push(CellValue::Text(d.format("%Y-%m-%d").to_string()));
            } else if let Ok(Some(t)) = row.try_get::<chrono::NaiveTime, _>(i) {
                cells.push(CellValue::Text(t.format("%H:%M:%S%.f").to_string()));
            } else if let Ok(Some(s)) = row.try_get::<&str, _>(i) {
                cells.push(CellValue::Text(s.to_string()));
            } else {
                cells.push(CellValue::Text(format!("<{:?}>", col_type)));
            }
        }
        cells
    }
}

pub(crate) fn is_mssql_column_data_null(data: &ColumnData<'_>) -> bool {
    matches!(
        data,
        ColumnData::U8(None)
            | ColumnData::I16(None)
            | ColumnData::I32(None)
            | ColumnData::I64(None)
            | ColumnData::F32(None)
            | ColumnData::F64(None)
            | ColumnData::Bit(None)
            | ColumnData::String(None)
            | ColumnData::Guid(None)
            | ColumnData::Binary(None)
            | ColumnData::Numeric(None)
            | ColumnData::Xml(None)
            | ColumnData::DateTime(None)
            | ColumnData::SmallDateTime(None)
            | ColumnData::Time(None)
            | ColumnData::Date(None)
            | ColumnData::DateTime2(None)
            | ColumnData::DateTimeOffset(None)
    )
}

pub(crate) fn decode_mssql_column_data(
    data: &ColumnData<'_>,
    _col_type: ColumnType,
) -> Option<CellValue> {
    if is_mssql_column_data_null(data) {
        return Some(CellValue::Null);
    }
    match data {
        ColumnData::U8(Some(n)) => Some(CellValue::Integer(*n as i64)),
        ColumnData::I16(Some(n)) => Some(CellValue::Integer(*n as i64)),
        ColumnData::I32(Some(n)) => Some(CellValue::Integer(*n as i64)),
        ColumnData::I64(Some(n)) => Some(CellValue::Integer(*n)),
        ColumnData::F32(Some(f)) => Some(CellValue::Float(*f as f64)),
        ColumnData::F64(Some(f)) => Some(CellValue::Float(*f)),
        ColumnData::Bit(Some(b)) => Some(CellValue::Boolean(*b)),
        ColumnData::String(Some(s)) => Some(CellValue::Text(s.to_string())),
        ColumnData::Guid(Some(u)) => Some(CellValue::Text(u.to_string())),
        ColumnData::Numeric(Some(n)) => Some(CellValue::Text(n.to_string())),
        ColumnData::Xml(Some(x)) => Some(CellValue::Text(x.to_string())),
        ColumnData::Binary(Some(bytes)) => {
            use base64::Engine;
            Some(CellValue::Bytes(
                base64::engine::general_purpose::STANDARD.encode(bytes.as_ref()),
            ))
        }
        _ => None,
    }
}

impl MssqlConnection {
    /// Executes an internal driver metadata batch/query directly via `Query::query`
    /// without routing through user-level `is_read_only_blocked_sql_for_dialect` or `client.execute()`.
    /// Required for T-SQL metadata scripts that populate a table variable (`DECLARE @dc_tree TABLE ... INSERT INTO @dc_tree ... SELECT ...`).
    async fn execute_internal_query_rows(
        &self,
        sql: &str,
    ) -> Result<Vec<Vec<CellValue>>, AppError> {
        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;

        self.stream_dirty.store(true, Ordering::SeqCst);
        let stream = match Query::new(sql).query(&mut *client).await {
            Ok(s) => s,
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL metadata query error: {}",
                    e
                )));
            }
        };

        let result_sets = match stream.into_results().await {
            Ok(rs) => {
                self.stream_dirty.store(false, Ordering::SeqCst);
                rs
            }
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL metadata result fetch error: {}",
                    e
                )));
            }
        };

        let mut rows = Vec::new();
        for rs in result_sets {
            for row in &rs {
                rows.push(Self::row_to_cells(row));
            }
        }
        Ok(rows)
    }
}

#[async_trait]
impl DatabaseConnection for MssqlConnection {
    async fn test_connection(&self) -> Result<u64, AppError> {
        let start = std::time::Instant::now();
        let _ = self.execute_query("SELECT 1;").await?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        let start = std::time::Instant::now();
        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;

        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Ok(QueryResult::new(Vec::new(), Vec::new(), 0, Some(0)));
        }

        if self.read_only
            && crate::drivers::is_read_only_blocked_sql_for_dialect(trimmed, SqlDialect::Mssql)
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }

        if is_write_sql_for_dialect(trimmed, SqlDialect::Mssql)
            && !trimmed.to_ascii_uppercase().contains("OUTPUT INSERTED.")
        {
            self.stream_dirty.store(true, Ordering::SeqCst);
            let exec_res = match client.execute(trimmed, &[]).await {
                Ok(res) => {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                    res
                }
                Err(e) => {
                    // Normal SQL errors complete the TDS exchange cleanly; only keep
                    // stream_dirty = true on transport/IO/TLS failures (or dropped futures).
                    if !should_keep_mssql_stream_dirty_on_error(&e) {
                        self.stream_dirty.store(false, Ordering::SeqCst);
                    }
                    return Err(AppError::Database(format!("MSSQL execute error: {}", e)));
                }
            };
            if let Some(next_tx) =
                crate::drivers::sql_transaction_transition(trimmed, SqlDialect::Mssql)
            {
                self.in_explicit_tx.store(next_tx, Ordering::SeqCst);
            }
            if let Some(new_db) = crate::drivers::extract_use_database(trimmed, SqlDialect::Mssql) {
                *self.active_database.lock().await = Some(new_db);
            }
            let elapsed = start.elapsed().as_millis() as u64;
            return Ok(QueryResult::new(
                Vec::new(),
                Vec::new(),
                elapsed,
                Some(exec_res.total()),
            ));
        }

        self.stream_dirty.store(true, Ordering::SeqCst);
        let query = Query::new(trimmed);
        let stream = match query.query(&mut *client).await {
            Ok(s) => s,
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!("MSSQL query error: {}", e)));
            }
        };

        let result_sets = match stream.into_results().await {
            Ok(rs) => {
                self.stream_dirty.store(false, Ordering::SeqCst);
                rs
            }
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL result fetch error: {}",
                    e
                )));
            }
        };

        let analyzed = crate::drivers::AnalyzedSql::analyze(trimmed, SqlDialect::Mssql);
        if let Some(next_tx) = analyzed.tx_transition {
            self.in_explicit_tx.store(next_tx, Ordering::SeqCst);
        }
        if let Some(new_db) = analyzed.use_database {
            *self.active_database.lock().await = Some(new_db);
            self.pk_meta_cache.lock().await.clear();
        } else if analyzed.is_ddl_or_session_change {
            self.pk_meta_cache.lock().await.clear();
        }

        let elapsed = start.elapsed().as_millis() as u64;
        let mut parsed_sets: Vec<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> = Vec::new();
        for rs in result_sets {
            let mut columns = Vec::new();
            let mut rows = Vec::new();
            if let Some(first_row) = rs.first() {
                for col in first_row.columns() {
                    let name = col.name().to_string();
                    let type_name = format!("{:?}", col.column_type());
                    columns.push(ColumnMeta::new(name, type_name, true));
                }
            }
            for row in &rs {
                rows.push(Self::row_to_cells(row));
            }
            if !columns.is_empty() || !rows.is_empty() {
                parsed_sets.push((columns, rows));
            }
        }

        if parsed_sets.is_empty() {
            return Ok(QueryResult::new(Vec::new(), Vec::new(), elapsed, Some(0)));
        }

        let (first_cols, first_rows) = parsed_sets.remove(0);
        let rows_affected = first_rows.len() as u64;
        let extra: Vec<QueryResult> = parsed_sets
            .into_iter()
            .map(|(cols, rows)| {
                let count = rows.len() as u64;
                QueryResult::new(cols, rows, elapsed, Some(count))
            })
            .collect();

        Ok(
            QueryResult::new(first_cols, first_rows, elapsed, Some(rows_affected))
                .with_extra_results(extra),
        )
    }

    async fn stream_query(
        &self,
        sql: &str,
        chunk_rows: usize,
        tx: tokio::sync::mpsc::Sender<Chunk>,
    ) -> Result<StreamOutcome, AppError> {
        use futures::TryStreamExt;

        let chunk_rows = chunk_rows.max(1);
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            });
        }

        if self.read_only
            && crate::drivers::is_read_only_blocked_sql_for_dialect(trimmed, SqlDialect::Mssql)
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }

        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;
        self.cancelled.store(false, Ordering::SeqCst);
        self.stream_dirty.store(true, Ordering::SeqCst);

        let query = Query::new(trimmed);
        let mut stream = match query.query(&mut *client).await {
            Ok(s) => s,
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!("MSSQL query error: {}", e)));
            }
        };

        let mut columns: Option<Arc<Vec<ColumnMeta>>> = None;
        let mut batch: Vec<Vec<CellValue>> = Vec::with_capacity(chunk_rows);
        let mut rows_sent: u64 = 0;

        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(AppError::Cancelled(
                    "MSSQL query cancelled by user".to_string(),
                ));
            }
            let item = match stream.try_next().await {
                Ok(Some(item)) => item,
                Ok(None) => break,
                Err(e) => {
                    drop(stream);
                    if !should_keep_mssql_stream_dirty_on_error(&e) {
                        self.stream_dirty.store(false, Ordering::SeqCst);
                    }
                    return Err(AppError::Database(format!("MSSQL stream error: {}", e)));
                }
            };
            match item {
                tiberius::QueryItem::Metadata(meta) => {
                    if columns.is_none() && !meta.columns().is_empty() {
                        let cols: Vec<ColumnMeta> = meta
                            .columns()
                            .iter()
                            .map(|col| {
                                ColumnMeta::new(
                                    col.name().to_string(),
                                    format!("{:?}", col.column_type()),
                                    true,
                                )
                            })
                            .collect();
                        columns = Some(Arc::new(cols));
                    }
                }
                tiberius::QueryItem::Row(row) => {
                    if columns.is_none() {
                        let cols: Vec<ColumnMeta> = row
                            .columns()
                            .iter()
                            .map(|col| {
                                ColumnMeta::new(
                                    col.name().to_string(),
                                    format!("{:?}", col.column_type()),
                                    true,
                                )
                            })
                            .collect();
                        columns = Some(Arc::new(cols));
                    }
                    batch.push(Self::row_to_cells(&row));

                    if batch.len() >= chunk_rows {
                        let count = batch.len() as u64;
                        let chunk = Chunk {
                            columns: columns.as_ref().cloned().unwrap_or_default(),
                            rows: std::mem::replace(&mut batch, Vec::with_capacity(chunk_rows)),
                        };
                        if tx.send(chunk).await.is_err() {
                            // Drain remaining TDS tokens with a bounded timeout to avoid TDS desync.
                            // If draining does not complete cleanly, leave `stream_dirty = true`
                            // and proactively reset the client so subsequent queries never read stale TDS packets.
                            let drain_res =
                                tokio::time::timeout(Duration::from_millis(250), async {
                                    while stream.try_next().await?.is_some() {}
                                    Ok::<(), tiberius::error::Error>(())
                                })
                                .await;
                            drop(stream);
                            if matches!(drain_res, Ok(Ok(()))) {
                                self.stream_dirty.store(false, Ordering::SeqCst);
                            } else if !self.is_tx_active()
                                && self.config.auto_reconnect != Some(false)
                            {
                                // Only proactively reset when no transaction is active and auto-reconnect
                                // is permitted; otherwise keep `stream_dirty = true` so the next call
                                // explicitly surfaces the transaction-reset or auto-reconnect-disabled error.
                                let _ = self.ensure_clean_client(&mut client).await;
                            }
                            return Ok(StreamOutcome {
                                rows_sent,
                                stopped_early: true,
                            });
                        }
                        rows_sent += count;
                    }
                }
            }
        }

        drop(stream);
        self.stream_dirty.store(false, Ordering::SeqCst);

        if !batch.is_empty() {
            let count = batch.len() as u64;
            let chunk = Chunk {
                columns: columns.as_ref().cloned().unwrap_or_default(),
                rows: batch,
            };
            if tx.send(chunk).await.is_err() {
                return Ok(StreamOutcome {
                    rows_sent,
                    stopped_early: true,
                });
            }
            rows_sent += count;
        } else if rows_sent == 0 {
            if let Some(cols) = columns {
                if !cols.is_empty() {
                    let chunk = Chunk {
                        columns: cols,
                        rows: Vec::new(),
                    };
                    if tx.send(chunk).await.is_err() {
                        return Ok(StreamOutcome {
                            rows_sent: 0,
                            stopped_early: true,
                        });
                    }
                }
            }
        }

        Ok(StreamOutcome {
            rows_sent,
            stopped_early: false,
        })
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
        let rules = crate::drivers::traits::single_sort_rules(sort_col, sort_dir);
        self.fetch_table_data_with_sort_rules(schema, table, limit, offset, filter, &rules, false)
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
        let (db_opt, schema_name) = parse_mssql_schema_qualifier(schema);
        let from_clause = build_mssql_object_ref(schema, table);

        let where_clause = build_safe_where_clause(filter, "mssql")?;
        let order_clause = crate::drivers::traits::build_order_by_clause(sort_rules, "mssql");

        let (total_count, is_approx) = if skip_count {
            (None, false)
        } else {
            let mut is_approx = false;
            let approx_count = if where_clause.is_empty() {
                let sys_prefix = match db_opt {
                    Some(db) => format!("[{}].", db.replace(']', "]]")),
                    None => String::new(),
                };
                let approx_sql = format!(
                    "SELECT CAST(SUM(p.rows) AS BIGINT) FROM {sys_prefix}sys.partitions p JOIN {sys_prefix}sys.tables t ON p.object_id = t.object_id JOIN {sys_prefix}sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = '{}' AND t.name = '{}' AND p.index_id IN (0, 1);",
                    schema_name.replace('\'', "''"),
                    table.replace('\'', "''")
                );
                match self.execute_query(&approx_sql).await {
                    Ok(r) => r
                        .rows
                        .first()
                        .and_then(|row| row.first())
                        .and_then(|v| match v {
                            CellValue::Integer(n) if *n >= 0 => Some(*n as u64),
                            _ => None,
                        }),
                    Err(_) => None,
                }
            } else {
                None
            };

            let total_count = match approx_count {
                Some(n) if n >= super::APPROX_COUNT_THRESHOLD => {
                    is_approx = true;
                    Some(n)
                }
                _ => {
                    let count_sql =
                        format!("SELECT COUNT(*) FROM {}{};", from_clause, where_clause);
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
                }
            };
            (total_count, is_approx)
        };

        let sql = build_mssql_paginated_select_sql(
            &from_clause,
            &where_clause,
            &order_clause,
            offset,
            limit,
            self.server_profile.capabilities.has_offset_fetch,
        );
        let mut res = self.execute_query(&sql).await?;
        strip_internal_row_number_column(&mut res);
        super::reconcile_page_row_count(&mut res, total_count, is_approx, limit, offset);

        let sys_prefix = match db_opt {
            Some(db) => format!("[{}].", db.replace(']', "]]")),
            None => String::new(),
        };
        let sch_esc = schema_name.replace('\'', "''");
        let tbl_esc = table.replace('\'', "''");

        if res.columns.is_empty() {
            let col_sql = format!(
                "SELECT c.name, ty.name, CAST(c.is_nullable AS INT) \
                 FROM {sys_prefix}sys.columns c \
                 JOIN {sys_prefix}sys.types ty ON c.user_type_id = ty.user_type_id \
                 JOIN {sys_prefix}sys.tables t ON c.object_id = t.object_id \
                 JOIN {sys_prefix}sys.schemas s ON t.schema_id = s.schema_id \
                 WHERE s.name = '{sch_esc}' AND t.name = '{tbl_esc}' \
                 ORDER BY c.column_id;"
            );
            if let Ok(col_res) = self.execute_query(&col_sql).await {
                res.columns = col_res
                    .rows
                    .into_iter()
                    .filter_map(|r| {
                        let name = r.first()?.as_text()?.to_string();
                        let dtype = r.get(1)?.as_text()?.to_string();
                        let nullable = matches!(r.get(2), Some(CellValue::Integer(1)));
                        Some(ColumnMeta::new(name, dtype, nullable))
                    })
                    .collect();
            }
        }

        if !res.columns.is_empty() {
            let cache_key = format!("{}.{}.{}", db_opt.unwrap_or(""), schema_name, table);
            let cached_flags = crate::drivers::get_cached_pk_meta(
                &self.pk_meta_cache,
                &cache_key,
                crate::drivers::PK_META_CACHE_TTL,
            )
            .await;
            let flags = if let Some(f) = cached_flags {
                f
            } else {
                let meta_sql = format!(
                    "SELECT c.name, \
                            CAST(CASE WHEN EXISTS ( \
                                SELECT 1 FROM {sys_prefix}sys.indexes i \
                                JOIN {sys_prefix}sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id \
                                WHERE i.object_id = t.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id \
                            ) THEN 1 ELSE 0 END AS INT) AS is_pk, \
                            CAST(c.is_identity AS INT) AS is_auto \
                     FROM {sys_prefix}sys.columns c \
                     JOIN {sys_prefix}sys.tables t ON c.object_id = t.object_id \
                     JOIN {sys_prefix}sys.schemas s ON t.schema_id = s.schema_id \
                     WHERE s.name = '{sch_esc}' AND t.name = '{tbl_esc}';"
                );
                let mut map = std::collections::HashMap::new();
                if let Ok(meta_res) = self.execute_query(&meta_sql).await {
                    for r in meta_res.rows {
                        if let Some(col_name) = r.first().and_then(|v| v.as_text()) {
                            let is_pk = matches!(r.get(1), Some(CellValue::Integer(1)));
                            let is_auto = matches!(r.get(2), Some(CellValue::Integer(1)));
                            map.insert(col_name.to_string(), (is_pk, is_auto));
                        }
                    }
                    if !map.is_empty() {
                        crate::drivers::put_cached_pk_meta(
                            &self.pk_meta_cache,
                            cache_key,
                            map.clone(),
                        )
                        .await;
                    }
                }
                map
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

    async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, AppError> {
        let configured_db = self.config.database.trim();
        if configured_db.is_empty() {
            // Server-level connection (no database specified): list accessible online databases and their schemas/objects.
            let dbs_sql = "SELECT name FROM sys.databases \
                           WHERE state = 0 AND HAS_DBACCESS(name) = 1 \
                           AND name NOT IN ('tempdb', 'model', 'msdb') \
                           ORDER BY CASE WHEN name = 'master' THEN 1 ELSE 0 END, name;";
            if let Ok(dbs_res) = self.execute_query(dbs_sql).await {
                let db_names: Vec<String> = dbs_res
                    .rows
                    .into_iter()
                    .filter_map(|row| match row.first() {
                        Some(CellValue::Text(t)) if !t.trim().is_empty() => Some(t.clone()),
                        _ => None,
                    })
                    .collect();

                if !db_names.is_empty() {
                    // Batch multi-database metadata inspection into chunked single-round-trip
                    // T-SQL scripts (with per-DB TRY/CATCH so inaccessible DBs are skipped
                    // without failing the entire tree), eliminating sequential N+1 RTTs.
                    let mut per_db_schemas: std::collections::HashMap<
                        String,
                        std::collections::BTreeMap<String, Vec<SchemaNode>>,
                    > = std::collections::HashMap::new();
                    let include_sequences = self.server_profile.capabilities.has_mssql_sequences;
                    for chunk in db_names.chunks(16) {
                        let batch_sql = build_mssql_multi_db_schema_tree_sql_with_caps(
                            chunk,
                            include_sequences,
                        );
                        let rows = self.execute_internal_query_rows(&batch_sql).await?;
                        collect_mssql_multi_db_schema_rows(rows, &mut per_db_schemas);
                    }

                    return Ok(assemble_mssql_multi_db_schema_tree(
                        db_names,
                        per_db_schemas,
                    ));
                }
            }
        }

        let sql = build_mssql_schema_tree_sql_with_caps(
            None,
            self.server_profile.capabilities.has_mssql_sequences,
        );
        let res = self.execute_query(&sql).await?;
        let mut schema_map: std::collections::BTreeMap<String, Vec<SchemaNode>> =
            std::collections::BTreeMap::new();

        for row in res.rows {
            if row.len() >= 3 {
                let schema_name = match &row[0] {
                    CellValue::Text(t) => t.clone(),
                    _ => "dbo".to_string(),
                };
                let obj_name = match &row[1] {
                    CellValue::Text(t) => t.clone(),
                    _ => continue,
                };
                let type_str = match &row[2] {
                    CellValue::Text(t) => t.as_str(),
                    _ => "table",
                };
                let parent_table = row.get(3).and_then(|c| c.as_text()).unwrap_or("");

                let node_type = map_mssql_object_type(type_str);
                let mut node = SchemaNode::new(obj_name, node_type).with_schema(&schema_name);
                if node_type == SchemaNodeType::Trigger && !parent_table.is_empty() {
                    node = node.with_meta("table_name", parent_table);
                }
                schema_map.entry(schema_name).or_default().push(node);
            }
        }

        let mut children = Vec::new();
        for (schema_name, objects) in schema_map {
            let schema_node =
                SchemaNode::new(schema_name, SchemaNodeType::Schema).with_children(objects);
            children.push(schema_node);
        }

        let db_label = if configured_db.is_empty() {
            match self.execute_query("SELECT DB_NAME();").await {
                Ok(r) => r
                    .rows
                    .first()
                    .and_then(|row| row.first())
                    .and_then(|c| c.as_text())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("master")
                    .to_string(),
                Err(_) => "master".to_string(),
            }
        } else {
            configured_db.to_string()
        };

        let db_node = SchemaNode::new(&db_label, SchemaNodeType::Database).with_children(children);
        Ok(vec![db_node])
    }

    async fn cancel(&self) -> Result<(), AppError> {
        self.cancelled.store(true, Ordering::SeqCst);
        let spid = self.session_spid.load(Ordering::SeqCst);
        if let Some(kill_sql) = build_mssql_kill_sql(spid) {
            self.stream_dirty.store(true, Ordering::SeqCst);
            let pwd = self.password.as_ref().as_deref().map(String::as_str);
            let db_override = self.active_database.lock().await.clone();
            let cancel_cfg = self.config.clone();
            let _ = tokio::time::timeout(Duration::from_secs(5), async {
                if let Ok(mut killer) =
                    Self::establish_client(&cancel_cfg, pwd, db_override.as_deref()).await
                {
                    let _ = Query::new(&kill_sql).execute(&mut killer).await;
                }
            })
            .await;
        }
        Ok(())
    }

    async fn commit(&self) -> Result<(), AppError> {
        let _ = self
            .execute_query("IF @@TRANCOUNT > 0 COMMIT TRANSACTION;")
            .await?;
        self.in_explicit_tx.store(false, Ordering::SeqCst);
        Ok(())
    }

    async fn rollback(&self) -> Result<(), AppError> {
        let _ = self
            .execute_query("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;")
            .await?;
        self.in_explicit_tx.store(false, Ordering::SeqCst);
        Ok(())
    }

    async fn set_autocommit(&self, enabled: bool) -> Result<(), AppError> {
        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;
        let stmt = if enabled {
            "IF @@TRANCOUNT > 0 COMMIT TRANSACTION; SET IMPLICIT_TRANSACTIONS OFF;"
        } else {
            "SET IMPLICIT_TRANSACTIONS ON;"
        };
        self.stream_dirty.store(true, Ordering::SeqCst);
        match client.execute(stmt, &[]).await {
            Ok(_) => self.stream_dirty.store(false, Ordering::SeqCst),
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL set_autocommit error: {}",
                    e
                )));
            }
        }
        self.autocommit.store(enabled, Ordering::SeqCst);
        if enabled {
            self.in_explicit_tx.store(false, Ordering::SeqCst);
        }
        Ok(())
    }

    async fn execute_bulk_sql(&self, sql: &str) -> Result<u64, AppError> {
        if self.read_only {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Ok(0);
        }
        self.stream_dirty.store(true, Ordering::SeqCst);
        let exec_res = match client.execute(trimmed, &[]).await {
            Ok(res) => {
                self.stream_dirty.store(false, Ordering::SeqCst);
                res
            }
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL bulk execute error: {}",
                    e
                )));
            }
        };
        Ok(exec_res.total())
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }

    fn default_database(&self) -> Option<&str> {
        Some(self.config.database.as_str()).filter(|s| !s.trim().is_empty())
    }

    fn driver_type(&self) -> Option<crate::models::DatabaseDriver> {
        Some(crate::models::DatabaseDriver::Mssql)
    }

    fn server_profile(&self) -> Option<ServerProfile> {
        Some(self.server_profile.clone())
    }

    fn is_in_transaction(&self) -> Option<bool> {
        Some(!self.autocommit.load(Ordering::SeqCst) || self.in_explicit_tx.load(Ordering::SeqCst))
    }

    fn reconnect_count(&self) -> u64 {
        self.reconnect_count.load(Ordering::SeqCst)
    }

    async fn get_object_ddl(
        &self,
        schema: Option<&str>,
        name: &str,
        _object_type: &str,
    ) -> Result<String, AppError> {
        let (db_opt, s_name) = parse_mssql_schema_qualifier(schema);
        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;
        self.cancelled.store(false, Ordering::SeqCst);
        self.stream_dirty.store(true, Ordering::SeqCst);

        let object_ref = build_mssql_object_ref(schema, name);
        let cross_db_sql;
        let query = if let Some(db) = db_opt {
            let escaped_db = db.replace(']', "]]");
            cross_db_sql = format!(
                "SELECT m.definition AS ddl FROM [{escaped_db}].sys.sql_modules m \
                 JOIN [{escaped_db}].sys.objects o ON m.object_id = o.object_id \
                 JOIN [{escaped_db}].sys.schemas s ON o.schema_id = s.schema_id \
                 WHERE s.name = @P1 AND o.name = @P2;"
            );
            let mut q = Query::new(cross_db_sql.as_str());
            q.bind(s_name);
            q.bind(name);
            q
        } else {
            let mut q = Query::new("SELECT OBJECT_DEFINITION(OBJECT_ID(@P1)) AS ddl;");
            q.bind(object_ref.as_str());
            q
        };
        let stream = match query.query(&mut *client).await {
            Ok(s) => s,
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!("MSSQL DDL query error: {}", e)));
            }
        };
        let result_set = match stream.into_first_result().await {
            Ok(rs) => {
                self.stream_dirty.store(false, Ordering::SeqCst);
                rs
            }
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!("MSSQL DDL fetch error: {}", e)));
            }
        };
        if let Some(row) = result_set.first() {
            if let Ok(Some(ddl)) = row.try_get::<&str, _>(0) {
                return Ok(ddl.to_string());
            }
        }
        Err(AppError::NotFound(format!(
            "DDL for object '{}.{}' not found",
            s_name, name
        )))
    }

    async fn get_routine_parameters(
        &self,
        schema: Option<&str>,
        name: &str,
        routine_type: &str,
        _identity_args: Option<&str>,
    ) -> Result<Vec<RoutineParameter>, AppError> {
        let (db_opt, s_name) = parse_mssql_schema_qualifier(schema);
        let mut client = self.client.lock().await;
        self.ensure_clean_client(&mut client).await?;
        self.cancelled.store(false, Ordering::SeqCst);
        self.stream_dirty.store(true, Ordering::SeqCst);

        let sql = build_mssql_routine_parameters_sql(db_opt, routine_type);
        let mut q = Query::new(sql.as_str());
        q.bind(s_name);
        q.bind(name);

        let stream = match q.query(&mut *client).await {
            Ok(s) => s,
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL routine parameter query error: {}",
                    e
                )));
            }
        };
        let result_set = match stream.into_first_result().await {
            Ok(rs) => {
                self.stream_dirty.store(false, Ordering::SeqCst);
                rs
            }
            Err(e) => {
                if !should_keep_mssql_stream_dirty_on_error(&e) {
                    self.stream_dirty.store(false, Ordering::SeqCst);
                }
                return Err(AppError::Database(format!(
                    "MSSQL routine parameter fetch error: {}",
                    e
                )));
            }
        };

        let mut params = Vec::with_capacity(result_set.len());
        for (i, row) in result_set.iter().enumerate() {
            let param_name = row
                .try_get::<&str, _>(0)
                .ok()
                .flatten()
                .unwrap_or("")
                .to_string();
            let base_type = row
                .try_get::<&str, _>(1)
                .ok()
                .flatten()
                .unwrap_or("nvarchar");
            let max_len = row.try_get::<i16, _>(2).ok().flatten().unwrap_or(0);
            let precision = row.try_get::<u8, _>(3).ok().flatten().unwrap_or(0);
            let scale = row.try_get::<u8, _>(4).ok().flatten().unwrap_or(0);
            let is_output = row.try_get::<bool, _>(5).ok().flatten().unwrap_or(false);
            let ordinal_position = row
                .try_get::<i32, _>(6)
                .ok()
                .flatten()
                .unwrap_or((i + 1) as i32);

            let data_type = format_mssql_param_type(base_type, max_len, precision, scale);
            let mode = if is_output {
                "INOUT".to_string()
            } else {
                "IN".to_string()
            };
            params.push(RoutineParameter {
                name: param_name,
                data_type,
                mode,
                default_value: None,
                ordinal_position,
            });
        }
        Ok(params)
    }
}

pub(crate) fn build_mssql_routine_parameters_sql(
    db_opt: Option<&str>,
    routine_type: &str,
) -> String {
    let prefix = match db_opt {
        Some(db) => format!("[{}].", db.replace(']', "]]")),
        None => String::new(),
    };
    let type_filter = if routine_type.eq_ignore_ascii_case("function") {
        "o.type IN ('FN', 'IF', 'TF', 'FS', 'FT')"
    } else {
        "o.type IN ('P', 'PC')"
    };
    format!(
        "SELECT p.name, t.name AS type_name, p.max_length, p.precision, p.scale, p.is_output, p.parameter_id \
         FROM {prefix}sys.parameters p \
         JOIN {prefix}sys.objects o ON p.object_id = o.object_id \
         JOIN {prefix}sys.schemas s ON o.schema_id = s.schema_id \
         JOIN {prefix}sys.types t ON p.user_type_id = t.user_type_id \
         WHERE s.name = @P1 AND o.name = @P2 AND {type_filter} AND p.parameter_id > 0 \
         ORDER BY p.parameter_id;"
    )
}

pub(crate) fn format_mssql_param_type(
    base_type: &str,
    max_length: i16,
    precision: u8,
    scale: u8,
) -> String {
    let lower = base_type.to_ascii_lowercase();
    match lower.as_str() {
        "nvarchar" | "nchar" => {
            if max_length < 0 {
                format!("{}(MAX)", base_type)
            } else {
                format!("{}({})", base_type, max_length / 2)
            }
        }
        "varchar" | "char" | "varbinary" | "binary" => {
            if max_length < 0 {
                format!("{}(MAX)", base_type)
            } else {
                format!("{}({})", base_type, max_length)
            }
        }
        "decimal" | "numeric" => format!("{}({},{})", base_type, precision, scale),
        _ => base_type.to_string(),
    }
}

/// Returns true only when a Tiberius error indicates transport/framing corruption
/// (e.g., I/O or TLS failure) where the underlying TDS socket should be reconnected.
/// Normal completed SQL Server errors (syntax, constraint, permission, conversion)
/// leave the TDS connection synchronized and must reset `stream_dirty` to `false`.
pub(crate) fn should_keep_mssql_stream_dirty_on_error(err: &tiberius::error::Error) -> bool {
    matches!(
        err,
        tiberius::error::Error::Io { .. } | tiberius::error::Error::Tls(_)
    )
}

pub(crate) fn check_mssql_reconnect_allowed(auto_reconnect: Option<bool>) -> Result<(), AppError> {
    if auto_reconnect == Some(false) {
        return Err(AppError::Database(
            "MSSQL connection stream was interrupted and auto-reconnect is disabled; please reconnect this session."
                .to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn finalize_mssql_reconnect(
    was_in_tx: bool,
    in_explicit_tx: &AtomicBool,
    autocommit: &AtomicBool,
    stream_dirty: &AtomicBool,
    reconnect_count: &AtomicU64,
) -> Result<(), AppError> {
    in_explicit_tx.store(false, Ordering::SeqCst);
    autocommit.store(true, Ordering::SeqCst);
    stream_dirty.store(false, Ordering::SeqCst);
    reconnect_count.fetch_add(1, Ordering::SeqCst);
    if was_in_tx {
        return Err(AppError::Database(
            "MSSQL session was reset after an interrupted stream and the active transaction was rolled back. Please start a new transaction before retrying."
                .to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn map_mssql_object_type(type_str: &str) -> SchemaNodeType {
    match type_str {
        "view" => SchemaNodeType::View,
        "procedure" => SchemaNodeType::Procedure,
        "function" => SchemaNodeType::Function,
        "sequence" => SchemaNodeType::Sequence,
        "trigger" => SchemaNodeType::Trigger,
        _ => SchemaNodeType::Table,
    }
}

pub(crate) fn build_mssql_paginated_select_sql(
    from_clause: &str,
    where_clause: &str,
    order_clause: &str,
    offset: u32,
    limit: u32,
    has_offset_fetch: bool,
) -> String {
    if has_offset_fetch {
        format!(
            "SELECT * FROM {}{}{} OFFSET {} ROWS FETCH NEXT {} ROWS ONLY;",
            from_clause, where_clause, order_clause, offset, limit
        )
    } else {
        let over_order = order_clause.trim();
        let over_order = if over_order.is_empty() {
            "ORDER BY (SELECT NULL)"
        } else {
            over_order
        };
        let end_row = u64::from(offset) + u64::from(limit);
        format!(
            "WITH __dc_page AS (SELECT *, ROW_NUMBER() OVER ({}) AS __dc_rn FROM {}{}) \
             SELECT * FROM __dc_page WHERE __dc_rn > {} AND __dc_rn <= {} ORDER BY __dc_rn;",
            over_order, from_clause, where_clause, offset, end_row
        )
    }
}

pub(crate) fn strip_internal_row_number_column(res: &mut QueryResult) {
    if let Some(rn_idx) = res.columns.iter().position(|c| c.name == "__dc_rn") {
        res.columns.remove(rn_idx);
        for row in &mut res.rows {
            if rn_idx < row.len() {
                row.remove(rn_idx);
            }
        }
    }
}

#[cfg(test)]
pub(crate) fn build_mssql_schema_tree_sql(db_name: Option<&str>) -> String {
    build_mssql_schema_tree_sql_with_caps(db_name, true)
}

pub(crate) fn build_mssql_schema_tree_sql_with_caps(
    db_name: Option<&str>,
    include_sequences: bool,
) -> String {
    let prefix = match db_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(db) => format!("[{}].", db.replace(']', "]]")),
        None => String::new(),
    };
    let seq_union = if include_sequences {
        format!(
            "UNION ALL \
             SELECT s.name AS schema_name, sq.name AS obj_name, 'sequence' AS obj_type, '' AS parent_table \
             FROM {p}sys.sequences sq JOIN {p}sys.schemas s ON sq.schema_id = s.schema_id ",
            p = prefix
        )
    } else {
        String::new()
    };
    format!(
        "SELECT s.name AS schema_name, t.name AS obj_name, 'table' AS obj_type, '' AS parent_table \
         FROM {p}sys.tables t JOIN {p}sys.schemas s ON t.schema_id = s.schema_id \
         UNION ALL \
         SELECT s.name AS schema_name, v.name AS obj_name, 'view' AS obj_type, '' AS parent_table \
         FROM {p}sys.views v JOIN {p}sys.schemas s ON v.schema_id = s.schema_id \
         UNION ALL \
         SELECT s.name AS schema_name, pr.name AS obj_name, 'procedure' AS obj_type, '' AS parent_table \
         FROM {p}sys.procedures pr JOIN {p}sys.schemas s ON pr.schema_id = s.schema_id \
         UNION ALL \
         SELECT s.name AS schema_name, o.name AS obj_name, 'function' AS obj_type, '' AS parent_table \
         FROM {p}sys.objects o JOIN {p}sys.schemas s ON o.schema_id = s.schema_id \
         WHERE o.type IN ('FN', 'IF', 'TF') \
         {seq}\
         UNION ALL \
         SELECT COALESCE(s.name, 'dbo') AS schema_name, tr.name AS obj_name, 'trigger' AS obj_type, COALESCE(pt.name, '') AS parent_table \
         FROM {p}sys.triggers tr \
         LEFT JOIN {p}sys.objects pt ON tr.parent_id = pt.object_id \
         LEFT JOIN {p}sys.schemas s ON pt.schema_id = s.schema_id \
         WHERE tr.is_ms_shipped = 0 \
         ORDER BY schema_name, obj_type, obj_name;",
        p = prefix,
        seq = seq_union
    )
}

#[cfg(test)]
pub(crate) fn build_mssql_multi_db_schema_tree_sql(db_names: &[String]) -> String {
    build_mssql_multi_db_schema_tree_sql_with_caps(db_names, true)
}

pub(crate) fn build_mssql_multi_db_schema_tree_sql_with_caps(
    db_names: &[String],
    include_sequences: bool,
) -> String {
    let mut script = String::from(
        "DECLARE @dc_tree TABLE (db_name NVARCHAR(256), schema_name NVARCHAR(256), obj_name NVARCHAR(256), obj_type NVARCHAR(32), parent_table NVARCHAR(256));\n",
    );
    for db_name in db_names {
        let p = format!("[{}].", db_name.replace(']', "]]"));
        let db_lit = db_name.replace('\'', "''");
        let seq_line = if include_sequences {
            format!(
                "UNION ALL SELECT N'{db}', s.name, sq.name, N'sequence', N'' FROM {p}sys.sequences sq JOIN {p}sys.schemas s ON sq.schema_id = s.schema_id\n",
                db = db_lit,
                p = p
            )
        } else {
            String::new()
        };
        script.push_str(&format!(
            "BEGIN TRY\n\
             INSERT INTO @dc_tree (db_name, schema_name, obj_name, obj_type, parent_table)\n\
             SELECT N'{db}', s.name, t.name, N'table', N'' FROM {p}sys.tables t JOIN {p}sys.schemas s ON t.schema_id = s.schema_id\n\
             UNION ALL SELECT N'{db}', s.name, v.name, N'view', N'' FROM {p}sys.views v JOIN {p}sys.schemas s ON v.schema_id = s.schema_id\n\
             UNION ALL SELECT N'{db}', s.name, pr.name, N'procedure', N'' FROM {p}sys.procedures pr JOIN {p}sys.schemas s ON pr.schema_id = s.schema_id\n\
             UNION ALL SELECT N'{db}', s.name, o.name, N'function', N'' FROM {p}sys.objects o JOIN {p}sys.schemas s ON o.schema_id = s.schema_id WHERE o.type IN ('FN', 'IF', 'TF')\n\
             {seq}\
             UNION ALL SELECT N'{db}', COALESCE(s.name, 'dbo'), tr.name, N'trigger', COALESCE(pt.name, '') FROM {p}sys.triggers tr LEFT JOIN {p}sys.objects pt ON tr.parent_id = pt.object_id LEFT JOIN {p}sys.schemas s ON pt.schema_id = s.schema_id WHERE tr.is_ms_shipped = 0;\n\
             END TRY BEGIN CATCH END CATCH;\n",
            db = db_lit,
            p = p,
            seq = seq_line
        ));
    }
    script.push_str(
        "SELECT db_name, schema_name, obj_name, obj_type, parent_table FROM @dc_tree ORDER BY db_name, schema_name, obj_type, obj_name;",
    );
    script
}

fn collect_mssql_multi_db_schema_rows(
    rows: Vec<Vec<CellValue>>,
    per_db_schemas: &mut std::collections::HashMap<
        String,
        std::collections::BTreeMap<String, Vec<SchemaNode>>,
    >,
) {
    for row in rows {
        if row.len() >= 4 {
            let Some(db_name) = row[0].as_text() else {
                continue;
            };
            let schema_name = match &row[1] {
                CellValue::Text(t) => t.clone(),
                _ => "dbo".to_string(),
            };
            let obj_name = match &row[2] {
                CellValue::Text(t) => t.clone(),
                _ => continue,
            };
            let type_str = match &row[3] {
                CellValue::Text(t) => t.as_str(),
                _ => "table",
            };
            let parent_table = row.get(4).and_then(|c| c.as_text()).unwrap_or("");
            let node_type = map_mssql_object_type(type_str);
            let qualified_schema = format!("{}.{}", db_name, schema_name);
            let mut node = SchemaNode::new(obj_name, node_type).with_schema(&qualified_schema);
            if node_type == SchemaNodeType::Trigger && !parent_table.is_empty() {
                node = node.with_meta("table_name", parent_table);
            }
            per_db_schemas
                .entry(db_name.to_string())
                .or_default()
                .entry(schema_name)
                .or_default()
                .push(node);
        }
    }
}

fn assemble_mssql_multi_db_schema_tree(
    db_names: Vec<String>,
    mut per_db_schemas: std::collections::HashMap<
        String,
        std::collections::BTreeMap<String, Vec<SchemaNode>>,
    >,
) -> Vec<SchemaNode> {
    let mut db_nodes = Vec::with_capacity(db_names.len());
    for db_name in db_names {
        let schema_map = per_db_schemas.remove(&db_name).unwrap_or_default();
        let mut schema_children = Vec::new();
        for (schema_name, objects) in schema_map {
            let qualified_schema = format!("{}.{}", db_name, schema_name);
            let schema_node = SchemaNode::new(schema_name, SchemaNodeType::Schema)
                .with_schema(&qualified_schema)
                .with_children(objects);
            schema_children.push(schema_node);
        }
        db_nodes.push(
            SchemaNode::new(&db_name, SchemaNodeType::Database).with_children(schema_children),
        );
    }
    db_nodes
}

pub(crate) fn build_mssql_object_ref(schema: Option<&str>, name: &str) -> String {
    let (db_opt, sch) = parse_mssql_schema_qualifier(schema);
    let s_name = sch.replace(']', "]]");
    let obj_name = name.replace(']', "]]");
    if let Some(db) = db_opt {
        let db_name = db.replace(']', "]]");
        format!("[{}].[{}].[{}]", db_name, s_name, obj_name)
    } else {
        format!("[{}].[{}]", s_name, obj_name)
    }
}

#[cfg(test)]
#[path = "mssql_test.rs"]
mod tests;
