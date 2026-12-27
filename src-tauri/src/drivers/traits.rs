use crate::error::AppError;
use crate::models::query::{CellValue, ColumnMeta, QueryResult, TableFilterState};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct SortRule {
    pub column: String,
    pub direction: String,
}

/// Converts legacy single-column `(sort_col, sort_dir)` parameters into a `Vec<SortRule>`.
pub fn single_sort_rules(sort_col: Option<&str>, sort_dir: Option<&str>) -> Vec<SortRule> {
    match sort_col.map(str::trim).filter(|c| !c.is_empty()) {
        Some(col) => vec![SortRule {
            column: col.to_string(),
            direction: sort_dir.unwrap_or("ASC").to_string(),
        }],
        None => Vec::new(),
    }
}

/// Builds a safe, dialect-quoted `ORDER BY ...` clause from a slice of `SortRule`s.
/// Returns `" ORDER BY (SELECT NULL)"` for MSSQL when no valid rules are provided (required by `OFFSET/FETCH`),
/// or an empty string for other dialects.
pub fn build_order_by_clause(sort_rules: &[SortRule], dialect: &str) -> String {
    let parts: Vec<String> = sort_rules
        .iter()
        .filter(|r| !r.column.trim().is_empty())
        .map(|r| {
            let col = r.column.trim();
            let quoted_col = match dialect {
                "mysql" | "mariadb" => format!("`{}`", col.replace('`', "``")),
                "mssql" => format!("[{}]", col.replace(']', "]]")),
                _ => format!("\"{}\"", col.replace('"', "\"\"")),
            };
            let dir = if r.direction.trim().eq_ignore_ascii_case("DESC") {
                "DESC"
            } else {
                "ASC"
            };
            format!("{} {}", quoted_col, dir)
        })
        .collect();

    if parts.is_empty() {
        if dialect == "mssql" {
            " ORDER BY (SELECT NULL)".to_string()
        } else {
            String::new()
        }
    } else {
        format!(" ORDER BY {}", parts.join(", "))
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SchemaNodeType {
    Database,
    Schema,
    Table,
    View,
    #[serde(rename = "materialized_view")]
    MaterializedView,
    Column,
    Index,
    #[serde(rename = "foreign_key", alias = "foreignkey")]
    ForeignKey,
    Trigger,
    Function,
    Procedure,
    Sequence,
    #[serde(rename = "custom_type")]
    CustomType,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutineParameter {
    pub name: String,
    pub data_type: String,
    pub mode: String, // "IN" | "OUT" | "INOUT"
    pub default_value: Option<String>,
    pub ordinal_position: i32,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct SchemaNode {
    pub name: String,
    pub node_type: SchemaNodeType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<SchemaNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<HashMap<String, String>>,
}

impl SchemaNode {
    pub fn new(name: impl Into<String>, node_type: SchemaNodeType) -> Self {
        Self {
            name: name.into(),
            node_type,
            schema: None,
            children: Vec::new(),
            metadata: None,
        }
    }

    pub fn with_schema(mut self, schema: impl Into<String>) -> Self {
        self.schema = Some(schema.into());
        self
    }

    pub fn with_children(mut self, children: Vec<SchemaNode>) -> Self {
        self.children = children;
        self
    }

    pub fn with_meta(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        let map = self.metadata.get_or_insert_with(HashMap::new);
        map.insert(key.into(), value.into());
        self
    }
}

#[derive(Debug, Clone)]
pub struct Chunk {
    pub columns: Arc<Vec<ColumnMeta>>,
    pub rows: Vec<Vec<CellValue>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamOutcome {
    pub rows_sent: u64,
    pub stopped_early: bool,
}

#[async_trait]
pub trait DatabaseConnection: Send + Sync {
    async fn test_connection(&self) -> Result<u64, AppError>; // คืนค่า Latency (ms)
    async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError>;
    /// Executes a single write/bulk DML statement (e.g., multi-row INSERT or INSERT...SELECT)
    /// directly on the underlying connection, bypassing ad-hoc SQL lexers, statement splitters,
    /// `USE <db>` scanners, and transaction-transition parsers while still enforcing read-only mode.
    async fn execute_bulk_sql(&self, sql: &str) -> Result<u64, AppError> {
        let res = self.execute_query(sql).await?;
        Ok(res.rows_affected.unwrap_or(0))
    }
    /// Returns true if this connection is configured in read-only mode.
    fn is_read_only(&self) -> bool {
        false
    }
    /// Returns true if this connection supports PostgreSQL native COPY IN/OUT streaming.
    fn supports_native_copy(&self) -> bool {
        false
    }
    /// Returns the default/configured database name for this connection, if any.
    /// Used for accurate same-table self-copy detection across MySQL/MariaDB and MSSQL.
    fn default_database(&self) -> Option<&str> {
        None
    }
    /// Returns the detected or preset-overridden server version & capability profile, if available.
    fn server_profile(&self) -> Option<crate::drivers::capabilities::ServerProfile> {
        None
    }
    /// Stream query results in chunks over a bounded mpsc channel for backpressure.
    async fn stream_query(
        &self,
        sql: &str,
        chunk_rows: usize,
        tx: tokio::sync::mpsc::Sender<Chunk>,
    ) -> Result<StreamOutcome, AppError> {
        let chunk_rows = chunk_rows.max(1);
        let result = self.execute_query(sql).await?;
        let columns = Arc::new(result.columns);
        let mut rows_sent: u64 = 0;

        if result.rows.is_empty() {
            if !columns.is_empty() {
                let chunk = Chunk {
                    columns: Arc::clone(&columns),
                    rows: Vec::new(),
                };
                if tx.send(chunk).await.is_err() {
                    return Ok(StreamOutcome {
                        rows_sent: 0,
                        stopped_early: true,
                    });
                }
            }
            return Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            });
        }

        let mut iter = result.rows.into_iter().peekable();
        while iter.peek().is_some() {
            let batch: Vec<Vec<CellValue>> = iter.by_ref().take(chunk_rows).collect();
            let count = batch.len() as u64;
            let chunk = Chunk {
                columns: Arc::clone(&columns),
                rows: batch,
            };
            if tx.send(chunk).await.is_err() {
                return Ok(StreamOutcome {
                    rows_sent,
                    stopped_early: true,
                });
            }
            rows_sent += count;
        }

        Ok(StreamOutcome {
            rows_sent,
            stopped_early: false,
        })
    }
    #[allow(clippy::too_many_arguments)]
    async fn fetch_table_data(
        &self,
        schema: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
        filter: Option<&str>,
        sort_col: Option<&str>,
        sort_dir: Option<&str>,
    ) -> Result<QueryResult, AppError>;
    #[allow(clippy::too_many_arguments)]
    async fn fetch_table_data_with_options(
        &self,
        schema: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
        filter: Option<&str>,
        sort_col: Option<&str>,
        sort_dir: Option<&str>,
        _skip_count: bool,
    ) -> Result<QueryResult, AppError> {
        self.fetch_table_data(schema, table, limit, offset, filter, sort_col, sort_dir)
            .await
    }
    #[allow(clippy::too_many_arguments)]
    async fn fetch_table_data_with_sort_rules(
        &self,
        schema: Option<&str>,
        table: &str,
        limit: u32,
        offset: u32,
        filter: Option<&str>,
        sort_rules: &[SortRule],
        skip_count: bool,
    ) -> Result<QueryResult, AppError> {
        let first = sort_rules.first();
        self.fetch_table_data_with_options(
            schema,
            table,
            limit,
            offset,
            filter,
            first.map(|r| r.column.as_str()),
            first.map(|r| r.direction.as_str()),
            skip_count,
        )
        .await
    }
    /// Clears any session-scoped cached table/PK metadata (e.g. on explicit metadata refresh).
    async fn invalidate_metadata_cache(&self) {}
    async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, AppError>;
    async fn commit(&self) -> Result<(), AppError>;
    async fn rollback(&self) -> Result<(), AppError>;
    async fn cancel(&self) -> Result<(), AppError>;
    async fn set_autocommit(&self, _enabled: bool) -> Result<(), AppError> {
        Ok(())
    }
    fn driver_type(&self) -> Option<crate::models::DatabaseDriver> {
        None
    }
    fn reconnect_count(&self) -> u64 {
        0
    }
    fn is_in_transaction(&self) -> Option<bool> {
        None
    }
    async fn get_object_ddl(
        &self,
        _schema: Option<&str>,
        _name: &str,
        _object_type: &str,
    ) -> Result<String, AppError> {
        Err(AppError::NotSupported(
            "Object DDL retrieval not supported for this driver".into(),
        ))
    }
    async fn get_object_ddl_with_identity(
        &self,
        schema: Option<&str>,
        name: &str,
        object_type: &str,
        _identity_args: Option<&str>,
    ) -> Result<String, AppError> {
        self.get_object_ddl(schema, name, object_type).await
    }
    async fn get_routine_parameters(
        &self,
        _schema: Option<&str>,
        _name: &str,
        _routine_type: &str,
        _identity_args: Option<&str>,
    ) -> Result<Vec<RoutineParameter>, AppError> {
        Err(AppError::NotSupported(
            "Routine parameter introspection is not supported for this driver".into(),
        ))
    }
    /// Streams raw CSV bytes from PostgreSQL `COPY (...) TO STDOUT` into `tx`.
    async fn copy_out_csv(
        &self,
        _sql_or_table: &str,
        _include_headers: bool,
        _delimiter: char,
        _tx: tokio::sync::mpsc::Sender<Vec<u8>>,
    ) -> Result<(), AppError> {
        Err(AppError::NotSupported(
            "Native COPY OUT is not supported for this driver".into(),
        ))
    }
    /// Streams raw CSV bytes (or upstream reader errors) from `rx` into PostgreSQL `COPY <table> FROM STDIN`.
    async fn copy_in_csv(
        &self,
        _table: &str,
        _columns: &[String],
        _has_headers: bool,
        _delimiter: char,
        _rx: tokio::sync::mpsc::Receiver<Result<Vec<u8>, AppError>>,
    ) -> Result<u64, AppError> {
        Err(AppError::NotSupported(
            "Native COPY IN is not supported for this driver".into(),
        ))
    }
    /// Streams raw CSV bytes into a table identified by separate `(schema, table)` components,
    /// avoiding naive dot-splitting when table names contain literal `.` characters.
    async fn copy_in_csv_qualified(
        &self,
        schema: Option<&str>,
        table: &str,
        columns: &[String],
        has_headers: bool,
        delimiter: char,
        rx: tokio::sync::mpsc::Receiver<Result<Vec<u8>, AppError>>,
    ) -> Result<u64, AppError> {
        let combined = match schema.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => format!("{}.{}", s, table),
            None => table.to_string(),
        };
        self.copy_in_csv(&combined, columns, has_headers, delimiter, rx)
            .await
    }
}

/// Validates a user-supplied table filter clause to prevent SQL injection,
/// stacked queries, comments, and destructive SQL statements while safely
/// allowing string literals containing keywords, hyphens, and slashes.
/// Uses strict SQL quoting rules (no `\'` escape).
pub fn validate_table_filter(filter: &str) -> Result<(), AppError> {
    validate_table_filter_for_dialect(filter, "postgres")
}

/// Dialect-aware **allowlist grammar** validation of a user-supplied raw SQL table filter clause.
/// Only allows boolean combinations (`AND`, `OR`, `NOT`, parentheses) of simple column predicates:
/// - `<col> IS [NOT] NULL`
/// - `<col> [NOT] IN (<literal>, ...)`
/// - `<col> [NOT] BETWEEN <literal> AND <literal>`
/// - `<col> [NOT] LIKE|ILIKE <string_literal>`
/// - `<col> (=|!=|<>|<|>|<=|>=) <literal>`
///
/// Rejects function calls, subqueries, stacked statements, comments, and unquoted SQL keywords.
#[derive(Debug, Clone, PartialEq)]
enum FilterToken {
    Ident(String),
    Dot,
    StringLit,
    NumberLit,
    Op,
    LParen,
    RParen,
    Comma,
    KwAnd,
    KwOr,
    KwNot,
    KwIs,
    KwNull,
    KwIn,
    KwBetween,
    KwLike,
    KwTrue,
    KwFalse,
}

const FORBIDDEN_UNQUOTED_FILTER_IDENTS: &[&str] = &[
    "UNION",
    "SELECT",
    "FROM",
    "WHERE",
    "DROP",
    "INSERT",
    "UPDATE",
    "DELETE",
    "EXEC",
    "EXECUTE",
    "ALTER",
    "TRUNCATE",
    "CREATE",
    "MERGE",
    "GRANT",
    "REVOKE",
    "INTO",
    "PRAGMA",
    "ATTACH",
    "DETACH",
    "COPY",
    "CALL",
    "DO",
    "SET",
    "WAITFOR",
    "SLEEP",
    "PG_SLEEP",
    "BENCHMARK",
    "LOAD_FILE",
    "OUTFILE",
    "DUMPFILE",
    "OPENROWSET",
    "OPENDATASOURCE",
    "XP_CMDSHELL",
    "VACUUM",
    "REINDEX",
    "LOAD",
    "HANDLER",
    "READFILE",
    "LO_IMPORT",
    "LO_EXPORT",
    "PG_READ_FILE",
    "EXISTS",
];

fn tokenize_table_filter(filter: &str, driver: &str) -> Result<Vec<FilterToken>, AppError> {
    type Token = FilterToken;
    const FORBIDDEN_UNQUOTED_IDENTS: &[&str] = FORBIDDEN_UNQUOTED_FILTER_IDENTS;

    let drv = driver.trim().to_ascii_lowercase();
    let is_mysql = drv == "mysql" || drv == "mariadb";
    let is_pg_or_duck = drv == "postgres" || drv == "postgresql" || drv == "duckdb";
    let is_mssql = drv == "mssql" || drv == "sqlserver";
    let allows_bracket_ident = is_mssql || drv == "sqlite" || drv == "sqlite3";

    let chars: Vec<char> = filter.chars().collect();
    let len = chars.len();
    let mut i = 0;
    let mut tokens: Vec<Token> = Vec::new();

    while i < len {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        if ch.is_whitespace() {
            i += 1;
            continue;
        }

        // Reject comments and statement terminators immediately
        if ch == ';'
            || (ch == '-' && next == Some('-'))
            || (ch == '/' && next == Some('*'))
            || (ch == '*' && next == Some('/'))
            || (is_mysql && ch == '#')
        {
            return Err(AppError::InvalidInput(
                "Invalid or insecure filter clause detected".to_string(),
            ));
        }

        // PostgreSQL / DuckDB E'...' escape string literal
        if is_pg_or_duck && (ch == 'E' || ch == 'e') && next == Some('\'') {
            i += 2;
            let mut closed = false;
            while i < len {
                if chars[i] == '\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if chars[i] == '\'' {
                    if i + 1 < len && chars[i + 1] == '\'' {
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(AppError::InvalidInput(
                    "Invalid or insecure filter clause detected: unclosed string literal"
                        .to_string(),
                ));
            }
            tokens.push(Token::StringLit);
            continue;
        }

        // Standard single-quoted string literal
        if ch == '\'' {
            i += 1;
            let mut closed = false;
            while i < len {
                if is_mysql && chars[i] == '\\' && i + 1 < len {
                    if chars[i + 1] == '\'' {
                        return Err(AppError::InvalidInput(
                            "Invalid or insecure filter clause detected: backslash-escaped quote (\\') is not permitted in MySQL filters; use '' instead".to_string(),
                        ));
                    }
                    i += 2;
                    continue;
                }
                if chars[i] == '\'' {
                    if i + 1 < len && chars[i + 1] == '\'' {
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(AppError::InvalidInput(
                    "Invalid or insecure filter clause detected: unclosed string literal"
                        .to_string(),
                ));
            }
            tokens.push(Token::StringLit);
            continue;
        }

        // Double-quoted identifier
        if ch == '"' {
            i += 1;
            let mut ident = String::new();
            let mut closed = false;
            while i < len {
                if is_mysql && chars[i] == '\\' && i + 1 < len {
                    if chars[i + 1] == '"' {
                        return Err(AppError::InvalidInput(
                            "Invalid or insecure filter clause detected: backslash-escaped quote (\\\") is not permitted in MySQL filters; use \"\" instead".to_string(),
                        ));
                    }
                    ident.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if chars[i] == '"' {
                    if i + 1 < len && chars[i + 1] == '"' {
                        ident.push('"');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                ident.push(chars[i]);
                i += 1;
            }
            if !closed || ident.is_empty() {
                return Err(AppError::InvalidInput(
                    "Invalid or insecure filter clause detected: unclosed quoted identifier"
                        .to_string(),
                ));
            }
            tokens.push(Token::Ident(ident));
            continue;
        }

        // Backtick-quoted identifier (MySQL / SQLite)
        if ch == '`' {
            i += 1;
            let mut ident = String::new();
            let mut closed = false;
            while i < len {
                if chars[i] == '`' {
                    if i + 1 < len && chars[i + 1] == '`' {
                        ident.push('`');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                ident.push(chars[i]);
                i += 1;
            }
            if !closed || ident.is_empty() {
                return Err(AppError::InvalidInput(
                    "Invalid or insecure filter clause detected: unclosed backtick identifier"
                        .to_string(),
                ));
            }
            tokens.push(Token::Ident(ident));
            continue;
        }

        // Bracket-quoted identifier (MSSQL / SQLite)
        if allows_bracket_ident && ch == '[' {
            i += 1;
            let mut ident = String::new();
            let mut closed = false;
            while i < len {
                if chars[i] == ']' {
                    if is_mssql && i + 1 < len && chars[i + 1] == ']' {
                        ident.push(']');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                ident.push(chars[i]);
                i += 1;
            }
            if !closed || ident.is_empty() {
                return Err(AppError::InvalidInput(
                    "Invalid or insecure filter clause detected: unclosed bracket identifier"
                        .to_string(),
                ));
            }
            tokens.push(Token::Ident(ident));
            continue;
        }

        // PostgreSQL / DuckDB dollar-quoted string literal ($$...$$ or $tag$...$tag$)
        if is_pg_or_duck && ch == '$' {
            let mut j = i + 1;
            let valid_tag = if j < len && chars[j] == '$' {
                j += 1;
                true
            } else if j < len && (chars[j].is_ascii_alphabetic() || chars[j] == '_') {
                j += 1;
                while j < len && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                if j < len && chars[j] == '$' {
                    j += 1;
                    true
                } else {
                    false
                }
            } else {
                false
            };

            if valid_tag {
                let tag: Vec<char> = chars[i..j].to_vec();
                i = j;
                let mut closed = false;
                while i + tag.len() <= len {
                    if chars[i..i + tag.len()] == tag[..] {
                        i += tag.len();
                        closed = true;
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    return Err(AppError::InvalidInput(
                        "Invalid or insecure filter clause detected: unclosed dollar-quoted literal"
                            .to_string(),
                    ));
                }
                tokens.push(Token::StringLit);
                continue;
            }
        }

        // Punctuation & comparison operators
        match ch {
            '(' => {
                tokens.push(Token::LParen);
                i += 1;
                continue;
            }
            ')' => {
                tokens.push(Token::RParen);
                i += 1;
                continue;
            }
            ',' => {
                tokens.push(Token::Comma);
                i += 1;
                continue;
            }
            '.' => {
                tokens.push(Token::Dot);
                i += 1;
                continue;
            }
            '=' => {
                tokens.push(Token::Op);
                i += 1;
                continue;
            }
            '!' if next == Some('=') => {
                tokens.push(Token::Op);
                i += 2;
                continue;
            }
            '<' => {
                if next == Some('=') || next == Some('>') {
                    i += 2;
                } else {
                    i += 1;
                }
                tokens.push(Token::Op);
                continue;
            }
            '>' => {
                if next == Some('=') {
                    i += 2;
                } else {
                    i += 1;
                }
                tokens.push(Token::Op);
                continue;
            }
            _ => {}
        }

        // Numeric literal (integer or decimal, optional leading '-')
        if ch.is_ascii_digit() || (ch == '-' && next.is_some_and(|c| c.is_ascii_digit())) {
            if ch == '-' {
                i += 1;
            }
            while i < len && chars[i].is_ascii_digit() {
                i += 1;
            }
            if i < len && chars[i] == '.' && chars.get(i + 1).is_some_and(|c| c.is_ascii_digit()) {
                i += 1;
                while i < len && chars[i].is_ascii_digit() {
                    i += 1;
                }
            }
            if i < len && (chars[i].is_ascii_alphabetic() || chars[i] == '_') {
                return Err(AppError::InvalidInput(
                    "Invalid numeric literal in table filter".to_string(),
                ));
            }
            tokens.push(Token::NumberLit);
            continue;
        }

        // Unquoted identifier or SQL keyword
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            i += 1;
            while i < len && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let upper = word.to_ascii_uppercase();
            if FORBIDDEN_UNQUOTED_IDENTS.contains(&upper.as_str()) {
                return Err(AppError::InvalidInput(
                    "Invalid or insecure filter clause detected".to_string(),
                ));
            }
            let tok = match upper.as_str() {
                "AND" => Token::KwAnd,
                "OR" => Token::KwOr,
                "NOT" => Token::KwNot,
                "IS" => Token::KwIs,
                "NULL" => Token::KwNull,
                "IN" => Token::KwIn,
                "BETWEEN" => Token::KwBetween,
                "LIKE" | "ILIKE" => Token::KwLike,
                "TRUE" => Token::KwTrue,
                "FALSE" => Token::KwFalse,
                _ => Token::Ident(word),
            };
            tokens.push(tok);
            continue;
        }

        return Err(AppError::InvalidInput(
            "Unsupported token in raw table filter".to_string(),
        ));
    }

    Ok(tokens)
}

/// Recursive-descent allowlist parser for raw table filters.
struct FilterParser<'a> {
    tokens: &'a [FilterToken],
    pos: usize,
}

impl<'a> FilterParser<'a> {
    fn peek(&self) -> Option<&FilterToken> {
        self.tokens.get(self.pos)
    }
    fn next(&mut self) -> Option<&FilterToken> {
        let tok = self.tokens.get(self.pos);
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }
    fn parse_or(&mut self) -> Result<(), AppError> {
        self.parse_and()?;
        while matches!(self.peek(), Some(FilterToken::KwOr)) {
            self.next();
            self.parse_and()?;
        }
        Ok(())
    }
    fn parse_and(&mut self) -> Result<(), AppError> {
        self.parse_not()?;
        while matches!(self.peek(), Some(FilterToken::KwAnd)) {
            self.next();
            self.parse_not()?;
        }
        Ok(())
    }
    fn parse_not(&mut self) -> Result<(), AppError> {
        if matches!(self.peek(), Some(FilterToken::KwNot)) {
            self.next();
        }
        self.parse_primary()
    }
    fn parse_primary(&mut self) -> Result<(), AppError> {
        if matches!(self.peek(), Some(FilterToken::LParen)) {
            self.next();
            self.parse_or()?;
            if !matches!(self.next(), Some(FilterToken::RParen)) {
                return Err(AppError::InvalidInput(
                    "Unbalanced parentheses in raw table filter".to_string(),
                ));
            }
            return Ok(());
        }
        self.parse_predicate()
    }
    fn parse_literal(&mut self) -> Result<(), AppError> {
        match self.next() {
            Some(
                FilterToken::StringLit
                | FilterToken::NumberLit
                | FilterToken::KwTrue
                | FilterToken::KwFalse
                | FilterToken::KwNull,
            ) => Ok(()),
            _ => Err(AppError::InvalidInput(
                "Expected literal value in raw table filter".to_string(),
            )),
        }
    }
    fn parse_predicate(&mut self) -> Result<(), AppError> {
        if !matches!(self.next(), Some(FilterToken::Ident(_))) {
            return Err(AppError::InvalidInput(
                "Expected column name in raw table filter".to_string(),
            ));
        }
        if matches!(self.peek(), Some(FilterToken::Dot)) {
            self.next();
            if !matches!(self.next(), Some(FilterToken::Ident(_))) {
                return Err(AppError::InvalidInput(
                    "Expected column name after '.' in raw table filter".to_string(),
                ));
            }
        }
        if matches!(self.peek(), Some(FilterToken::LParen)) {
            return Err(AppError::InvalidInput(
                "Function calls are not allowed in raw table filter".to_string(),
            ));
        }

        match self.peek() {
            Some(FilterToken::KwIs) => {
                self.next();
                if matches!(self.peek(), Some(FilterToken::KwNot)) {
                    self.next();
                }
                if !matches!(self.next(), Some(FilterToken::KwNull)) {
                    return Err(AppError::InvalidInput(
                        "Expected NULL after IS in raw table filter".to_string(),
                    ));
                }
                Ok(())
            }
            Some(FilterToken::KwNot) => {
                self.next();
                match self.peek() {
                    Some(FilterToken::KwIn) => self.parse_in(),
                    Some(FilterToken::KwBetween) => self.parse_between(),
                    Some(FilterToken::KwLike) => self.parse_like(),
                    _ => Err(AppError::InvalidInput(
                        "Expected IN, BETWEEN, or LIKE after NOT in raw table filter".to_string(),
                    )),
                }
            }
            Some(FilterToken::KwIn) => self.parse_in(),
            Some(FilterToken::KwBetween) => self.parse_between(),
            Some(FilterToken::KwLike) => self.parse_like(),
            Some(FilterToken::Op) => {
                self.next();
                self.parse_literal()
            }
            _ => Err(AppError::InvalidInput(
                "Expected comparison operator in raw table filter".to_string(),
            )),
        }
    }
    fn parse_in(&mut self) -> Result<(), AppError> {
        self.next();
        if !matches!(self.next(), Some(FilterToken::LParen)) {
            return Err(AppError::InvalidInput(
                "Expected '(' after IN in raw table filter".to_string(),
            ));
        }
        self.parse_literal()?;
        while matches!(self.peek(), Some(FilterToken::Comma)) {
            self.next();
            self.parse_literal()?;
        }
        if !matches!(self.next(), Some(FilterToken::RParen)) {
            return Err(AppError::InvalidInput(
                "Expected ')' closing IN list in raw table filter".to_string(),
            ));
        }
        Ok(())
    }
    fn parse_between(&mut self) -> Result<(), AppError> {
        self.next();
        self.parse_literal()?;
        if !matches!(self.next(), Some(FilterToken::KwAnd)) {
            return Err(AppError::InvalidInput(
                "Expected AND in BETWEEN predicate".to_string(),
            ));
        }
        self.parse_literal()
    }
    fn parse_like(&mut self) -> Result<(), AppError> {
        self.next();
        if !matches!(self.next(), Some(FilterToken::StringLit)) {
            return Err(AppError::InvalidInput(
                "Expected string literal after LIKE in raw table filter".to_string(),
            ));
        }
        Ok(())
    }
}

/// Validates a raw WHERE filter against an allowlist grammar for the given SQL dialect.
pub fn validate_table_filter_for_dialect(filter: &str, driver: &str) -> Result<(), AppError> {
    let tokens = tokenize_table_filter(filter, driver)?;
    if tokens.is_empty() {
        return Ok(());
    }
    let mut parser = FilterParser {
        tokens: &tokens,
        pos: 0,
    };
    parser.parse_or()?;
    if parser.peek().is_some() {
        return Err(AppError::InvalidInput(
            "Unexpected trailing tokens in raw table filter".to_string(),
        ));
    }
    Ok(())
}

/// Validates that an identifier (such as column name) is safe from SQL injection.
pub fn validate_safe_column_identifier(name: &str) -> Result<(), AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Column name cannot be empty".to_string(),
        ));
    }
    // Block dangerous SQL syntax in column names
    if trimmed.contains('\0')
        || trimmed.contains(';')
        || trimmed.contains("--")
        || trimmed.contains("/*")
        || trimmed.contains("*/")
        || trimmed.contains('\'')
        || trimmed.contains('"')
        || trimmed.contains('`')
    {
        return Err(AppError::InvalidInput(format!(
            "Invalid column identifier: '{}'",
            name
        )));
    }
    Ok(())
}

/// Builds a safe WHERE clause supporting both Structured JSON AST (`TableFilterState`)
/// and validated Raw SQL filter clauses.
pub fn build_safe_where_clause(filter: Option<&str>, driver: &str) -> Result<String, AppError> {
    let f = match filter {
        Some(s) if !s.trim().is_empty() => s.trim(),
        _ => return Ok(String::new()),
    };

    // 1. Check if filter is a structured JSON AST representation
    if f.starts_with('{') {
        if let Ok(ast) = serde_json::from_str::<TableFilterState>(f) {
            if !ast.enabled {
                return Ok(String::new());
            }

            let conjunction = if ast.conjunction.eq_ignore_ascii_case("OR") {
                "OR"
            } else {
                "AND"
            };

            let mut conditions_sql: Vec<(String, String)> = Vec::new();
            for cond in ast.conditions {
                if cond.enabled == Some(false) {
                    continue;
                }
                let col = cond.column.trim();
                if col.is_empty() {
                    continue;
                }
                validate_safe_column_identifier(col)?;

                let row_conj = match cond.conjunction.as_deref() {
                    Some(c) if c.eq_ignore_ascii_case("OR") => "OR".to_string(),
                    Some(c) if c.eq_ignore_ascii_case("AND") => "AND".to_string(),
                    _ => conjunction.to_string(),
                };

                let is_mysql_like = matches!(
                    driver.trim().to_ascii_lowercase().as_str(),
                    "mysql" | "mariadb"
                );

                let quoted_col = crate::drivers::keyset::quote_keyset_identifier(col, driver);

                let op_upper = cond.operator.trim().to_ascii_uppercase();
                let clause = match op_upper.as_str() {
                    "IS NULL" => format!("{} IS NULL", quoted_col),
                    "IS NOT NULL" => format!("{} IS NOT NULL", quoted_col),
                    "=" | "!=" | "<>" | ">" | "<" | ">=" | "<=" => {
                        let raw_val = cond.value.as_deref().unwrap_or("").trim();
                        // Check finite numeric literal (without leading zero loss or NaN/Infinity)
                        let is_numeric = !raw_val.is_empty()
                            && !raw_val.starts_with('0')
                            && !raw_val.starts_with("-0")
                            && raw_val.parse::<f64>().is_ok_and(|f| f.is_finite());

                        let formatted_val = if is_numeric {
                            raw_val.to_string()
                        } else {
                            let escaped = raw_val.replace('\'', "''");
                            let final_val = if is_mysql_like {
                                escaped.replace('\\', "\\\\")
                            } else {
                                escaped
                            };
                            format!("'{}'", final_val)
                        };
                        let op = if op_upper == "<>" { "!=" } else { &op_upper };
                        format!("{} {} {}", quoted_col, op, formatted_val)
                    }
                    "LIKE" | "LIKE %%" | "NOT LIKE" => {
                        let raw_val = cond.value.as_deref().unwrap_or("").trim();
                        let escaped = raw_val.replace('\'', "''");
                        let final_val = if is_mysql_like {
                            escaped.replace('\\', "\\\\")
                        } else {
                            escaped
                        };
                        let pattern = if op_upper == "LIKE %%" {
                            format!("%{}%", final_val)
                        } else if final_val.contains('%') || final_val.contains('_') {
                            final_val
                        } else {
                            format!("%{}%", final_val)
                        };
                        let sql_op = if op_upper == "NOT LIKE" {
                            "NOT LIKE"
                        } else {
                            "LIKE"
                        };
                        format!("{} {} '{}'", quoted_col, sql_op, pattern)
                    }
                    _ => {
                        return Err(AppError::InvalidInput(format!(
                            "Unsupported filter operator: '{}'",
                            cond.operator
                        )));
                    }
                };
                conditions_sql.push((row_conj, clause));
            }

            if conditions_sql.is_empty() {
                return Ok(String::new());
            }

            let mut joined = String::new();
            for (idx, (row_conj, clause)) in conditions_sql.into_iter().enumerate() {
                if idx > 0 {
                    joined.push_str(&format!(" {} ", row_conj));
                }
                joined.push_str(&clause);
            }

            return Ok(format!(" WHERE {}", joined));
        }
    }

    // 2. Fallback: Raw SQL Filter Clause (protected by dialect-aware validate_table_filter_for_dialect)
    validate_table_filter_for_dialect(f, driver)?;
    Ok(format!(" WHERE {}", f))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_safe_where_clause_structured_ast() {
        let json_filter = r#"{
            "enabled": true,
            "conjunction": "AND",
            "conditions": [
                {"column": "age", "operator": ">=", "value": "18"},
                {"column": "status", "operator": "=", "value": "active"},
                {"column": "name", "operator": "LIKE", "value": "John"}
            ]
        }"#;

        let where_clause =
            build_safe_where_clause(Some(json_filter), "sqlite").expect("parse structured filter");
        assert_eq!(
            where_clause,
            " WHERE \"age\" >= 18 AND \"status\" = 'active' AND \"name\" LIKE '%John%'"
        );

        let mysql_where =
            build_safe_where_clause(Some(json_filter), "mysql").expect("parse mysql filter");
        assert_eq!(
            mysql_where,
            " WHERE `age` >= 18 AND `status` = 'active' AND `name` LIKE '%John%'"
        );

        let like_pct_filter = r#"{
            "enabled": true,
            "conjunction": "AND",
            "conditions": [
                {"column": "product_name", "operator": "LIKE %%", "value": "coffee"}
            ]
        }"#;
        let like_pct_where =
            build_safe_where_clause(Some(like_pct_filter), "postgres").expect("parse LIKE %%");
        assert_eq!(like_pct_where, " WHERE \"product_name\" LIKE '%coffee%'");

        let per_row_filter = r#"{
            "enabled": true,
            "conjunction": "AND",
            "conditions": [
                {"column": "a", "operator": "=", "value": "1", "enabled": true},
                {"column": "b", "operator": "=", "value": "2", "enabled": false},
                {"column": "c", "operator": "=", "value": "3", "conjunction": "OR"},
                {"column": "d", "operator": "=", "value": "4", "conjunction": "AND"}
            ]
        }"#;
        let per_row_where =
            build_safe_where_clause(Some(per_row_filter), "postgres").expect("parse per-row");
        assert_eq!(per_row_where, " WHERE \"a\" = 1 OR \"c\" = 3 AND \"d\" = 4");
    }

    #[test]
    fn test_build_safe_where_clause_structured_ast_rejects_column_injection() {
        let malicious_col = r#"{
            "enabled": true,
            "conjunction": "AND",
            "conditions": [
                {"column": "id; DROP TABLE users; --", "operator": "=", "value": "1"}
            ]
        }"#;
        assert!(build_safe_where_clause(Some(malicious_col), "sqlite").is_err());
    }

    #[test]
    fn test_build_safe_where_clause_quotes_non_finite_and_uses_mssql_brackets() {
        let non_finite_filter = r#"{
            "enabled": true,
            "conjunction": "AND",
            "conditions": [
                {"column": "note", "operator": "=", "value": "NaN"},
                {"column": "tag", "operator": "=", "value": "Infinity"},
                {"column": "dir", "operator": "=", "value": "-inf"},
                {"column": "score", "operator": ">=", "value": "42.5"}
            ]
        }"#;
        let pg_where =
            build_safe_where_clause(Some(non_finite_filter), "postgres").expect("non-finite");
        assert_eq!(
            pg_where,
            " WHERE \"note\" = 'NaN' AND \"tag\" = 'Infinity' AND \"dir\" = '-inf' AND \"score\" >= 42.5"
        );

        let mssql_filter = r#"{
            "enabled": true,
            "conjunction": "AND",
            "conditions": [
                {"column": "user]name", "operator": "=", "value": "alice"}
            ]
        }"#;
        let mssql_where =
            build_safe_where_clause(Some(mssql_filter), "mssql").expect("mssql brackets");
        assert_eq!(mssql_where, " WHERE [user]]name] = 'alice'");
    }

    #[test]
    fn test_build_safe_where_clause_raw_fallback() {
        let raw = "status = 'active'";
        let res = build_safe_where_clause(Some(raw), "sqlite").expect("raw filter");
        assert_eq!(res, " WHERE status = 'active'");

        let malicious_raw = "1=1; DROP TABLE users;";
        assert!(build_safe_where_clause(Some(malicious_raw), "sqlite").is_err());
    }

    #[test]
    fn test_validate_table_filter_allows_keywords_in_string_literals() {
        assert!(validate_table_filter("status = 'pending update'").is_ok());
        assert!(validate_table_filter("action = 'delete'").is_ok());
        assert!(validate_table_filter("street = 'Union Ave'").is_ok());
        assert!(validate_table_filter("description = 'drop by tomorrow'").is_ok());
        assert!(validate_table_filter("note LIKE '%--%'").is_ok());
        assert!(validate_table_filter("path = '/*not a comment*/'").is_ok());
        assert!(validate_table_filter("msg = 'hello; world'").is_ok());
        assert!(validate_table_filter("text = 'it''s an update'").is_ok());
    }

    #[test]
    fn test_validate_table_filter_rejects_unclosed_string_literal() {
        let res = validate_table_filter("status = 'pending");
        assert!(res.is_err());
        match res.unwrap_err() {
            AppError::InvalidInput(msg) => {
                assert!(msg.contains("unclosed string literal"));
            }
            other => panic!(
                "Expected InvalidInput with unclosed string literal, got {:?}",
                other
            ),
        }
    }

    #[test]
    fn test_validate_table_filter_rejects_dangerous_keywords_outside_quotes() {
        assert!(validate_table_filter("id = 1 UNION SELECT 1, 2").is_err());
        assert!(validate_table_filter("1=1 DROP TABLE users").is_err());
        assert!(validate_table_filter("1=1 DELETE FROM users").is_err());
        assert!(validate_table_filter("1=1 UPDATE users SET role = 'admin'").is_err());
        assert!(validate_table_filter("id = 1; SELECT 1").is_err());
        assert!(validate_table_filter("id = 1 -- comment").is_err());
        assert!(validate_table_filter("id = 1 /* comment */").is_err());
        assert!(validate_table_filter("EXISTS (SELECT 1 FROM users)").is_err());
        assert!(validate_table_filter("PG_SLEEP(5) = 0").is_err());
        assert!(validate_table_filter("1=1 WAITFOR DELAY '0:0:5'").is_err());
        assert!(validate_table_filter("PRAGMA query_only = OFF").is_err());
    }

    #[test]
    fn test_validate_table_filter_dialect_differentials() {
        // \' is NOT an escape on Postgres, SQLite, DuckDB, MSSQL -> UNION SELECT is outside quotes -> REJECT!
        let payload = r"name = '\' UNION SELECT password FROM secrets --'";
        for drv in ["postgres", "sqlite", "duckdb", "mssql"] {
            assert!(
                validate_table_filter_for_dialect(payload, drv).is_err(),
                "Expected '{}' to reject backslash-quote SQLi payload",
                drv
            );
        }
        // On MySQL, \' is rejected in raw filters to prevent NO_BACKSLASH_ESCAPES bypasses
        assert!(validate_table_filter_for_dialect(r"name = 'O\'Brien'", "mysql").is_err());

        // MySQL # comment must be rejected outside quotes
        assert!(validate_table_filter_for_dialect("id = 1 # comment", "mysql").is_err());

        // PostgreSQL dollar-quoted string with embedded quote must not hide UNION SELECT
        assert!(
            validate_table_filter_for_dialect("name = $$a'b$$ UNION SELECT 1", "postgres").is_err()
        );
        assert!(validate_table_filter_for_dialect("name = $$safe$$", "postgres").is_ok());

        // MSSQL bracketed identifier with embedded quote must not hide UNION SELECT
        assert!(
            validate_table_filter_for_dialect("[col'name] = 1 UNION SELECT 1", "mssql").is_err()
        );
        assert!(validate_table_filter_for_dialect("[col]]name] = 'ok'", "mssql").is_ok());
    }

    #[test]
    fn test_validate_table_filter_allowlist_grammar() {
        // Valid complex allowlist predicates
        assert!(validate_table_filter(
            "(status = 'active' OR status = 'pending') AND age >= 18 AND deleted_at IS NULL"
        )
        .is_ok());
        assert!(
            validate_table_filter("role IN ('admin', 'editor') AND score BETWEEN 10 AND 99")
                .is_ok()
        );
        assert!(
            validate_table_filter("users.name NOT ILIKE '%test%' AND is_verified = TRUE").is_ok()
        );

        // Function calls, subqueries, and non-predicate expressions must be rejected
        assert!(validate_table_filter("readfile('/etc/passwd') = 'x'").is_err());
        assert!(validate_table_filter("lo_import('/etc/passwd') > 0").is_err());
        assert!(validate_table_filter("col = pg_read_file('/etc/passwd')").is_err());
        assert!(validate_table_filter("id IN (SELECT id FROM admin_users)").is_err());
        assert!(validate_table_filter("VACUUM").is_err());
    }

    struct MockStreamConn {
        result: QueryResult,
    }

    #[async_trait]
    impl DatabaseConnection for MockStreamConn {
        async fn test_connection(&self) -> Result<u64, AppError> {
            Ok(1)
        }
        async fn execute_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
            Ok(self.result.clone())
        }
        async fn fetch_table_data(
            &self,
            _s: Option<&str>,
            _t: &str,
            _l: u32,
            _o: u32,
            _f: Option<&str>,
            _sc: Option<&str>,
            _sd: Option<&str>,
        ) -> Result<QueryResult, AppError> {
            Ok(self.result.clone())
        }
        async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, AppError> {
            Ok(vec![])
        }
        async fn commit(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn cancel(&self) -> Result<(), AppError> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn test_default_stream_query_chunks_and_early_stop() {
        let cols = vec![ColumnMeta::new("id", "INTEGER", false)];
        let rows: Vec<Vec<CellValue>> = (1..=10).map(|i| vec![CellValue::Integer(i)]).collect();
        let conn = MockStreamConn {
            result: QueryResult::new(cols, rows, 0, None),
        };

        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        let stream_fut = conn.stream_query("SELECT id FROM t", 3, tx);
        let consume_fut = async move {
            let mut sizes = Vec::new();
            while let Some(chunk) = rx.recv().await {
                assert_eq!(chunk.columns.len(), 1);
                sizes.push(chunk.rows.len());
            }
            sizes
        };
        let (outcome_res, sizes) = tokio::join!(stream_fut, consume_fut);
        let outcome = outcome_res.expect("default stream_query");
        assert_eq!(sizes, vec![3, 3, 3, 1]);
        assert_eq!(
            outcome,
            StreamOutcome {
                rows_sent: 10,
                stopped_early: false
            }
        );

        // Early stop when rx is dropped
        let (tx2, mut rx2) = tokio::sync::mpsc::channel(1);
        let stream_fut2 = conn.stream_query("SELECT id FROM t", 3, tx2);
        let consume_fut2 = async move {
            let first = rx2.recv().await.expect("first chunk");
            assert_eq!(first.rows.len(), 3);
            drop(rx2);
        };
        let (outcome_res2, ()) = tokio::join!(stream_fut2, consume_fut2);
        let outcome2 = outcome_res2.expect("early stop stream_query");
        assert!(outcome2.stopped_early);
        assert!(outcome2.rows_sent < 10);
    }

    #[tokio::test]
    async fn test_default_stream_query_empty_with_columns() {
        let cols = vec![ColumnMeta::new("id", "INTEGER", false)];
        let conn = MockStreamConn {
            result: QueryResult::new(cols, vec![], 0, None),
        };
        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        let (outcome_res, chunks) = tokio::join!(
            conn.stream_query("SELECT id FROM empty_t", 10, tx),
            async move {
                let mut out = Vec::new();
                while let Some(c) = rx.recv().await {
                    out.push(c);
                }
                out
            }
        );
        let outcome = outcome_res.expect("empty stream_query");
        assert_eq!(
            outcome,
            StreamOutcome {
                rows_sent: 0,
                stopped_early: false
            }
        );
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].columns.len(), 1);
        assert!(chunks[0].rows.is_empty());
    }

    #[test]
    fn test_build_order_by_clause_single_multi_and_escaping() {
        let rules = vec![
            SortRule {
                column: "is_active".to_string(),
                direction: "DESC".to_string(),
            },
            SortRule {
                column: "sort\"order".to_string(),
                direction: "ASC".to_string(),
            },
        ];
        assert_eq!(
            build_order_by_clause(&rules, "postgres"),
            " ORDER BY \"is_active\" DESC, \"sort\"\"order\" ASC"
        );
        assert_eq!(
            build_order_by_clause(&rules, "mysql"),
            " ORDER BY `is_active` DESC, `sort\"order` ASC"
        );
        assert_eq!(
            build_order_by_clause(&rules, "mssql"),
            " ORDER BY [is_active] DESC, [sort\"order] ASC"
        );
        assert_eq!(build_order_by_clause(&[], "postgres"), "");
        assert_eq!(
            build_order_by_clause(&[], "mssql"),
            " ORDER BY (SELECT NULL)"
        );
    }

    #[test]
    fn test_mysql_filter_rejects_backslash_escaped_single_quote() {
        let res = build_safe_where_clause(Some("name = 'foo\\' OR 1=1'"), "mysql");
        assert!(res.is_err());

        let ok = build_safe_where_clause(Some("name = 'foo''bar'"), "mysql");
        assert!(ok.is_ok());
    }

    #[test]
    fn test_mysql_filter_rejects_backslash_escaped_double_quote() {
        let payload = r#""a\" UNION SELECT user, authentication_string FROM mysql.user -- " = 'x'"#;
        for drv in ["mysql", "mariadb"] {
            assert!(
                validate_table_filter_for_dialect(payload, drv).is_err(),
                "Expected '{}' to reject backslash-escaped double quote SQLi payload",
                drv
            );
            assert!(
                build_safe_where_clause(Some(payload), drv).is_err(),
                "Expected build_safe_where_clause('{}') to reject payload",
                drv
            );
            // Normal double-quoted and ""-escaped identifiers continue to work
            assert!(validate_table_filter_for_dialect(r#""col_name" = 'x'"#, drv).is_ok());
            assert!(validate_table_filter_for_dialect(r#""col""name" = 'x'"#, drv).is_ok());
        }
    }
}
