use async_trait::async_trait;
use base64::Engine;
use futures::TryStreamExt;
use sqlx::{Column, Connection, Either, Row, TypeInfo, ValueRef};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;
use zeroize::{Zeroize, Zeroizing};

use crate::drivers::capabilities::{
    is_mysql_unknown_charset_error, map_legacy_connection_error, mysql_charset_candidates,
    resolve_server_profile, ServerProfile,
};
use crate::drivers::traits::{
    build_safe_where_clause, Chunk, DatabaseConnection, RoutineParameter, SchemaNode,
    SchemaNodeType, StreamOutcome,
};
use crate::error::AppError;
use crate::models::connection::ConnectionConfig;
use crate::models::query::{CellValue, ColumnMeta, QueryResult};

pub struct MySqlConnection {
    conn: Arc<Mutex<sqlx::MySqlConnection>>,
    database_name: String,
    active_database: Arc<Mutex<Option<String>>>,
    config: ConnectionConfig,
    password: Option<Zeroizing<String>>,
    connect_options: Arc<Mutex<sqlx::mysql::MySqlConnectOptions>>,
    connection_id: Arc<AtomicU64>,
    in_manual_tx: Arc<AtomicBool>,
    in_explicit_tx: Arc<AtomicBool>,
    reconnect_count: Arc<AtomicU64>,
    pk_meta_cache: crate::drivers::PkMetaCache,
    server_profile: ServerProfile,
}

pub(crate) fn build_mysql_connect_options(
    config: &ConnectionConfig,
    target_host: &str,
    target_port: u16,
    password: Option<&str>,
    database_override: Option<&str>,
    charset: Option<&str>,
) -> sqlx::mysql::MySqlConnectOptions {
    let mut options = sqlx::mysql::MySqlConnectOptions::new()
        .host(target_host)
        .port(target_port);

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
        options = options.database(db);
    }

    if let Some(user) = &config.user {
        options = options.username(user);
    }
    if let Some(pwd) = password {
        options = options.password(pwd);
    }
    if let Some(cs) = charset.map(str::trim).filter(|s| !s.is_empty()) {
        options = options.charset(cs);
    }

    options = options.ssl_mode(resolve_mysql_ssl_mode(config.ssl_mode.as_deref()));

    options
}

impl MySqlConnection {
    async fn establish_raw(
        config: &ConnectionConfig,
        password: Option<&str>,
        database_override: Option<&str>,
    ) -> Result<
        (
            sqlx::MySqlConnection,
            sqlx::mysql::MySqlConnectOptions,
            u64,
            ServerProfile,
        ),
        AppError,
    > {
        let timeout_secs = config.timeout_seconds.unwrap_or(15).max(1) as u64;
        let target_host = config.host.as_deref().unwrap_or("localhost").to_string();
        let target_port = config.port.unwrap_or(3306);

        let candidates = mysql_charset_candidates(
            config.compatibility_preset.as_deref(),
            config.charset.as_deref(),
        );
        let mut connected: Option<(
            sqlx::MySqlConnection,
            sqlx::mysql::MySqlConnectOptions,
            String,
        )> = None;
        let mut last_err: Option<AppError> = None;

        for (idx, cs) in candidates.iter().enumerate() {
            let options = build_mysql_connect_options(
                config,
                &target_host,
                target_port,
                password,
                database_override,
                Some(cs),
            );
            let connect_fut = sqlx::MySqlConnection::connect_with(&options);
            match tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), connect_fut)
                .await
            {
                Ok(Ok(conn)) => {
                    connected = Some((conn, options, cs.clone()));
                    break;
                }
                Ok(Err(e)) => {
                    let msg = e.to_string();
                    if is_mysql_unknown_charset_error(&msg) && idx + 1 < candidates.len() {
                        last_err = Some(AppError::Database(msg));
                        continue;
                    }
                    let mapped = map_legacy_connection_error(config.driver, &msg)
                        .map(AppError::Database)
                        .unwrap_or_else(|| AppError::from(e));
                    return Err(mapped);
                }
                Err(_) => {
                    return Err(AppError::Other(format!(
                        "Connection timed out after {} seconds",
                        timeout_secs
                    )));
                }
            }
        }

        let (mut conn, options, used_charset) = connected.ok_or_else(|| {
            last_err.unwrap_or_else(|| AppError::Database("Failed to connect to MySQL".to_string()))
        })?;

        let connection_id: u64 = sqlx::query_scalar("SELECT CONNECTION_ID();")
            .fetch_one(&mut conn)
            .await
            .unwrap_or(0);

        let probed_raw: Option<String> = sqlx::query_scalar("SELECT VERSION();")
            .fetch_one(&mut conn)
            .await
            .ok();
        let server_profile = resolve_server_profile(
            config.driver,
            config.compatibility_preset.as_deref(),
            probed_raw.as_deref(),
            Some(used_charset),
        );

        if config.read_only.unwrap_or(false)
            && sqlx::query("SET SESSION transaction_read_only = 1;")
                .execute(&mut conn)
                .await
                .is_err()
            && sqlx::query("SET SESSION tx_read_only = 1;")
                .execute(&mut conn)
                .await
                .is_err()
        {
            eprintln!(
                "[DataCore] Warning: server rejected session read_only variable (legacy MySQL < 5.6); relying on client-side read-only guard"
            );
        }

        Ok((conn, options, connection_id, server_profile))
    }

    pub async fn connect(
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<Self, AppError> {
        let trimmed_db = config.database.trim().to_string();
        let initial_active = if trimmed_db.is_empty() {
            None
        } else {
            Some(trimmed_db.clone())
        };
        let (conn, options, connection_id, server_profile) =
            Self::establish_raw(config, password, initial_active.as_deref()).await?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            database_name: trimmed_db,
            active_database: Arc::new(Mutex::new(initial_active)),
            config: config.clone(),
            password: password.map(|s| Zeroizing::new(s.to_string())),
            connect_options: Arc::new(Mutex::new(options)),
            connection_id: Arc::new(AtomicU64::new(connection_id)),
            in_manual_tx: Arc::new(AtomicBool::new(false)),
            in_explicit_tx: Arc::new(AtomicBool::new(false)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            pk_meta_cache: Arc::new(Mutex::new(std::collections::HashMap::new())),
            server_profile,
        })
    }

    pub(crate) fn assemble_multi_result(
        mut sets: Vec<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)>,
        elapsed: u64,
        rows_affected: Option<u64>,
    ) -> QueryResult {
        if sets.is_empty() {
            return QueryResult::new(Vec::new(), Vec::new(), elapsed, rows_affected);
        }
        let (first_cols, first_rows) = sets.remove(0);
        let extra: Vec<QueryResult> = sets
            .into_iter()
            .map(|(cols, rows)| {
                let count = rows.len() as u64;
                QueryResult::new(cols, rows, elapsed, Some(count))
            })
            .collect();
        QueryResult::new(first_cols, first_rows, elapsed, rows_affected).with_extra_results(extra)
    }

    async fn run_raw_sql(
        conn: &mut sqlx::MySqlConnection,
        sql: &str,
        start: std::time::Instant,
    ) -> Result<QueryResult, sqlx::Error> {
        let mut stream = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).fetch_many(&mut *conn);
        let mut sets: Vec<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> = Vec::new();
        let mut current_cols: Vec<ColumnMeta> = Vec::new();
        let mut current_rows: Vec<Vec<CellValue>> = Vec::new();
        let mut rows_affected = None;

        while let Some(item) = stream.try_next().await? {
            match item {
                Either::Left(result) => {
                    rows_affected = Some(result.rows_affected());
                    if !current_cols.is_empty() || !current_rows.is_empty() {
                        sets.push((
                            std::mem::take(&mut current_cols),
                            std::mem::take(&mut current_rows),
                        ));
                    }
                }
                Either::Right(row) => {
                    let row_cols_differ = !current_cols.is_empty()
                        && (current_cols.len() != row.columns().len()
                            || current_cols
                                .iter()
                                .zip(row.columns().iter())
                                .any(|(a, b)| a.name != b.name()));
                    if row_cols_differ {
                        sets.push((
                            std::mem::take(&mut current_cols),
                            std::mem::take(&mut current_rows),
                        ));
                    }
                    if current_cols.is_empty() {
                        current_cols = row
                            .columns()
                            .iter()
                            .map(|col| ColumnMeta::new(col.name(), col.type_info().name(), true))
                            .collect();
                    }
                    let col_len = row.columns().len();
                    let mut row_values = Vec::with_capacity(col_len);
                    for i in 0..col_len {
                        row_values.push(decode_mysql_cell(&row, i));
                    }
                    current_rows.push(row_values);
                }
            }
        }

        if !current_cols.is_empty() || !current_rows.is_empty() {
            sets.push((current_cols, current_rows));
        }

        drop(stream);
        if sets.is_empty() {
            let analyzed =
                crate::drivers::AnalyzedSql::analyze(sql, crate::drivers::SqlDialect::Mysql);
            if analyzed.statement_count == 1 && !analyzed.is_write {
                use sqlx::{Executor, SqlSafeStr, Statement};
                if let Ok(stmt) = (&mut *conn)
                    .prepare(sqlx::AssertSqlSafe(sql).into_sql_str())
                    .await
                {
                    let cols: Vec<ColumnMeta> = stmt
                        .columns()
                        .iter()
                        .map(|col| ColumnMeta::new(col.name(), col.type_info().name(), true))
                        .collect();
                    if !cols.is_empty() {
                        sets.push((cols, Vec::new()));
                    }
                }
            }
        }
        let elapsed = start.elapsed().as_millis() as u64;
        Ok(Self::assemble_multi_result(sets, elapsed, rows_affected))
    }

    async fn stream_raw_sql(
        conn: &mut sqlx::MySqlConnection,
        sql: &str,
        chunk_rows: usize,
        tx: &tokio::sync::mpsc::Sender<Chunk>,
        any_sent: &mut bool,
    ) -> Result<StreamOutcome, sqlx::Error> {
        let chunk_rows = chunk_rows.max(1);
        let mut stream = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).fetch_many(&mut *conn);
        let mut columns: Option<Arc<Vec<ColumnMeta>>> = None;
        let mut batch: Vec<Vec<CellValue>> = Vec::with_capacity(chunk_rows);
        let mut rows_sent: u64 = 0;

        while let Some(item) = stream.try_next().await? {
            match item {
                Either::Left(_) => {}
                Either::Right(row) => {
                    if columns.is_none() {
                        let cols: Vec<ColumnMeta> = row
                            .columns()
                            .iter()
                            .map(|col| ColumnMeta::new(col.name(), col.type_info().name(), true))
                            .collect();
                        columns = Some(Arc::new(cols));
                    }
                    let col_len = row.columns().len();
                    let mut row_values = Vec::with_capacity(col_len);
                    for i in 0..col_len {
                        row_values.push(decode_mysql_cell(&row, i));
                    }
                    batch.push(row_values);

                    if batch.len() >= chunk_rows {
                        let count = batch.len() as u64;
                        let chunk = Chunk {
                            columns: columns.as_ref().cloned().unwrap_or_default(),
                            rows: std::mem::replace(&mut batch, Vec::with_capacity(chunk_rows)),
                        };
                        if tx.send(chunk).await.is_err() {
                            drop(stream);
                            return Ok(StreamOutcome {
                                rows_sent,
                                stopped_early: true,
                            });
                        }
                        *any_sent = true;
                        rows_sent += count;
                    }
                }
            }
        }

        drop(stream);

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
            *any_sent = true;
            rows_sent += count;
        }

        Ok(StreamOutcome {
            rows_sent,
            stopped_early: false,
        })
    }
}

pub(crate) fn decode_mysql_unsigned_bigint(val: u64) -> CellValue {
    if val <= i64::MAX as u64 {
        CellValue::Integer(val as i64)
    } else {
        CellValue::Text(val.to_string())
    }
}

pub(crate) fn decode_mysql_decimal_bytes(bytes: &[u8]) -> Option<CellValue> {
    let s = std::str::from_utf8(bytes).ok()?.trim();
    if s.is_empty() {
        return None;
    }
    Some(CellValue::Text(s.to_string()))
}

pub(crate) fn decode_mysql_binary_flagged_cell<F>(text: Option<String>, read_bytes: F) -> CellValue
where
    F: FnOnce() -> Option<Vec<u8>>,
{
    if let Some(s) = text {
        return CellValue::Text(s);
    }
    match read_bytes() {
        Some(b) => CellValue::Bytes(base64::engine::general_purpose::STANDARD.encode(b)),
        None => CellValue::Null,
    }
}

pub(crate) fn extract_mysql_show_create_ddl(
    res: &QueryResult,
    object_type: &str,
) -> Option<String> {
    let row = res.rows.first()?;
    let lower_type = object_type.to_lowercase();

    let expected_col_name = if lower_type.contains("procedure") {
        "create procedure"
    } else if lower_type.contains("function") {
        "create function"
    } else if lower_type.contains("trigger") {
        "sql original statement"
    } else if lower_type.contains("view") {
        "create view"
    } else {
        "create table"
    };

    if let Some(idx) = res
        .columns
        .iter()
        .position(|col| col.name.eq_ignore_ascii_case(expected_col_name))
    {
        if let Some(ddl) = row.get(idx).and_then(|c| c.as_text()) {
            return Some(ddl.to_string());
        }
    }

    // Positional fallback when column metadata is absent:
    // - SHOW CREATE TABLE / VIEW: col 0 = name, col 1 = Create Table / Create View (col 2 for VIEW is character_set_client!)
    // - SHOW CREATE PROCEDURE / FUNCTION / TRIGGER: col 0 = name, col 1 = sql_mode, col 2 = DDL
    if lower_type.contains("procedure")
        || lower_type.contains("function")
        || lower_type.contains("trigger")
    {
        row.get(2)
            .and_then(|c| c.as_text())
            .or_else(|| row.get(1).and_then(|c| c.as_text()))
            .map(ToString::to_string)
    } else {
        row.get(1)
            .and_then(|c| c.as_text())
            .map(ToString::to_string)
    }
}

fn decode_mysql_cell(row: &sqlx::mysql::MySqlRow, index: usize) -> CellValue {
    let raw = match row.try_get_raw(index) {
        Ok(r) => r,
        Err(_) => return CellValue::Null,
    };

    if raw.is_null() {
        return CellValue::Null;
    }

    let col = &row.columns()[index];
    let type_name = col.type_info().name();

    match type_name {
        "BOOLEAN" | "TINYINT(1)" => {
            if let Ok(b) = row.try_get::<bool, _>(index) {
                CellValue::Boolean(b)
            } else if let Ok(i) = row.try_get::<i8, _>(index) {
                CellValue::Integer(i as i64)
            } else if let Ok(u) = row.try_get::<u8, _>(index) {
                CellValue::Integer(u as i64)
            } else {
                CellValue::Null
            }
        }
        "TINYINT" => row
            .try_get::<i8, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .or_else(|_| {
                row.try_get::<u8, _>(index)
                    .map(|v| CellValue::Integer(v as i64))
            })
            .unwrap_or(CellValue::Null),
        "TINYINT UNSIGNED" => row
            .try_get::<u8, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .unwrap_or(CellValue::Null),
        "SMALLINT" => row
            .try_get::<i16, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .or_else(|_| {
                row.try_get::<u16, _>(index)
                    .map(|v| CellValue::Integer(v as i64))
            })
            .unwrap_or(CellValue::Null),
        "SMALLINT UNSIGNED" | "YEAR" => row
            .try_get::<u16, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .or_else(|_| {
                row.try_get_unchecked::<&str, _>(index)
                    .ok()
                    .and_then(|s| s.parse::<i64>().ok())
                    .map(CellValue::Integer)
                    .ok_or(())
            })
            .unwrap_or(CellValue::Null),
        "INT" | "INTEGER" | "MEDIUMINT" => row
            .try_get::<i32, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .or_else(|_| {
                row.try_get::<u32, _>(index)
                    .map(|v| CellValue::Integer(v as i64))
            })
            .unwrap_or(CellValue::Null),
        "INT UNSIGNED" | "INTEGER UNSIGNED" | "MEDIUMINT UNSIGNED" => row
            .try_get::<u32, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .unwrap_or(CellValue::Null),
        "BIGINT" => row
            .try_get::<i64, _>(index)
            .map(CellValue::Integer)
            .or_else(|_| {
                row.try_get::<u64, _>(index)
                    .map(decode_mysql_unsigned_bigint)
            })
            .unwrap_or(CellValue::Null),
        "BIGINT UNSIGNED" => row
            .try_get::<u64, _>(index)
            .map(decode_mysql_unsigned_bigint)
            .unwrap_or(CellValue::Null),
        "FLOAT" => row
            .try_get::<f32, _>(index)
            .map(|v| CellValue::Float(v as f64))
            .unwrap_or(CellValue::Null),
        "DOUBLE" => row
            .try_get::<f64, _>(index)
            .map(CellValue::Float)
            .unwrap_or(CellValue::Null),
        "DECIMAL" | "NUMERIC" | "NEWDECIMAL" => {
            // MySQL wire protocol always transmits DECIMAL/NEWDECIMAL as an ASCII decimal string
            // in both text and binary result sets; use try_get_unchecked to read the raw wire bytes
            // directly without sqlx's String type-compatibility check rejecting DECIMAL.
            if let Ok(bytes) = row.try_get_unchecked::<&[u8], _>(index) {
                if let Some(cell) = decode_mysql_decimal_bytes(bytes) {
                    return cell;
                }
            }
            if let Ok(s) = row.try_get_unchecked::<&str, _>(index) {
                CellValue::Text(s.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(f) = row.try_get::<f64, _>(index) {
                CellValue::Float(f)
            } else {
                CellValue::Null
            }
        }
        "JSON" => row
            .try_get::<serde_json::Value, _>(index)
            .map(CellValue::Json)
            .or_else(|_| {
                row.try_get_unchecked::<&str, _>(index)
                    .map(|s| CellValue::Text(s.to_string()))
            })
            .unwrap_or(CellValue::Null),
        "BLOB" | "VARBINARY" | "BINARY" | "LONGBLOB" | "MEDIUMBLOB" | "TINYBLOB" => {
            // MySQL sets BINARY flag on `*_bin` text columns (e.g. MySQL 8+ information_schema);
            // sqlx's String::compatible rejects Collation::BINARY (63), so try_get::<String> succeeds only for text.
            decode_mysql_binary_flagged_cell(row.try_get::<String, _>(index).ok(), || {
                row.try_get::<Vec<u8>, _>(index).ok()
            })
        }
        "TIMESTAMP" => {
            if let Ok(dt) = row.try_get::<chrono::DateTime<chrono::Utc>, _>(index) {
                CellValue::Text(dt.to_rfc3339())
            } else if let Ok(dt) = row.try_get::<chrono::NaiveDateTime, _>(index) {
                CellValue::Text(dt.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(s) = row.try_get_unchecked::<&str, _>(index) {
                CellValue::Text(s.to_string())
            } else {
                CellValue::Null
            }
        }
        "DATETIME" => {
            if let Ok(dt) = row.try_get::<chrono::NaiveDateTime, _>(index) {
                CellValue::Text(dt.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(s) = row.try_get_unchecked::<&str, _>(index) {
                CellValue::Text(s.to_string())
            } else {
                CellValue::Null
            }
        }
        "DATE" => {
            if let Ok(d) = row.try_get::<chrono::NaiveDate, _>(index) {
                CellValue::Text(d.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(s) = row.try_get_unchecked::<&str, _>(index) {
                CellValue::Text(s.to_string())
            } else {
                CellValue::Null
            }
        }
        "TIME" => {
            if let Ok(t) = row.try_get::<chrono::NaiveTime, _>(index) {
                CellValue::Text(t.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(s) = row.try_get_unchecked::<&str, _>(index) {
                CellValue::Text(s.to_string())
            } else {
                CellValue::Null
            }
        }
        "VARCHAR" | "CHAR" | "TEXT" | "LONGTEXT" | "MEDIUMTEXT" | "TINYTEXT" | "ENUM" | "SET" => {
            row.try_get::<String, _>(index)
                .map(CellValue::Text)
                .or_else(|_| {
                    row.try_get_unchecked::<&str, _>(index)
                        .map(|s| CellValue::Text(s.to_string()))
                })
                .unwrap_or(CellValue::Null)
        }
        _ => {
            if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(n) = row.try_get::<i64, _>(index) {
                CellValue::Integer(n)
            } else if let Ok(u) = row.try_get::<u64, _>(index) {
                decode_mysql_unsigned_bigint(u)
            } else if let Ok(f) = row.try_get::<f64, _>(index) {
                CellValue::Float(f)
            } else if let Ok(b) = row.try_get::<bool, _>(index) {
                CellValue::Boolean(b)
            } else if let Ok(s) = row.try_get_unchecked::<&str, _>(index) {
                CellValue::Text(s.to_string())
            } else {
                CellValue::Text(format!("<unsupported: {}>", type_name))
            }
        }
    }
}

#[async_trait]
impl DatabaseConnection for MySqlConnection {
    async fn test_connection(&self) -> Result<u64, AppError> {
        let start = std::time::Instant::now();
        self.execute_query("SELECT 1;").await?;
        let elapsed = start.elapsed().as_millis() as u64;
        Ok(elapsed)
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        if self.config.read_only.unwrap_or(false)
            && crate::drivers::is_read_only_blocked_sql_for_dialect(
                sql,
                crate::drivers::SqlDialect::Mysql,
            )
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let start = std::time::Instant::now();
        let mut conn = self.conn.lock().await;
        let was_in_tx =
            self.in_manual_tx.load(Ordering::SeqCst) || self.in_explicit_tx.load(Ordering::SeqCst);

        match Self::run_raw_sql(&mut conn, sql, start).await {
            Ok(res) => {
                let analyzed =
                    crate::drivers::AnalyzedSql::analyze(sql, crate::drivers::SqlDialect::Mysql);
                if let Some(next_tx) = analyzed.tx_transition {
                    self.in_explicit_tx.store(next_tx, Ordering::SeqCst);
                }
                if let Some(new_db) = analyzed.use_database {
                    *self.active_database.lock().await = Some(new_db);
                    self.pk_meta_cache.lock().await.clear();
                } else if analyzed.is_ddl_or_session_change {
                    self.pk_meta_cache.lock().await.clear();
                }
                Ok(res)
            }
            Err(err) => {
                let auto_reconnect = self.config.auto_reconnect.unwrap_or(true);
                let is_disconnect = crate::drivers::is_sqlx_disconnect_error(&err);
                if crate::drivers::should_retry_after_disconnect(
                    crate::drivers::SqlDialect::Mysql,
                    auto_reconnect,
                    was_in_tx,
                    is_disconnect,
                    sql,
                ) {
                    let db_override = self.active_database.lock().await.clone();
                    if let Ok((new_conn, new_opts, new_cid, _)) = Self::establish_raw(
                        &self.config,
                        self.password.as_ref().map(|s| s.as_str()),
                        db_override.as_deref(),
                    )
                    .await
                    {
                        *conn = new_conn;
                        *self.connect_options.lock().await = new_opts;
                        self.connection_id.store(new_cid, Ordering::SeqCst);
                        self.reconnect_count.fetch_add(1, Ordering::SeqCst);
                        let retry =
                            Self::run_raw_sql(&mut conn, sql, std::time::Instant::now()).await;
                        if retry.is_ok() {
                            if let Some(next_tx) = crate::drivers::sql_transaction_transition(
                                sql,
                                crate::drivers::SqlDialect::Mysql,
                            ) {
                                self.in_explicit_tx.store(next_tx, Ordering::SeqCst);
                            }
                            if let Some(new_db) = crate::drivers::extract_use_database(
                                sql,
                                crate::drivers::SqlDialect::Mysql,
                            ) {
                                *self.active_database.lock().await = Some(new_db);
                            }
                        }
                        return retry.map_err(AppError::from);
                    }
                }
                if is_disconnect {
                    // Connection lost; server aborted any active transaction. Never retry DML.
                    self.in_explicit_tx.store(false, Ordering::SeqCst);
                }
                Err(AppError::from(err))
            }
        }
    }

    async fn stream_query(
        &self,
        sql: &str,
        chunk_rows: usize,
        tx: tokio::sync::mpsc::Sender<Chunk>,
    ) -> Result<StreamOutcome, AppError> {
        if self.config.read_only.unwrap_or(false)
            && crate::drivers::is_read_only_blocked_sql_for_dialect(
                sql,
                crate::drivers::SqlDialect::Mysql,
            )
        {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let mut conn = self.conn.lock().await;
        let mut any_sent = false;
        let was_in_tx =
            self.in_manual_tx.load(Ordering::SeqCst) || self.in_explicit_tx.load(Ordering::SeqCst);

        match Self::stream_raw_sql(&mut conn, sql, chunk_rows, &tx, &mut any_sent).await {
            Ok(outcome) => Ok(outcome),
            Err(err) => {
                let auto_reconnect = self.config.auto_reconnect.unwrap_or(true);
                let is_disconnect = crate::drivers::is_sqlx_disconnect_error(&err);
                if !any_sent && auto_reconnect && !was_in_tx && is_disconnect {
                    let db_override = self.active_database.lock().await.clone();
                    if let Ok((new_conn, new_opts, new_cid, _)) = Self::establish_raw(
                        &self.config,
                        self.password.as_ref().map(|s| s.as_str()),
                        db_override.as_deref(),
                    )
                    .await
                    {
                        *conn = new_conn;
                        *self.connect_options.lock().await = new_opts;
                        self.connection_id.store(new_cid, Ordering::SeqCst);
                        self.reconnect_count.fetch_add(1, Ordering::SeqCst);
                        return Self::stream_raw_sql(
                            &mut conn,
                            sql,
                            chunk_rows,
                            &tx,
                            &mut any_sent,
                        )
                        .await
                        .map_err(AppError::from);
                    }
                }
                if is_disconnect {
                    self.in_explicit_tx.store(false, Ordering::SeqCst);
                }
                Err(AppError::from(err))
            }
        }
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
        let schema = schema.map(str::trim).filter(|s| !s.is_empty());
        let escaped_table = table.replace('`', "``");
        let from_clause = if let Some(sch) = schema {
            let escaped_schema = sch.replace('`', "``");
            format!("`{}`.`{}`", escaped_schema, escaped_table)
        } else {
            format!("`{}`", escaped_table)
        };

        let where_clause = build_safe_where_clause(filter, "mysql")?;
        let order_clause = crate::drivers::traits::build_order_by_clause(sort_rules, "mysql");

        let (total_count, is_approx) = if skip_count {
            (None, false)
        } else {
            let has_info_schema = self.server_profile.capabilities.has_information_schema;
            let mut is_approx = false;
            let approx_count = if has_info_schema && where_clause.is_empty() {
                let tbl = crate::services::data_transfer::escape_sql_string(table, "mysql");
                let approx_sql = if let Some(sch) = schema {
                    format!(
                        "SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = '{}';",
                        crate::services::data_transfer::escape_sql_string(sch, "mysql"),
                        tbl
                    )
                } else {
                    format!(
                        "SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '{}';",
                        tbl
                    )
                };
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

        let sql = format!(
            "SELECT * FROM {}{}{} LIMIT {} OFFSET {};",
            from_clause, where_clause, order_clause, limit, offset
        );
        let mut res = self.execute_query(&sql).await?;
        super::reconcile_page_row_count(&mut res, total_count, is_approx, limit, offset);
        let has_info_schema = self.server_profile.capabilities.has_information_schema;
        if res.columns.is_empty() {
            if has_info_schema {
                let escaped_tbl = crate::services::data_transfer::escape_sql_string(table, "mysql");
                let col_sql = if let Some(sch) = schema {
                    format!(
                        "SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS \
                         WHERE TABLE_NAME = '{}' AND TABLE_SCHEMA = '{}' \
                         ORDER BY ORDINAL_POSITION;",
                        escaped_tbl,
                        crate::services::data_transfer::escape_sql_string(sch, "mysql")
                    )
                } else {
                    format!(
                        "SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS \
                         WHERE TABLE_NAME = '{}' AND TABLE_SCHEMA = DATABASE() \
                         ORDER BY ORDINAL_POSITION;",
                        escaped_tbl
                    )
                };
                if let Ok(col_res) = self.execute_query(&col_sql).await {
                    res.columns = col_res
                        .rows
                        .into_iter()
                        .filter_map(|r| {
                            let name = r.first()?.as_text()?.to_string();
                            let dtype = r.get(1)?.as_text()?.to_string();
                            let nullable = r
                                .get(2)
                                .and_then(|c| c.as_text())
                                .map(|s| s == "YES")
                                .unwrap_or(true);
                            Some(ColumnMeta::new(name, dtype, nullable))
                        })
                        .collect();
                }
            } else {
                let show_sql = format!("SHOW FULL COLUMNS FROM {};", from_clause);
                if let Ok(col_res) = self.execute_query(&show_sql).await {
                    res.columns = parse_mysql_show_full_columns(&col_res)
                        .into_iter()
                        .map(|(col, _)| col)
                        .collect();
                }
            }
        }
        if !res.columns.is_empty() {
            let cache_key = format!("{}.{}", schema.unwrap_or(""), table);
            let cached_flags = crate::drivers::get_cached_pk_meta(
                &self.pk_meta_cache,
                &cache_key,
                crate::drivers::PK_META_CACHE_TTL,
            )
            .await;
            let flags = if let Some(f) = cached_flags {
                f
            } else {
                let mut fetched: std::collections::HashMap<String, (bool, bool)> =
                    std::collections::HashMap::new();
                if has_info_schema {
                    let escaped_tbl =
                        crate::services::data_transfer::escape_sql_string(table, "mysql");
                    let meta_sql = if let Some(sch) = schema {
                        format!(
                            "SELECT COLUMN_NAME, COLUMN_KEY = 'PRI' AS is_pk, EXTRA LIKE '%auto_increment%' AS is_auto \
                             FROM information_schema.COLUMNS \
                             WHERE TABLE_NAME = '{}' AND TABLE_SCHEMA = '{}';",
                            escaped_tbl,
                            crate::services::data_transfer::escape_sql_string(sch, "mysql")
                        )
                    } else {
                        format!(
                            "SELECT COLUMN_NAME, COLUMN_KEY = 'PRI' AS is_pk, EXTRA LIKE '%auto_increment%' AS is_auto \
                             FROM information_schema.COLUMNS \
                             WHERE TABLE_NAME = '{}' AND TABLE_SCHEMA = DATABASE();",
                            escaped_tbl
                        )
                    };
                    if let Ok(meta_res) = self.execute_query(&meta_sql).await {
                        for r in &meta_res.rows {
                            if let Some(CellValue::Text(name)) = r.first() {
                                let is_pk = matches!(
                                    r.get(1),
                                    Some(CellValue::Boolean(true)) | Some(CellValue::Integer(1))
                                );
                                let is_auto = matches!(
                                    r.get(2),
                                    Some(CellValue::Boolean(true)) | Some(CellValue::Integer(1))
                                );
                                fetched.insert(name.clone(), (is_pk, is_auto));
                            }
                        }
                    }
                } else {
                    let show_sql = format!("SHOW FULL COLUMNS FROM {};", from_clause);
                    if let Ok(meta_res) = self.execute_query(&show_sql).await {
                        for (col, (is_pk, is_auto)) in parse_mysql_show_full_columns(&meta_res) {
                            fetched.insert(col.name, (is_pk, is_auto));
                        }
                    }
                }
                if !fetched.is_empty() {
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
        let caps = &self.server_profile.capabilities;

        if !caps.has_information_schema {
            if self.database_name.trim().is_empty() {
                let db_res = self.execute_query("SHOW DATABASES;").await?;
                let databases: Vec<String> = db_res
                    .rows
                    .into_iter()
                    .filter_map(|row| {
                        row.first()
                            .and_then(|c| c.as_text())
                            .map(ToString::to_string)
                    })
                    .filter(|name| !name.is_empty())
                    .collect();
                let mut tables: Vec<(String, String, String)> = Vec::new();
                const SYSTEM_DBS: &[&str] =
                    &["information_schema", "mysql", "performance_schema", "sys"];
                for db in &databases {
                    if SYSTEM_DBS.iter().any(|sys| db.eq_ignore_ascii_case(sys)) {
                        continue;
                    }
                    let sql = format!("SHOW TABLES FROM `{}`;", db.replace('`', "``"));
                    if let Ok(res) = self.execute_query(&sql).await {
                        for row in res.rows {
                            if let Some(tbl) = row.first().and_then(|c| c.as_text()) {
                                if !tbl.is_empty() {
                                    tables.push((
                                        db.clone(),
                                        tbl.to_string(),
                                        "BASE TABLE".to_string(),
                                    ));
                                }
                            }
                        }
                    }
                }
                return Ok(build_mysql_server_schema_tree(
                    &databases,
                    &tables,
                    &[],
                    &[],
                ));
            }

            let res = self.execute_query("SHOW TABLES;").await?;
            let children: Vec<SchemaNode> = res
                .rows
                .into_iter()
                .filter_map(|row| {
                    let tbl = row.first()?.as_text()?.to_string();
                    if tbl.is_empty() {
                        return None;
                    }
                    Some(
                        SchemaNode::new(tbl, SchemaNodeType::Table)
                            .with_schema(&self.database_name),
                    )
                })
                .collect();
            let root = SchemaNode::new(&self.database_name, SchemaNodeType::Database)
                .with_children(children);
            return Ok(vec![root]);
        }

        if self.database_name.trim().is_empty() {
            // Server-level connection (no default database specified): list accessible databases and their objects.
            let db_res = self
                .execute_query(
                    "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME;",
                )
                .await?;
            let databases: Vec<String> = db_res
                .rows
                .into_iter()
                .filter_map(|row| {
                    row.first()
                        .and_then(|c| c.as_text())
                        .map(ToString::to_string)
                })
                .filter(|name| !name.is_empty())
                .collect();

            let tables_sql = "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES \
                              WHERE TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') \
                              ORDER BY TABLE_SCHEMA, TABLE_TYPE, TABLE_NAME;";
            let mut tables: Vec<(String, String, String)> = Vec::new();
            if let Ok(res) = self.execute_query(tables_sql).await {
                for row in res.rows {
                    let db = row
                        .first()
                        .and_then(|c| c.as_text())
                        .unwrap_or("")
                        .to_string();
                    let name = row
                        .get(1)
                        .and_then(|c| c.as_text())
                        .unwrap_or("")
                        .to_string();
                    let ttype = row
                        .get(2)
                        .and_then(|c| c.as_text())
                        .unwrap_or("BASE TABLE")
                        .to_string();
                    if !db.is_empty() && !name.is_empty() {
                        tables.push((db, name, ttype));
                    }
                }
            }

            let mut routines: Vec<(String, String, String)> = Vec::new();
            if caps.has_routines_and_triggers {
                let routines_sql = "SELECT ROUTINE_SCHEMA, ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES \
                                    WHERE ROUTINE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') \
                                    ORDER BY ROUTINE_SCHEMA, ROUTINE_TYPE, ROUTINE_NAME;";
                if let Ok(res) = self.execute_query(routines_sql).await {
                    for row in res.rows {
                        let db = row
                            .first()
                            .and_then(|c| c.as_text())
                            .unwrap_or("")
                            .to_string();
                        let name = row
                            .get(1)
                            .and_then(|c| c.as_text())
                            .unwrap_or("")
                            .to_string();
                        let rtype = row
                            .get(2)
                            .and_then(|c| c.as_text())
                            .unwrap_or("FUNCTION")
                            .to_string();
                        if !db.is_empty() && !name.is_empty() {
                            routines.push((db, name, rtype));
                        }
                    }
                }
            }

            let mut triggers: Vec<(String, String, String)> = Vec::new();
            if caps.has_routines_and_triggers {
                let triggers_sql = "SELECT TRIGGER_SCHEMA, TRIGGER_NAME, EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS \
                                    WHERE TRIGGER_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') \
                                    ORDER BY TRIGGER_SCHEMA, TRIGGER_NAME;";
                if let Ok(res) = self.execute_query(triggers_sql).await {
                    for row in res.rows {
                        let db = row
                            .first()
                            .and_then(|c| c.as_text())
                            .unwrap_or("")
                            .to_string();
                        let name = row
                            .get(1)
                            .and_then(|c| c.as_text())
                            .unwrap_or("")
                            .to_string();
                        let tbl = row
                            .get(2)
                            .and_then(|c| c.as_text())
                            .unwrap_or("")
                            .to_string();
                        if !db.is_empty() && !name.is_empty() {
                            triggers.push((db, name, tbl));
                        }
                    }
                }
            }

            return Ok(build_mysql_server_schema_tree(
                &databases, &tables, &routines, &triggers,
            ));
        }

        let sql = "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_type, table_name;";
        let query_res = self.execute_query(sql).await?;

        let mut children = Vec::new();
        for row in query_res.rows {
            let table_name = row
                .first()
                .and_then(|c| c.as_text())
                .unwrap_or("")
                .to_string();
            let table_type = row.get(1).and_then(|c| c.as_text()).unwrap_or("BASE TABLE");

            let node_type = if table_type.contains("VIEW") {
                SchemaNodeType::View
            } else {
                SchemaNodeType::Table
            };

            let node = SchemaNode::new(table_name, node_type).with_schema(&self.database_name);
            children.push(node);
        }

        if caps.has_routines_and_triggers {
            // Fetch routines (functions & procedures)
            let routine_sql = "SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_TYPE, ROUTINE_NAME;";
            if let Ok(routine_res) = self.execute_query(routine_sql).await {
                for row in routine_res.rows {
                    let routine_name = row
                        .first()
                        .and_then(|c| c.as_text())
                        .unwrap_or("")
                        .to_string();
                    let r_type = row.get(1).and_then(|c| c.as_text()).unwrap_or("FUNCTION");
                    let node_type = if r_type.contains("PROCEDURE") {
                        SchemaNodeType::Procedure
                    } else {
                        SchemaNodeType::Function
                    };
                    let node =
                        SchemaNode::new(routine_name, node_type).with_schema(&self.database_name);
                    children.push(node);
                }
            }

            // Fetch triggers
            let trigger_sql = "SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY TRIGGER_NAME;";
            if let Ok(trigger_res) = self.execute_query(trigger_sql).await {
                for row in trigger_res.rows {
                    let trigger_name = row
                        .first()
                        .and_then(|c| c.as_text())
                        .unwrap_or("")
                        .to_string();
                    let tbl_name = row
                        .get(1)
                        .and_then(|c| c.as_text())
                        .unwrap_or("")
                        .to_string();
                    let mut node = SchemaNode::new(trigger_name, SchemaNodeType::Trigger)
                        .with_schema(&self.database_name);
                    if !tbl_name.is_empty() {
                        node = node.with_meta("table_name", tbl_name);
                    }
                    children.push(node);
                }
            }
        }

        let root =
            SchemaNode::new(&self.database_name, SchemaNodeType::Database).with_children(children);
        Ok(vec![root])
    }

    async fn commit(&self) -> Result<(), AppError> {
        self.execute_query("COMMIT;").await?;
        Ok(())
    }

    async fn rollback(&self) -> Result<(), AppError> {
        self.execute_query("ROLLBACK;").await?;
        Ok(())
    }

    async fn cancel(&self) -> Result<(), AppError> {
        let cid = self.connection_id.load(Ordering::SeqCst);
        if cid > 0 {
            let opts = self.connect_options.lock().await.clone();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                if let Ok(mut cancel_conn) = sqlx::MySqlConnection::connect_with(&opts).await {
                    let kill_sql = format!("KILL QUERY {};", cid);
                    let _ = sqlx::query(sqlx::AssertSqlSafe(kill_sql))
                        .execute(&mut cancel_conn)
                        .await;
                }
            })
            .await;
        }
        Ok(())
    }

    async fn set_autocommit(&self, enabled: bool) -> Result<(), AppError> {
        let sql = if enabled {
            "SET autocommit = 1;"
        } else {
            "SET autocommit = 0;"
        };
        let mut conn = self.conn.lock().await;
        sqlx::query(sql).execute(&mut *conn).await?;
        self.in_manual_tx.store(!enabled, Ordering::SeqCst);
        Ok(())
    }

    async fn execute_bulk_sql(&self, sql: &str) -> Result<u64, AppError> {
        if self.config.read_only.unwrap_or(false) {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        let mut conn = self.conn.lock().await;
        let res = sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&mut *conn)
            .await?;
        Ok(res.rows_affected())
    }

    fn is_read_only(&self) -> bool {
        self.config.read_only.unwrap_or(false)
    }

    fn default_database(&self) -> Option<&str> {
        Some(self.config.database.as_str()).filter(|s| !s.trim().is_empty())
    }

    fn driver_type(&self) -> Option<crate::models::DatabaseDriver> {
        Some(self.config.driver)
    }

    fn server_profile(&self) -> Option<ServerProfile> {
        Some(self.server_profile.clone())
    }

    fn reconnect_count(&self) -> u64 {
        self.reconnect_count.load(Ordering::SeqCst)
    }

    fn is_in_transaction(&self) -> Option<bool> {
        Some(self.in_manual_tx.load(Ordering::SeqCst) || self.in_explicit_tx.load(Ordering::SeqCst))
    }

    async fn get_object_ddl(
        &self,
        schema: Option<&str>,
        name: &str,
        object_type: &str,
    ) -> Result<String, AppError> {
        let query = build_mysql_show_create_query(schema, name, object_type);

        let res = self.execute_query(&query).await?;
        if let Some(ddl) = extract_mysql_show_create_ddl(&res, object_type) {
            return Ok(ddl);
        }
        Err(AppError::NotFound(format!(
            "Could not generate DDL for '{}'",
            name
        )))
    }

    async fn get_routine_parameters(
        &self,
        schema: Option<&str>,
        name: &str,
        routine_type: &str,
        _identity_args: Option<&str>,
    ) -> Result<Vec<RoutineParameter>, AppError> {
        let active_db = self.active_database.lock().await.clone();
        let effective_schema = schema
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                active_db
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                let d = self.database_name.trim();
                if d.is_empty() {
                    None
                } else {
                    Some(d)
                }
            });
        let sql = build_mysql_routine_parameters_sql(effective_schema, name, routine_type);
        let res = self.execute_query(&sql).await?;
        let mut params = Vec::with_capacity(res.rows.len());
        for (i, row) in res.rows.into_iter().enumerate() {
            let param_name = row
                .first()
                .and_then(|c| c.as_text())
                .unwrap_or("")
                .to_string();
            let data_type = row
                .get(1)
                .and_then(|c| c.as_text())
                .unwrap_or("varchar(255)")
                .to_string();
            let mode = row
                .get(2)
                .and_then(|c| c.as_text())
                .unwrap_or("IN")
                .to_ascii_uppercase();
            let ordinal_position = row
                .get(3)
                .and_then(|c| c.as_i64())
                .map(|v| v as i32)
                .unwrap_or((i + 1) as i32);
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

pub(crate) fn build_mysql_routine_parameters_sql(
    schema: Option<&str>,
    name: &str,
    routine_type: &str,
) -> String {
    let safe_name = name.replace('\'', "''");
    let rtype = if routine_type.eq_ignore_ascii_case("function") {
        "FUNCTION"
    } else {
        "PROCEDURE"
    };
    let schema_clause = match schema.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => format!("SPECIFIC_SCHEMA = '{}'", s.replace('\'', "''")),
        None => "SPECIFIC_SCHEMA = DATABASE()".to_string(),
    };
    format!(
        "SELECT PARAMETER_NAME, DTD_IDENTIFIER, PARAMETER_MODE, ORDINAL_POSITION \
         FROM information_schema.PARAMETERS \
         WHERE {} \
           AND SPECIFIC_NAME = '{}' \
           AND ROUTINE_TYPE = '{}' \
           AND ORDINAL_POSITION > 0 \
         ORDER BY ORDINAL_POSITION;",
        schema_clause, safe_name, rtype
    )
}

pub(crate) fn build_mysql_show_create_query(
    schema: Option<&str>,
    name: &str,
    object_type: &str,
) -> String {
    let safe_name = name.replace('`', "``");
    let qualified = match schema.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => format!("`{}`.`{}`", s.replace('`', "``"), safe_name),
        None => format!("`{}`", safe_name),
    };
    let lower_type = object_type.to_lowercase();

    if lower_type.contains("procedure") {
        format!("SHOW CREATE PROCEDURE {};", qualified)
    } else if lower_type.contains("function") {
        format!("SHOW CREATE FUNCTION {};", qualified)
    } else if lower_type.contains("trigger") {
        format!("SHOW CREATE TRIGGER {};", qualified)
    } else if lower_type.contains("view") {
        format!("SHOW CREATE VIEW {};", qualified)
    } else {
        format!("SHOW CREATE TABLE {};", qualified)
    }
}

pub(crate) fn parse_mysql_show_full_columns(res: &QueryResult) -> Vec<(ColumnMeta, (bool, bool))> {
    let col_idx = |target: &str, fallback: usize| -> usize {
        res.columns
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case(target))
            .unwrap_or(fallback)
    };
    let field_i = col_idx("Field", 0);
    let type_i = col_idx("Type", 1);
    let null_i = col_idx("Null", 3);
    let key_i = col_idx("Key", 4);
    let extra_i = col_idx("Extra", 6);

    res.rows
        .iter()
        .filter_map(|row| {
            let name = row.get(field_i)?.as_text()?.to_string();
            let dtype = row
                .get(type_i)
                .and_then(|c| c.as_text())
                .unwrap_or("VARCHAR")
                .to_string();
            let nullable = row
                .get(null_i)
                .and_then(|c| c.as_text())
                .map(|s| s.eq_ignore_ascii_case("YES"))
                .unwrap_or(true);
            let is_pk = row
                .get(key_i)
                .and_then(|c| c.as_text())
                .map(|s| s.eq_ignore_ascii_case("PRI"))
                .unwrap_or(false);
            let is_auto = row
                .get(extra_i)
                .and_then(|c| c.as_text())
                .map(|s| s.to_ascii_lowercase().contains("auto_increment"))
                .unwrap_or(false);
            Some((ColumnMeta::new(name, dtype, nullable), (is_pk, is_auto)))
        })
        .collect()
}

pub(crate) fn build_mysql_server_schema_tree(
    databases: &[String],
    tables: &[(String, String, String)],
    routines: &[(String, String, String)],
    triggers: &[(String, String, String)],
) -> Vec<SchemaNode> {
    const SYSTEM_DBS: &[&str] = &["information_schema", "mysql", "performance_schema", "sys"];

    let mut db_children: std::collections::BTreeMap<String, Vec<SchemaNode>> =
        std::collections::BTreeMap::new();

    let user_dbs: Vec<&String> = databases
        .iter()
        .filter(|db| !SYSTEM_DBS.iter().any(|sys| db.eq_ignore_ascii_case(sys)))
        .collect();

    let visible_dbs: Vec<&String> = if user_dbs.is_empty() {
        databases.iter().collect()
    } else {
        user_dbs
    };

    for db in visible_dbs {
        db_children.entry(db.clone()).or_default();
    }

    for (db, name, table_type) in tables {
        if let Some(children) = db_children.get_mut(db) {
            let node_type = if table_type.to_ascii_uppercase().contains("VIEW") {
                SchemaNodeType::View
            } else {
                SchemaNodeType::Table
            };
            children.push(SchemaNode::new(name, node_type).with_schema(db));
        }
    }

    for (db, name, routine_type) in routines {
        if let Some(children) = db_children.get_mut(db) {
            let node_type = if routine_type.to_ascii_uppercase().contains("PROCEDURE") {
                SchemaNodeType::Procedure
            } else {
                SchemaNodeType::Function
            };
            children.push(SchemaNode::new(name, node_type).with_schema(db));
        }
    }

    for (db, name, tbl_name) in triggers {
        if let Some(children) = db_children.get_mut(db) {
            let mut node = SchemaNode::new(name, SchemaNodeType::Trigger).with_schema(db);
            if !tbl_name.is_empty() {
                node = node.with_meta("table_name", tbl_name);
            }
            children.push(node);
        }
    }

    db_children
        .into_iter()
        .map(|(db_name, children)| {
            SchemaNode::new(db_name, SchemaNodeType::Database).with_children(children)
        })
        .collect()
}

impl Drop for MySqlConnection {
    fn drop(&mut self) {
        if let Some(ref mut pwd) = self.password {
            pwd.zeroize();
        }
    }
}

pub(crate) fn resolve_mysql_ssl_mode(mode: Option<&str>) -> sqlx::mysql::MySqlSslMode {
    match mode.map(|s| s.to_lowercase()).as_deref() {
        Some("disable") | Some("disabled") => sqlx::mysql::MySqlSslMode::Disabled,
        Some("preferred") | Some("prefer") => sqlx::mysql::MySqlSslMode::Preferred,
        _ => sqlx::mysql::MySqlSslMode::Required,
    }
}

#[cfg(test)]
#[path = "mysql_test.rs"]
mod tests;
