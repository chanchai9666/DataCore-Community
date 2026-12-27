use async_trait::async_trait;
use base64::Engine;
use futures::TryStreamExt;
use sqlx::{Column, Connection, Either, Row, TypeInfo, ValueRef};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;
use zeroize::{Zeroize, Zeroizing};

use crate::drivers::capabilities::{
    map_legacy_connection_error, resolve_server_profile, ServerCapabilities, ServerProfile,
};
use crate::drivers::traits::{
    build_safe_where_clause, Chunk, DatabaseConnection, RoutineParameter, SchemaNode,
    SchemaNodeType, StreamOutcome,
};
use crate::error::AppError;
use crate::models::connection::ConnectionConfig;
use crate::models::query::{CellValue, ColumnMeta, QueryResult};

pub struct PostgresConnection {
    conn: Arc<Mutex<sqlx::PgConnection>>,
    database_name: String,
    config: ConnectionConfig,
    password: Option<Zeroizing<String>>,
    connect_options: Arc<Mutex<sqlx::postgres::PgConnectOptions>>,
    backend_pid: Arc<AtomicI32>,
    in_manual_tx: Arc<AtomicBool>,
    in_explicit_tx: Arc<AtomicBool>,
    reconnect_count: Arc<AtomicU64>,
    pk_meta_cache: crate::drivers::PkMetaCache,
    server_profile: ServerProfile,
}

impl PostgresConnection {
    async fn establish_raw(
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<
        (
            sqlx::PgConnection,
            sqlx::postgres::PgConnectOptions,
            i32,
            ServerProfile,
        ),
        AppError,
    > {
        let timeout_secs = config.timeout_seconds.unwrap_or(15).max(1) as u64;
        let target_host = config.host.as_deref().unwrap_or("localhost");
        let target_port = config.port.unwrap_or(5432);

        let mut options = sqlx::postgres::PgConnectOptions::new()
            .host(target_host)
            .port(target_port)
            .database(&config.database)
            .statement_cache_capacity(0);

        if let Some(user) = &config.user {
            options = options.username(user);
        }
        if let Some(pwd) = password {
            options = options.password(pwd);
        }

        options = options.ssl_mode(resolve_pg_ssl_mode(config.ssl_mode.as_deref()));

        let connect_fut = sqlx::PgConnection::connect_with(&options);
        let mut conn =
            match tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), connect_fut)
                .await
            {
                Ok(Ok(c)) => c,
                Ok(Err(e)) => {
                    let msg = e.to_string();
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
            };
        let backend_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid();")
            .fetch_one(&mut conn)
            .await
            .unwrap_or(0);

        let probed_raw: Option<String> = sqlx::query_scalar("SHOW server_version;")
            .fetch_one(&mut conn)
            .await
            .ok();
        let server_profile = resolve_server_profile(
            config.driver,
            config.compatibility_preset.as_deref(),
            probed_raw.as_deref(),
            None,
        );

        if config.read_only.unwrap_or(false) {
            sqlx::query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;")
                .execute(&mut conn)
                .await?;
        }

        Ok((conn, options, backend_pid, server_profile))
    }

    pub async fn connect(
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<Self, AppError> {
        let (conn, options, backend_pid, server_profile) =
            Self::establish_raw(config, password).await?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            database_name: config.database.clone(),
            config: config.clone(),
            password: password.map(|s| Zeroizing::new(s.to_string())),
            connect_options: Arc::new(Mutex::new(options)),
            backend_pid: Arc::new(AtomicI32::new(backend_pid)),
            in_manual_tx: Arc::new(AtomicBool::new(false)),
            in_explicit_tx: Arc::new(AtomicBool::new(false)),
            reconnect_count: Arc::new(AtomicU64::new(0)),
            pk_meta_cache: Arc::new(Mutex::new(HashMap::new())),
            server_profile,
        })
    }

    async fn run_raw_sql(
        conn: &mut sqlx::PgConnection,
        sql: &str,
        start: std::time::Instant,
    ) -> Result<QueryResult, sqlx::Error> {
        let mut stream = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).fetch_many(&mut *conn);
        let mut columns = Vec::new();
        let mut rows_out = Vec::new();
        let mut rows_affected = None;

        while let Some(item) = stream.try_next().await? {
            match item {
                Either::Left(result) => {
                    rows_affected = Some(result.rows_affected());
                }
                Either::Right(row) => {
                    if columns.is_empty() {
                        columns = row
                            .columns()
                            .iter()
                            .map(|col| ColumnMeta::new(col.name(), col.type_info().name(), true))
                            .collect();
                    }
                    let col_len = row.columns().len();
                    let mut row_values = Vec::with_capacity(col_len);
                    for i in 0..col_len {
                        row_values.push(decode_pg_cell(&row, i));
                    }
                    rows_out.push(row_values);
                }
            }
        }

        drop(stream);
        if columns.is_empty() && rows_out.is_empty() {
            let analyzed =
                crate::drivers::AnalyzedSql::analyze(sql, crate::drivers::SqlDialect::Postgres);
            if analyzed.statement_count == 1 && !analyzed.is_write {
                use sqlx::{Executor, SqlSafeStr, Statement};
                if let Ok(stmt) = (&mut *conn)
                    .prepare(sqlx::AssertSqlSafe(sql).into_sql_str())
                    .await
                {
                    columns = stmt
                        .columns()
                        .iter()
                        .map(|col| ColumnMeta::new(col.name(), col.type_info().name(), true))
                        .collect();
                }
            }
        }
        let elapsed = start.elapsed().as_millis() as u64;
        Ok(QueryResult::new(columns, rows_out, elapsed, rows_affected))
    }

    async fn stream_raw_sql(
        conn: &mut sqlx::PgConnection,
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
                        row_values.push(decode_pg_cell(&row, i));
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

/// Decodes a PostgreSQL binary `NUMERIC` payload (`numeric_send` wire format) into an exact decimal string.
/// Format: `ndigits: u16, weight: i16, sign: u16, dscale: u16`, followed by `ndigits` base-10000 `u16` digits.
pub(crate) fn decode_pg_numeric_binary(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 8 {
        return None;
    }
    let ndigits = u16::from_be_bytes([bytes[0], bytes[1]]) as usize;
    let weight = i16::from_be_bytes([bytes[2], bytes[3]]) as i32;
    let sign = u16::from_be_bytes([bytes[4], bytes[5]]);
    let dscale = u16::from_be_bytes([bytes[6], bytes[7]]) as usize;

    match sign {
        0xC000 => return Some("NaN".to_string()),
        0xD000 => return Some("Infinity".to_string()),
        0xF000 => return Some("-Infinity".to_string()),
        0x0000 | 0x4000 => {}
        _ => return None,
    }

    if bytes.len() < 8 + ndigits * 2 {
        return None;
    }

    let mut digits = Vec::with_capacity(ndigits);
    for idx in 0..ndigits {
        let offset = 8 + idx * 2;
        let d = u16::from_be_bytes([bytes[offset], bytes[offset + 1]]);
        if d > 9999 {
            return None;
        }
        digits.push(d);
    }

    let mut out = String::new();
    if sign == 0x4000 && !digits.is_empty() {
        out.push('-');
    }

    if digits.is_empty() {
        out.push('0');
        if dscale > 0 {
            out.push('.');
            for _ in 0..dscale {
                out.push('0');
            }
        }
        return Some(out);
    }

    // Integer part: base-10000 groups from index 0 up to weight (inclusive)
    if weight < 0 {
        out.push('0');
    } else {
        let int_groups = (weight as usize) + 1;
        let mut started = false;
        for g in 0..int_groups {
            let val = digits.get(g).copied().unwrap_or(0);
            if !started {
                if val > 0 || g == int_groups - 1 {
                    out.push_str(&val.to_string());
                    started = true;
                }
            } else {
                out.push_str(&format!("{:04}", val));
            }
        }
    }

    // Fractional part: `dscale` decimal digits after decimal point
    if dscale > 0 {
        out.push('.');
        let mut frac = String::with_capacity(dscale + 4);
        let leading_zero_groups = if weight < -1 {
            (-weight - 1) as usize
        } else {
            0
        };
        for _ in 0..leading_zero_groups {
            if frac.len() >= dscale {
                break;
            }
            frac.push_str("0000");
        }
        let first_frac_idx = if weight >= 0 {
            (weight as usize) + 1
        } else {
            0
        };
        for &d in digits.iter().skip(first_frac_idx) {
            if frac.len() >= dscale {
                break;
            }
            frac.push_str(&format!("{:04}", d));
        }
        while frac.len() < dscale {
            frac.push('0');
        }
        out.push_str(&frac[..dscale]);
    }

    Some(out)
}

fn decode_pg_cell(row: &sqlx::postgres::PgRow, index: usize) -> CellValue {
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
        "BOOL" => row
            .try_get::<bool, _>(index)
            .map(CellValue::Boolean)
            .unwrap_or(CellValue::Null),
        "INT2" => row
            .try_get::<i16, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .unwrap_or(CellValue::Null),
        "INT4" => row
            .try_get::<i32, _>(index)
            .map(|v| CellValue::Integer(v as i64))
            .unwrap_or(CellValue::Null),
        "INT8" => row
            .try_get::<i64, _>(index)
            .map(CellValue::Integer)
            .unwrap_or(CellValue::Null),
        "FLOAT4" => row
            .try_get::<f32, _>(index)
            .map(|v| CellValue::Float(v as f64))
            .unwrap_or(CellValue::Null),
        "FLOAT8" => row
            .try_get::<f64, _>(index)
            .map(CellValue::Float)
            .unwrap_or(CellValue::Null),
        "NUMERIC" | "DECIMAL" => {
            match raw.format() {
                sqlx::postgres::PgValueFormat::Text => {
                    if let Ok(s) = raw.as_str() {
                        return CellValue::Text(s.to_string());
                    }
                }
                sqlx::postgres::PgValueFormat::Binary => {
                    if let Ok(bytes) = raw.as_bytes() {
                        if let Some(decoded) = decode_pg_numeric_binary(bytes) {
                            return CellValue::Text(decoded);
                        }
                    }
                }
            }
            if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(f) = row.try_get::<f64, _>(index) {
                CellValue::Float(f)
            } else {
                CellValue::Null
            }
        }
        "JSON" | "JSONB" => row
            .try_get::<serde_json::Value, _>(index)
            .map(CellValue::Json)
            .unwrap_or(CellValue::Null),
        "BYTEA" => row
            .try_get::<Vec<u8>, _>(index)
            .map(|b| CellValue::Bytes(base64::engine::general_purpose::STANDARD.encode(b)))
            .unwrap_or(CellValue::Null),
        "UUID" => {
            if let Ok(u) = row.try_get::<uuid::Uuid, _>(index) {
                CellValue::Text(u.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else {
                CellValue::Null
            }
        }
        "TIMESTAMPTZ" => {
            if let Ok(dt) = row.try_get::<chrono::DateTime<chrono::Utc>, _>(index) {
                CellValue::Text(dt.to_rfc3339())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else {
                CellValue::Null
            }
        }
        "TIMESTAMP" => {
            if let Ok(dt) = row.try_get::<chrono::NaiveDateTime, _>(index) {
                CellValue::Text(dt.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else {
                CellValue::Null
            }
        }
        "DATE" => {
            if let Ok(d) = row.try_get::<chrono::NaiveDate, _>(index) {
                CellValue::Text(d.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else {
                CellValue::Null
            }
        }
        "TIME" => {
            if let Ok(t) = row.try_get::<chrono::NaiveTime, _>(index) {
                CellValue::Text(t.to_string())
            } else if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else {
                CellValue::Null
            }
        }
        "VARCHAR" | "CHAR" | "TEXT" | "NAME" | "BPCHAR" => row
            .try_get::<String, _>(index)
            .map(CellValue::Text)
            .unwrap_or(CellValue::Null),
        _ => {
            if let Ok(s) = row.try_get::<String, _>(index) {
                CellValue::Text(s)
            } else if let Ok(n) = row.try_get::<i64, _>(index) {
                CellValue::Integer(n)
            } else if let Ok(f) = row.try_get::<f64, _>(index) {
                CellValue::Float(f)
            } else if let Ok(b) = row.try_get::<bool, _>(index) {
                CellValue::Boolean(b)
            } else if raw.format() == sqlx::postgres::PgValueFormat::Text {
                raw.as_str()
                    .map(|s| CellValue::Text(s.to_string()))
                    .unwrap_or_else(|_| CellValue::Text(format!("<unsupported: {}>", type_name)))
            } else {
                CellValue::Text(format!("<unsupported: {}>", type_name))
            }
        }
    }
}

#[async_trait]
impl DatabaseConnection for PostgresConnection {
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
                crate::drivers::SqlDialect::Postgres,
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
                    crate::drivers::AnalyzedSql::analyze(sql, crate::drivers::SqlDialect::Postgres);
                if let Some(next_tx) = analyzed.tx_transition {
                    self.in_explicit_tx.store(next_tx, Ordering::SeqCst);
                }
                if analyzed.is_ddl_or_session_change {
                    self.pk_meta_cache.lock().await.clear();
                }
                Ok(res)
            }
            Err(err) => {
                let auto_reconnect = self.config.auto_reconnect.unwrap_or(true);
                let is_disconnect = crate::drivers::is_sqlx_disconnect_error(&err);
                if crate::drivers::should_retry_after_disconnect(
                    crate::drivers::SqlDialect::Postgres,
                    auto_reconnect,
                    was_in_tx,
                    is_disconnect,
                    sql,
                ) {
                    if let Ok((new_conn, new_opts, new_pid, _)) = Self::establish_raw(
                        &self.config,
                        self.password.as_ref().map(|s| s.as_str()),
                    )
                    .await
                    {
                        *conn = new_conn;
                        *self.connect_options.lock().await = new_opts;
                        self.backend_pid.store(new_pid, Ordering::SeqCst);
                        self.reconnect_count.fetch_add(1, Ordering::SeqCst);
                        let retry =
                            Self::run_raw_sql(&mut conn, sql, std::time::Instant::now()).await;
                        if retry.is_ok() {
                            if let Some(next_tx) = crate::drivers::sql_transaction_transition(
                                sql,
                                crate::drivers::SqlDialect::Postgres,
                            ) {
                                self.in_explicit_tx.store(next_tx, Ordering::SeqCst);
                            }
                        }
                        return retry.map_err(AppError::from);
                    }
                }
                if is_disconnect {
                    // Connection lost; server aborted any active transaction. Never retry DML.
                    return Err(handle_pg_disconnect_tx_state(
                        &self.in_manual_tx,
                        &self.in_explicit_tx,
                        err,
                    ));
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
                crate::drivers::SqlDialect::Postgres,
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
                    if let Ok((new_conn, new_opts, new_pid, _)) = Self::establish_raw(
                        &self.config,
                        self.password.as_ref().map(|s| s.as_str()),
                    )
                    .await
                    {
                        *conn = new_conn;
                        *self.connect_options.lock().await = new_opts;
                        self.backend_pid.store(new_pid, Ordering::SeqCst);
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
                    return Err(handle_pg_disconnect_tx_state(
                        &self.in_manual_tx,
                        &self.in_explicit_tx,
                        err,
                    ));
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
        let escaped_table = table.replace('"', "\"\"");
        let from_clause = if let Some(sch) = schema {
            let escaped_schema = sch.replace('"', "\"\"");
            format!("\"{}\".\"{}\"", escaped_schema, escaped_table)
        } else {
            format!("\"{}\"", escaped_table)
        };

        let where_clause = build_safe_where_clause(filter, "postgres")?;
        let order_clause = crate::drivers::traits::build_order_by_clause(sort_rules, "postgres");

        let (total_count, is_approx) = if skip_count {
            (None, false)
        } else {
            let mut is_approx = false;
            let approx_count = if where_clause.is_empty() {
                let sch = schema.unwrap_or("public").replace('\'', "''");
                let tbl = table.replace('\'', "''");
                let approx_sql = format!(
                    "SELECT c.reltuples::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '{}' AND c.relname = '{}';",
                    sch, tbl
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

        let sql = format!(
            "SELECT * FROM {}{}{} LIMIT {} OFFSET {};",
            from_clause, where_clause, order_clause, limit, offset
        );
        let mut res = self.execute_query(&sql).await?;
        super::reconcile_page_row_count(&mut res, total_count, is_approx, limit, offset);
        if res.columns.is_empty() {
            let sch = schema.unwrap_or("public");
            let col_sql = format!(
                "SELECT a.attname AS column_name, \
                        pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type, \
                        (NOT a.attnotnull) AS is_nullable \
                 FROM pg_catalog.pg_attribute a \
                 JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
                 JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = '{}' AND c.relname = '{}' \
                   AND a.attnum > 0 AND NOT a.attisdropped \
                 ORDER BY a.attnum;",
                sch.replace('\'', "''"),
                table.replace('\'', "''")
            );
            if let Ok(col_res) = self.execute_query(&col_sql).await {
                res.columns = col_res
                    .rows
                    .into_iter()
                    .filter_map(|r| {
                        let name = r.first()?.as_text()?.to_string();
                        let dtype = r.get(1)?.as_text()?.to_string();
                        let nullable = matches!(r.get(2), Some(CellValue::Boolean(true)));
                        Some(ColumnMeta::new(name, dtype, nullable))
                    })
                    .collect();
            }
        }

        if !res.columns.is_empty() {
            let sch = schema.unwrap_or("public");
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
                let meta_sql = format!(
                    "SELECT a.attname AS column_name, \
                            COALESCE(i.indisprimary, false) AS is_pk, \
                            (a.attidentity IN ('a', 'd') OR COALESCE(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid), '') LIKE 'nextval(%') AS is_auto \
                     FROM pg_catalog.pg_attribute a \
                     JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
                     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
                     LEFT JOIN pg_catalog.pg_index i ON i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey) \
                     LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum \
                     WHERE n.nspname = '{}' AND c.relname = '{}' \
                       AND a.attnum > 0 AND NOT a.attisdropped;",
                    sch.replace('\'', "''"),
                    table.replace('\'', "''")
                );
                let mut fetched: std::collections::HashMap<String, (bool, bool)> =
                    std::collections::HashMap::new();
                if let Ok(meta_res) = self.execute_query(&meta_sql).await {
                    for r in &meta_res.rows {
                        if let Some(CellValue::Text(name)) = r.first() {
                            let is_pk = matches!(r.get(1), Some(CellValue::Boolean(true)));
                            let is_auto = matches!(r.get(2), Some(CellValue::Boolean(true)));
                            fetched.insert(name.clone(), (is_pk, is_auto));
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
        let mut schema_map: HashMap<String, Vec<SchemaNode>> = HashMap::new();
        schema_map.entry("public".to_string()).or_default();

        let objects_sql = build_postgres_schema_tree_sql(&self.server_profile.capabilities);
        let query_res = self.execute_query(&objects_sql).await?;

        for row in query_res.rows {
            let schema_name = row
                .first()
                .and_then(|c| c.as_text())
                .unwrap_or("public")
                .to_string();
            let obj_name = row
                .get(1)
                .and_then(|c| c.as_text())
                .unwrap_or("")
                .to_string();
            let obj_type = row.get(2).and_then(|c| c.as_text()).unwrap_or("table");
            let table_name = row.get(3).and_then(|c| c.as_text()).unwrap_or("");

            if obj_type == "schema" {
                schema_map.entry(schema_name).or_default();
                continue;
            }

            let node_type = match obj_type {
                "view" => SchemaNodeType::View,
                "materialized_view" => SchemaNodeType::MaterializedView,
                "sequence" => SchemaNodeType::Sequence,
                "procedure" => SchemaNodeType::Procedure,
                "function" => SchemaNodeType::Function,
                "trigger" => SchemaNodeType::Trigger,
                _ => SchemaNodeType::Table,
            };

            let mut node = SchemaNode::new(obj_name, node_type).with_schema(&schema_name);
            if node_type == SchemaNodeType::Trigger && !table_name.is_empty() {
                node = node.with_meta("table_name", table_name.to_string());
            } else if matches!(
                node_type,
                SchemaNodeType::Procedure | SchemaNodeType::Function
            ) && !table_name.is_empty()
            {
                node = node.with_meta("identity_args", table_name.to_string());
            }
            schema_map.entry(schema_name).or_default().push(node);
        }

        let mut schema_nodes = Vec::new();
        for (schema_name, tables) in schema_map {
            let node = SchemaNode::new(schema_name, SchemaNodeType::Schema).with_children(tables);
            schema_nodes.push(node);
        }

        schema_nodes.sort_by(|a, b| {
            if a.name == "public" {
                return std::cmp::Ordering::Less;
            }
            if b.name == "public" {
                return std::cmp::Ordering::Greater;
            }
            let is_system = |name: &str| {
                matches!(
                    name,
                    "auth"
                        | "extensions"
                        | "graphql"
                        | "graphql_public"
                        | "net"
                        | "pgbouncer"
                        | "realtime"
                        | "storage"
                        | "vault"
                        | "supabase_functions"
                        | "supabase_migrations"
                        | "tiger"
                        | "tiger_data"
                        | "topology"
                ) || name.starts_with("pg_")
            };
            let a_sys = is_system(&a.name);
            let b_sys = is_system(&b.name);
            match (a_sys, b_sys) {
                (false, true) => std::cmp::Ordering::Less,
                (true, false) => std::cmp::Ordering::Greater,
                _ => a.name.cmp(&b.name),
            }
        });

        let root = SchemaNode::new(&self.database_name, SchemaNodeType::Database)
            .with_children(schema_nodes);

        // Discover additional accessible databases on the same server as lazy nodes
        // so users can browse multiple PostgreSQL databases in a single connection.
        let mut nodes = vec![root];
        let dbs_sql = "SELECT datname FROM pg_catalog.pg_database \
            WHERE datistemplate = false AND datallowconn = true \
            ORDER BY datname;";
        if let Ok(db_res) = self.execute_query(dbs_sql).await {
            for row in db_res.rows {
                let db_name = match row.first() {
                    Some(CellValue::Text(s)) => s.trim().to_string(),
                    _ => String::new(),
                };
                if !db_name.is_empty() && db_name != self.database_name {
                    nodes.push(
                        SchemaNode::new(&db_name, SchemaNodeType::Database)
                            .with_meta("lazy", "true"),
                    );
                }
            }
        }
        Ok(nodes)
    }

    async fn commit(&self) -> Result<(), AppError> {
        self.execute_query("COMMIT;").await?;
        if self.in_manual_tx.load(Ordering::SeqCst) {
            if let Err(err) = self.execute_query("BEGIN;").await {
                self.in_manual_tx.store(false, Ordering::SeqCst);
                return Err(err);
            }
        }
        Ok(())
    }

    async fn rollback(&self) -> Result<(), AppError> {
        self.execute_query("ROLLBACK;").await?;
        if self.in_manual_tx.load(Ordering::SeqCst) {
            if let Err(err) = self.execute_query("BEGIN;").await {
                self.in_manual_tx.store(false, Ordering::SeqCst);
                return Err(err);
            }
        }
        Ok(())
    }

    async fn cancel(&self) -> Result<(), AppError> {
        let pid = self.backend_pid.load(Ordering::SeqCst);
        if pid > 0 {
            let opts = self.connect_options.lock().await.clone();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                if let Ok(mut cancel_conn) = sqlx::PgConnection::connect_with(&opts).await {
                    let _ = sqlx::query("SELECT pg_cancel_backend($1);")
                        .bind(pid)
                        .execute(&mut cancel_conn)
                        .await;
                }
            })
            .await;
        }
        Ok(())
    }

    async fn set_autocommit(&self, enabled: bool) -> Result<(), AppError> {
        let in_manual = self.in_manual_tx.load(Ordering::SeqCst);
        let in_explicit = self.in_explicit_tx.load(Ordering::SeqCst);
        let plan = plan_pg_autocommit_transition(enabled, in_manual, in_explicit);
        if let Some(sql) = plan.sql {
            self.execute_query(sql).await?;
        }
        if plan.clear_explicit_tx {
            self.in_explicit_tx.store(false, Ordering::SeqCst);
        }
        self.in_manual_tx
            .store(plan.next_in_manual_tx, Ordering::SeqCst);
        Ok(())
    }

    fn driver_type(&self) -> Option<crate::models::DatabaseDriver> {
        Some(crate::models::DatabaseDriver::Postgres)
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
        let sch = schema.unwrap_or("public");
        let safe_sch = sch.replace('\'', "''");
        let safe_name = name.replace('\'', "''");
        let lower_type = object_type.to_lowercase();

        if lower_type.contains("view") {
            let sql = format!(
                "SELECT pg_get_viewdef(c.oid, true) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '{}' AND c.relname = '{}';",
                safe_sch, safe_name
            );
            let res = self.execute_query(&sql).await?;
            if let Some(row) = res.rows.into_iter().next() {
                if let Some(def) = row.first().and_then(|c| c.as_text()) {
                    return Ok(format!(
                        "CREATE OR REPLACE VIEW \"{}\".\"{}\" AS\n{}",
                        sch.replace('"', "\"\""),
                        name.replace('"', "\"\""),
                        def
                    ));
                }
            }
        } else if lower_type.contains("trigger") {
            let sql = format!(
                "SELECT pg_get_triggerdef(t.oid, true) FROM pg_trigger t JOIN pg_class c ON t.tgrelid = c.oid JOIN pg_namespace n ON c.relnamespace = n.oid WHERE n.nspname = '{}' AND t.tgname = '{}';",
                safe_sch, safe_name
            );
            let res = self.execute_query(&sql).await?;
            if let Some(row) = res.rows.into_iter().next() {
                if let Some(def) = row.first().and_then(|c| c.as_text()) {
                    return Ok(format!("{};", def));
                }
            }
        } else if lower_type.contains("function") || lower_type.contains("procedure") {
            let sql = build_pg_routine_ddl_sql(sch, name, None);
            let res = self.execute_query(&sql).await?;
            if let Some(row) = res.rows.into_iter().next() {
                if let Some(def) = row.first().and_then(|c| c.as_text()) {
                    return Ok(def.to_string());
                }
            }
        }

        // Default or Table fallback: query columns
        let ddl_sql = format!(
            "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = '{}' AND table_name = '{}' ORDER BY ordinal_position;",
            safe_sch, safe_name
        );
        let res = self.execute_query(&ddl_sql).await?;
        if res.rows.is_empty() {
            return Err(AppError::NotFound(format!(
                "Object '{}'.'{}' not found",
                sch, name
            )));
        }

        let mut lines = Vec::new();
        for r in res.rows {
            let col = r.first().and_then(|c| c.as_text()).unwrap_or("");
            let dtype = r.get(1).and_then(|c| c.as_text()).unwrap_or("");
            let nullable = r.get(2).and_then(|c| c.as_text()).unwrap_or("YES");
            let default_val = r.get(3).and_then(|c| c.as_text());
            let null_str = if nullable == "NO" { " NOT NULL" } else { "" };
            let def_str = default_val
                .map(|d| format!(" DEFAULT {}", d))
                .unwrap_or_default();
            lines.push(format!(
                "  {} {}{}{}",
                quote_pg_ident(col),
                dtype,
                null_str,
                def_str
            ));
        }

        Ok(format!(
            "CREATE TABLE {}.{} (\n{}\n);",
            quote_pg_ident(sch),
            quote_pg_ident(name),
            lines.join(",\n")
        ))
    }

    async fn get_object_ddl_with_identity(
        &self,
        schema: Option<&str>,
        name: &str,
        object_type: &str,
        identity_args: Option<&str>,
    ) -> Result<String, AppError> {
        let lower_type = object_type.to_lowercase();
        if (lower_type.contains("function") || lower_type.contains("procedure"))
            && identity_args.is_some()
        {
            let sch = schema.unwrap_or("public");
            let sql = build_pg_routine_ddl_sql(sch, name, identity_args);
            let res = self.execute_query(&sql).await?;
            if let Some(row) = res.rows.into_iter().next() {
                if let Some(def) = row.first().and_then(|c| c.as_text()) {
                    return Ok(def.to_string());
                }
            }
            return Err(AppError::NotFound(format!(
                "Routine '{}'.'{}'({}) not found",
                sch,
                name,
                identity_args.unwrap_or("")
            )));
        }
        self.get_object_ddl(schema, name, object_type).await
    }

    async fn get_routine_parameters(
        &self,
        schema: Option<&str>,
        name: &str,
        routine_type: &str,
        identity_args: Option<&str>,
    ) -> Result<Vec<RoutineParameter>, AppError> {
        let sch = schema.unwrap_or("public");
        let sql = build_pg_routine_parameters_sql(
            sch,
            name,
            routine_type,
            identity_args,
            self.server_profile.capabilities.has_pg_prokind,
        );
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
                .unwrap_or("text")
                .to_string();
            let mode = row
                .get(2)
                .and_then(|c| c.as_text())
                .unwrap_or("IN")
                .to_string();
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

    fn supports_native_copy(&self) -> bool {
        true
    }

    fn default_database(&self) -> Option<&str> {
        Some(self.config.database.as_str()).filter(|s| !s.trim().is_empty())
    }

    async fn copy_out_csv(
        &self,
        sql_or_table: &str,
        include_headers: bool,
        delimiter: char,
        tx: tokio::sync::mpsc::Sender<Vec<u8>>,
    ) -> Result<(), AppError> {
        validate_pg_copy_delimiter(delimiter)?;
        let trimmed = sql_or_table.trim().trim_end_matches(';').trim();
        let delim_escaped = delimiter.to_string().replace('\'', "''");
        let header_clause = if include_headers { ", HEADER" } else { "" };
        let is_query = trimmed.contains(' ')
            || trimmed.contains('(')
            || trimmed.contains('\n')
            || trimmed.contains('\t')
            || trimmed.contains('\r');
        let target = if is_query {
            crate::drivers::validate_postgres_copy_out_query(trimmed)?;
            format!("({}\n)", trimmed)
        } else {
            if trimmed.is_empty() || trimmed.contains('\0') {
                return Err(AppError::InvalidInput(
                    "Invalid table name for PostgreSQL COPY.".to_string(),
                ));
            }
            trimmed
                .split('.')
                .map(|p| format!("\"{}\"", p.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(".")
        };
        let copy_sql = format!(
            "COPY {} TO STDOUT WITH (FORMAT csv{}, DELIMITER '{}')",
            target, header_clause, delim_escaped
        );

        let mut guard = self.conn.lock().await;
        let mut stream = guard.copy_out_raw(&copy_sql).await?;
        while let Some(chunk) = stream.try_next().await? {
            if tx.send(chunk.to_vec()).await.is_err() {
                break;
            }
        }
        Ok(())
    }

    async fn copy_in_csv(
        &self,
        table: &str,
        columns: &[String],
        has_headers: bool,
        delimiter: char,
        rx: tokio::sync::mpsc::Receiver<Result<Vec<u8>, AppError>>,
    ) -> Result<u64, AppError> {
        let (schema, tbl) = match table.split_once('.') {
            Some((s, t)) => (Some(s), t),
            None => (None, table),
        };
        self.copy_in_csv_qualified(schema, tbl, columns, has_headers, delimiter, rx)
            .await
    }

    async fn copy_in_csv_qualified(
        &self,
        schema: Option<&str>,
        table: &str,
        columns: &[String],
        has_headers: bool,
        delimiter: char,
        mut rx: tokio::sync::mpsc::Receiver<Result<Vec<u8>, AppError>>,
    ) -> Result<u64, AppError> {
        if self.config.read_only.unwrap_or(false) {
            return Err(AppError::Database(
                "Connection is in read-only mode. Write operations are disabled.".to_string(),
            ));
        }
        validate_pg_copy_delimiter(delimiter)?;
        let quoted_table = match schema.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => format!("{}.{}", quote_pg_ident(s), quote_pg_ident(table)),
            None => quote_pg_ident(table),
        };
        let quoted_cols = columns
            .iter()
            .map(|c| quote_pg_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let delim_escaped = delimiter.to_string().replace('\'', "''");
        let header_clause = if has_headers { ", HEADER" } else { "" };
        let copy_sql = format!(
            "COPY {} ({}) FROM STDIN WITH (FORMAT csv{}, DELIMITER '{}')",
            quoted_table, quoted_cols, header_clause, delim_escaped
        );

        let mut guard = self.conn.lock().await;
        let mut copy_in = guard.copy_in_raw(&copy_sql).await?;
        while let Some(item) = rx.recv().await {
            match item {
                Ok(chunk) => {
                    copy_in.send(chunk).await?;
                }
                Err(err) => {
                    let _ = copy_in.abort(err.to_string()).await;
                    return Err(err);
                }
            }
        }
        let rows_affected = copy_in.finish().await?;
        Ok(rows_affected)
    }
}

impl Drop for PostgresConnection {
    fn drop(&mut self) {
        if let Some(ref mut pwd) = self.password {
            pwd.zeroize();
        }
    }
}

pub(crate) fn resolve_pg_ssl_mode(mode: Option<&str>) -> sqlx::postgres::PgSslMode {
    match mode.map(|s| s.to_lowercase()).as_deref() {
        Some("disable") => sqlx::postgres::PgSslMode::Disable,
        Some("allow") => sqlx::postgres::PgSslMode::Allow,
        Some("prefer") => sqlx::postgres::PgSslMode::Prefer,
        _ => sqlx::postgres::PgSslMode::Require,
    }
}

fn quote_pg_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

fn validate_pg_copy_delimiter(delimiter: char) -> Result<(), AppError> {
    if delimiter == '\n' || delimiter == '\r' || delimiter == '\0' {
        return Err(AppError::InvalidInput(
            "Invalid CSV delimiter for PostgreSQL COPY.".to_string(),
        ));
    }
    Ok(())
}

/// Resets both manual and explicit transaction flags when the server connection drops
/// so `commit()`, `rollback()`, and `set_autocommit(true)` never remain wedged on a dead socket.
fn handle_pg_disconnect_tx_state(
    in_manual_tx: &AtomicBool,
    in_explicit_tx: &AtomicBool,
    err: sqlx::Error,
) -> AppError {
    let lost_manual = in_manual_tx.swap(false, Ordering::SeqCst);
    let lost_explicit = in_explicit_tx.swap(false, Ordering::SeqCst);
    if lost_manual || lost_explicit {
        AppError::Database(format!(
            "Connection lost during active transaction; transaction was rolled back by the server and autocommit state was reset ({})",
            err
        ))
    } else {
        AppError::from(err)
    }
}

#[derive(Debug, PartialEq, Eq)]
struct PgAutocommitPlan {
    sql: Option<&'static str>,
    clear_explicit_tx: bool,
    next_in_manual_tx: bool,
}

fn plan_pg_autocommit_transition(
    enabled: bool,
    in_manual_tx: bool,
    in_explicit_tx: bool,
) -> PgAutocommitPlan {
    if enabled {
        PgAutocommitPlan {
            sql: if in_manual_tx || in_explicit_tx {
                Some("COMMIT;")
            } else {
                None
            },
            clear_explicit_tx: in_manual_tx || in_explicit_tx,
            next_in_manual_tx: false,
        }
    } else {
        PgAutocommitPlan {
            sql: if in_manual_tx || in_explicit_tx {
                None
            } else {
                Some("BEGIN;")
            },
            clear_explicit_tx: false,
            next_in_manual_tx: true,
        }
    }
}

pub(crate) fn build_pg_routine_ddl_sql(
    schema: &str,
    name: &str,
    identity_args: Option<&str>,
) -> String {
    let safe_sch = schema.replace('\'', "''");
    let safe_name = name.replace('\'', "''");
    let args_clause = match identity_args {
        Some(args) => format!(
            " AND pg_catalog.pg_get_function_identity_arguments(p.oid) = '{}'",
            args.trim().replace('\'', "''")
        ),
        None => String::new(),
    };
    format!(
        "SELECT pg_catalog.pg_get_functiondef(p.oid) \
         FROM pg_catalog.pg_proc p \
         JOIN pg_catalog.pg_namespace n ON p.pronamespace = n.oid \
         WHERE n.nspname = '{}' AND p.proname = '{}'{} \
         LIMIT 1;",
        safe_sch, safe_name, args_clause
    )
}

pub(crate) fn build_pg_routine_parameters_sql(
    schema: &str,
    name: &str,
    routine_type: &str,
    identity_args: Option<&str>,
    has_pg_prokind: bool,
) -> String {
    let safe_sch = schema.replace('\'', "''");
    let safe_name = name.replace('\'', "''");
    let kind_clause = if has_pg_prokind {
        if routine_type.eq_ignore_ascii_case("procedure") {
            " AND p.prokind = 'p'"
        } else if routine_type.eq_ignore_ascii_case("function") {
            " AND p.prokind = 'f'"
        } else {
            ""
        }
    } else {
        ""
    };
    let args_clause = match identity_args {
        Some(args) => format!(
            " AND pg_catalog.pg_get_function_identity_arguments(p.oid) = '{}'",
            args.trim().replace('\'', "''")
        ),
        None => String::new(),
    };
    format!(
        "WITH target AS ( \
             SELECT p.proargnames, p.proargmodes, COALESCE(p.proallargtypes, p.proargtypes::oid[]) AS arg_types \
             FROM pg_catalog.pg_proc p \
             JOIN pg_catalog.pg_namespace n ON p.pronamespace = n.oid \
             WHERE n.nspname = '{}' AND p.proname = '{}'{}{} \
             ORDER BY p.oid \
             LIMIT 1 \
         ), idx AS ( \
             SELECT generate_subscripts(arg_types, 1) AS pos, proargnames, proargmodes, arg_types \
             FROM target \
         ) \
         SELECT \
             COALESCE(NULLIF(proargnames[pos], ''), '$' || pos::text) AS param_name, \
             pg_catalog.format_type(arg_types[pos], NULL) AS data_type, \
             CASE COALESCE(proargmodes[pos], 'i') \
                 WHEN 'o' THEN 'OUT' \
                 WHEN 'b' THEN 'INOUT' \
                 WHEN 'v' THEN 'VARIADIC' \
                 ELSE 'IN' \
             END AS param_mode, \
             pos::int4 AS ordinal_position \
         FROM idx \
         WHERE COALESCE(proargmodes[pos], 'i') IN ('i', 'o', 'b', 'v') \
         ORDER BY pos;",
        safe_sch, safe_name, kind_clause, args_clause
    )
}

pub(crate) fn build_postgres_schema_tree_sql(caps: &ServerCapabilities) -> String {
    let relkinds = if caps.has_pg_partitioned_tables {
        "('r', 'p', 'v', 'm', 'f', 'S')"
    } else {
        "('r', 'v', 'm', 'f', 'S')"
    };
    let (proc_type_expr, proc_filter) = if caps.has_pg_prokind {
        (
            "CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END",
            "p.prokind IN ('f', 'p')",
        )
    } else {
        ("'function'", "NOT p.proisagg AND NOT p.proiswindow")
    };

    format!(
        "SELECT nspname AS schema_name, '' AS obj_name, 'schema' AS obj_type, '' AS table_name \
         FROM pg_catalog.pg_namespace \
         WHERE nspname NOT IN ('pg_catalog', 'information_schema') \
           AND nspname NOT LIKE 'pg_toast%' \
           AND nspname NOT LIKE 'pg_temp%' \
         UNION ALL \
         SELECT n.nspname AS schema_name, c.relname AS obj_name, \
             CASE c.relkind \
                 WHEN 'v' THEN 'view' \
                 WHEN 'm' THEN 'materialized_view' \
                 WHEN 'S' THEN 'sequence' \
                 ELSE 'table' \
             END AS obj_type, \
             '' AS table_name \
         FROM pg_catalog.pg_class c \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE c.relkind IN {relkinds} \
           AND n.nspname NOT IN ('pg_catalog', 'information_schema') \
           AND n.nspname NOT LIKE 'pg_toast%' \
           AND n.nspname NOT LIKE 'pg_temp%' \
         UNION ALL \
         SELECT n.nspname AS schema_name, p.proname AS obj_name, \
             {proc_type_expr} AS obj_type, \
             pg_catalog.pg_get_function_identity_arguments(p.oid) AS table_name \
         FROM pg_catalog.pg_proc p \
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
         WHERE {proc_filter} \
           AND n.nspname NOT IN ('pg_catalog', 'information_schema') \
           AND n.nspname NOT LIKE 'pg_toast%' \
           AND n.nspname NOT LIKE 'pg_temp%' \
         UNION ALL \
         SELECT n.nspname AS schema_name, t.tgname AS obj_name, \
             'trigger' AS obj_type, \
             c.relname AS table_name \
         FROM pg_catalog.pg_trigger t \
         JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE NOT t.tgisinternal \
           AND n.nspname NOT IN ('pg_catalog', 'information_schema') \
           AND n.nspname NOT LIKE 'pg_toast%' \
           AND n.nspname NOT LIKE 'pg_temp%' \
         ORDER BY schema_name, obj_type, obj_name;"
    )
}

#[cfg(test)]
#[path = "postgres_test.rs"]
mod tests;
