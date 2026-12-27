//! Shared dialect-aware SQL formatting, quoting, transaction control, and statement splitting helpers.
//! Single source of truth used across drivers and transfer services (`R-03`).

use crate::drivers::SqlDialect;
use crate::error::AppError;
use crate::models::CellValue;

/// Returns `(BEGIN, COMMIT, ROLLBACK)` SQL statements appropriate for the target SQL dialect.
pub fn transaction_sql(dialect: &str) -> (&'static str, &'static str, &'static str) {
    let d = SqlLiteralDialect::from_dialect(dialect);
    if d.is_mssql {
        (
            "BEGIN TRANSACTION;",
            "COMMIT TRANSACTION;",
            "ROLLBACK TRANSACTION;",
        )
    } else {
        ("BEGIN;", "COMMIT;", "ROLLBACK;")
    }
}

/// Escapes string literals for SQL according to database dialect.
/// Replaces single quotes with double single quotes, and for MySQL/MariaDB additionally escapes backslashes.
pub fn escape_sql_string(val: &str, dialect: &str) -> String {
    let escaped_quotes = val.replace('\'', "''");
    let lower_dialect = dialect.to_ascii_lowercase();
    if lower_dialect.contains("mysql") || lower_dialect.contains("mariadb") {
        escaped_quotes.replace('\\', "\\\\")
    } else {
        escaped_quotes
    }
}

/// Quotes an SQL identifier depending on database dialect.
pub fn quote_identifier(ident: &str, dialect: &str) -> String {
    let lower_dialect = dialect.to_ascii_lowercase();
    if lower_dialect.contains("mysql") || lower_dialect.contains("mariadb") {
        format!("`{}`", ident.replace('`', "``"))
    } else if lower_dialect.contains("mssql")
        || lower_dialect.contains("sqlserver")
        || lower_dialect.contains("tsql")
    {
        format!("[{}]", ident.replace(']', "]]"))
    } else {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }
}

/// Quotes a table reference given separate `(schema, table)` components without
/// concatenating and re-splitting `table` on `.`, preserving literal dots inside table names.
pub fn quote_qualified_table(schema: Option<&str>, table: &str, dialect: &str) -> String {
    let d = SqlLiteralDialect::from_dialect(dialect);
    let trimmed_schema = schema.map(str::trim).filter(|s| !s.is_empty());
    if d.is_mssql {
        return crate::drivers::build_mssql_object_ref(trimmed_schema, table);
    }
    match trimmed_schema {
        Some(s) => format!(
            "{}.{}",
            quote_identifier(s, dialect),
            quote_identifier(table, dialect)
        ),
        None => quote_identifier(table, dialect),
    }
}

/// Quotes a table name which might contain a schema or database+schema qualifier
/// (e.g. `"public"."users"`, `[Sales].[dbo].[Orders]`, or `"users"`).
pub fn quote_table_name(table_name: &str, dialect: &str) -> String {
    let parts: Vec<&str> = table_name.split('.').collect();
    if parts.len() == 2 && !parts[0].trim().is_empty() && !parts[1].trim().is_empty() {
        format!(
            "{}.{}",
            quote_identifier(parts[0].trim(), dialect),
            quote_identifier(parts[1].trim(), dialect)
        )
    } else if parts.len() == 3 && parts.iter().all(|p| !p.trim().is_empty()) {
        format!(
            "{}.{}.{}",
            quote_identifier(parts[0].trim(), dialect),
            quote_identifier(parts[1].trim(), dialect),
            quote_identifier(parts[2].trim(), dialect)
        )
    } else {
        quote_identifier(table_name, dialect)
    }
}

/// Converts RFC 3339 / ISO 8601 datetime strings (e.g. from PostgreSQL TIMESTAMPTZ)
/// into MySQL/MariaDB-compatible `YYYY-MM-DD HH:MM:SS[.ffffff]` format.
pub(crate) fn normalize_mysql_datetime_literal(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.len() < 19 || !trimmed.contains('T') {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        let utc = dt.with_timezone(&chrono::Utc);
        if utc.timestamp_subsec_micros() > 0 {
            return Some(utc.format("%Y-%m-%d %H:%M:%S%.6f").to_string());
        }
        return Some(utc.format("%Y-%m-%d %H:%M:%S").to_string());
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S%.f") {
        if ndt.and_utc().timestamp_subsec_micros() > 0 {
            return Some(ndt.format("%Y-%m-%d %H:%M:%S%.6f").to_string());
        }
        return Some(ndt.format("%Y-%m-%d %H:%M:%S").to_string());
    }
    None
}

fn is_datetime_column_type(target_type: Option<&str>) -> bool {
    let Some(dt) = target_type else {
        return false;
    };
    let lower = dt.to_ascii_lowercase();
    lower.contains("datetime") || lower.contains("timestamp")
}

/// Precomputed dialect flags for zero-allocation SQL literal formatting inside hot loops.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SqlLiteralDialect {
    pub is_sqlite: bool,
    pub is_mysql: bool,
    pub is_postgres: bool,
    pub is_mssql: bool,
    pub is_duckdb: bool,
    /// When true on MySQL/MariaDB, backslashes are escaped as `\\`.
    /// Set to `false` when the target session has `NO_BACKSLASH_ESCAPES` enabled.
    pub mysql_escape_backslash: bool,
    /// When true on PostgreSQL, emit `decode('<hex>', 'hex')` for bytea instead of `'\\x...'::bytea`
    /// so literals remain valid even if `standard_conforming_strings = off`.
    pub pg_scs_safe_bytea: bool,
}

impl SqlLiteralDialect {
    pub fn from_dialect(dialect: &str) -> Self {
        let contains_ci = |needle: &str| {
            let h = dialect.as_bytes();
            let n = needle.as_bytes();
            h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n))
        };
        let is_sqlite = contains_ci("sqlite");
        let is_mysql = contains_ci("mysql") || contains_ci("mariadb");
        let is_postgres = contains_ci("postgres");
        let is_mssql = contains_ci("mssql") || contains_ci("sqlserver") || contains_ci("tsql");
        let is_duckdb = contains_ci("duckdb");
        Self {
            is_sqlite,
            is_mysql,
            is_postgres,
            is_mssql,
            is_duckdb,
            mysql_escape_backslash: true,
            pg_scs_safe_bytea: false,
        }
    }

    pub fn with_mysql_escape_backslash(mut self, escape: bool) -> Self {
        self.mysql_escape_backslash = escape;
        self
    }

    pub fn with_pg_scs_safe_bytea(mut self, safe: bool) -> Self {
        self.pg_scs_safe_bytea = safe;
        self
    }
}

const HEX_UPPER: &[u8; 16] = b"0123456789ABCDEF";

/// Appends uppercase hex encoding of `bytes` directly to `buf` without per-byte allocations.
pub fn append_hex_upper(buf: &mut String, bytes: &[u8]) {
    buf.reserve(bytes.len() * 2);
    for &b in bytes {
        buf.push(HEX_UPPER[(b >> 4) as usize] as char);
        buf.push(HEX_UPPER[(b & 0x0F) as usize] as char);
    }
}

fn append_quoted_segment(buf: &mut String, s: &str, escape_backslash: bool, prefix: &str) {
    buf.push_str(prefix);
    buf.push('\'');
    for ch in s.chars() {
        match ch {
            '\'' => buf.push_str("''"),
            '\\' if escape_backslash => buf.push_str("\\\\"),
            _ => buf.push(ch),
        }
    }
    buf.push('\'');
}

/// Appends a single-quoted SQL text literal to `buf` according to dialect rules.
/// Handles NUL bytes (`\0`), MSSQL Unicode `N'...'`, PostgreSQL `E'...'` (safe under both
/// `standard_conforming_strings = on` and `off`), and MySQL `NO_BACKSLASH_ESCAPES`.
pub fn append_sql_text_literal(
    buf: &mut String,
    s: &str,
    d: SqlLiteralDialect,
    reject_pg_nul: bool,
) -> Result<(), AppError> {
    if s.as_bytes().contains(&0) {
        if d.is_postgres {
            if reject_pg_nul {
                return Err(AppError::InvalidInput(
                    "PostgreSQL text columns cannot store NUL (\\0) bytes".to_string(),
                ));
            }
            let stripped = s.replace('\0', "");
            return append_sql_text_literal(buf, &stripped, d, false);
        }
        if d.is_mysql && d.mysql_escape_backslash {
            buf.push('\'');
            for ch in s.chars() {
                match ch {
                    '\'' => buf.push_str("''"),
                    '\\' => buf.push_str("\\\\"),
                    '\0' => buf.push_str("\\0"),
                    _ => buf.push(ch),
                }
            }
            buf.push('\'');
            return Ok(());
        }
        if d.is_mysql {
            // MySQL with NO_BACKSLASH_ESCAPES: assemble with CONCAT(..., CHAR(0), ...)
            buf.push_str("CONCAT(");
            for (idx, part) in s.split('\0').enumerate() {
                if idx > 0 {
                    buf.push_str(", CHAR(0), ");
                }
                append_quoted_segment(buf, part, false, "");
            }
            buf.push(')');
            return Ok(());
        }
        if d.is_mssql {
            for (idx, part) in s.split('\0').enumerate() {
                if idx > 0 {
                    buf.push_str(" + NCHAR(0) + ");
                }
                append_quoted_segment(buf, part, false, "N");
            }
            return Ok(());
        }
        // SQLite / DuckDB
        let nul_fn = if d.is_duckdb {
            " || CHR(0) || "
        } else {
            " || CHAR(0) || "
        };
        for (idx, part) in s.split('\0').enumerate() {
            if idx > 0 {
                buf.push_str(nul_fn);
            }
            append_quoted_segment(buf, part, false, "");
        }
        return Ok(());
    }

    if d.is_mssql {
        append_quoted_segment(buf, s, false, "N");
    } else if d.is_postgres {
        if s.as_bytes().contains(&b'\\') {
            append_quoted_segment(buf, s, true, "E");
        } else {
            append_quoted_segment(buf, s, false, "");
        }
    } else if d.is_mysql {
        append_quoted_segment(buf, s, d.mysql_escape_backslash, "");
    } else {
        append_quoted_segment(buf, s, false, "");
    }
    Ok(())
}

/// Appends a `CellValue` formatted as a SQL literal directly into `buf` without intermediate
/// per-cell heap allocations. Returns an error only if `reject_pg_nul` is true and a PostgreSQL
/// text/JSON cell contains a NUL byte.
pub fn append_cell_value_sql_literal(
    buf: &mut String,
    val: &CellValue,
    d: SqlLiteralDialect,
    reject_pg_nul: bool,
) -> Result<(), AppError> {
    append_cell_value_sql_literal_typed(buf, val, d, reject_pg_nul, None)
}

pub fn append_cell_value_sql_literal_typed(
    buf: &mut String,
    val: &CellValue,
    d: SqlLiteralDialect,
    reject_pg_nul: bool,
    target_col_type: Option<&str>,
) -> Result<(), AppError> {
    use std::fmt::Write as _;
    match val {
        CellValue::Null => buf.push_str("NULL"),
        CellValue::Integer(i) => {
            let _ = write!(buf, "{}", i);
        }
        CellValue::Float(f) => {
            if f.is_finite() {
                let _ = write!(buf, "{}", f);
            } else {
                buf.push_str("NULL");
            }
        }
        CellValue::Boolean(b) => {
            if d.is_sqlite || d.is_mssql {
                buf.push(if *b { '1' } else { '0' });
            } else {
                buf.push_str(if *b { "TRUE" } else { "FALSE" });
            }
        }
        CellValue::Text(s) => {
            if d.is_mysql && is_datetime_column_type(target_col_type) {
                if let Some(normalized) = normalize_mysql_datetime_literal(s) {
                    return append_sql_text_literal(buf, &normalized, d, reject_pg_nul);
                }
            }
            append_sql_text_literal(buf, s, d, reject_pg_nul)?;
        }
        CellValue::Json(j) => {
            let s = j.to_string();
            append_sql_text_literal(buf, &s, d, reject_pg_nul)?;
        }
        CellValue::Bytes(b64) => {
            use base64::Engine;
            if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64) {
                if d.is_mssql {
                    buf.push_str("0x");
                    append_hex_upper(buf, &raw);
                } else if d.is_postgres {
                    if d.pg_scs_safe_bytea {
                        buf.push_str("decode('");
                        append_hex_upper(buf, &raw);
                        buf.push_str("', 'hex')");
                    } else {
                        buf.push_str("'\\x");
                        append_hex_upper(buf, &raw);
                        buf.push_str("'::bytea");
                    }
                } else {
                    buf.push_str("X'");
                    append_hex_upper(buf, &raw);
                    buf.push('\'');
                }
            } else {
                append_sql_text_literal(buf, b64, d, reject_pg_nul)?;
            }
        }
    }
    Ok(())
}

pub fn cell_value_to_sql_literal(val: &CellValue, dialect: &str) -> String {
    let d = SqlLiteralDialect::from_dialect(dialect);
    let mut buf = String::with_capacity(32);
    let _ = append_cell_value_sql_literal(&mut buf, val, d, false);
    buf
}

fn parse_dollar_tag_chars(chars: &[char], start: usize) -> Option<String> {
    if start >= chars.len() || chars[start] != '$' {
        return None;
    }
    let mut j = start + 1;
    if j < chars.len() && chars[j] == '$' {
        return Some("$$".to_string());
    }
    if j < chars.len() && (chars[j].is_ascii_alphabetic() || chars[j] == '_') {
        j += 1;
        while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
            j += 1;
        }
        if j < chars.len() && chars[j] == '$' {
            return Some(chars[start..=j].iter().collect());
        }
    }
    None
}

/// Dialect-aware streaming SQL statement lexer/splitter.
/// Properly handles:
/// - `DELIMITER` directives (e.g. `DELIMITER $$`)
/// - Dialect-appropriate backslash escapes (`\'` in MySQL, `E'...'` in Postgres/DuckDB)
/// - PostgreSQL/DuckDB dollar-quoted strings (`$$...$$`, `$tag$...$tag$`)
/// - `#` comments ONLY for MySQL (or unspecified generic scripts), preserving `#` operators/temp tables in Postgres/MSSQL
/// - Nested block comments in Postgres/DuckDB/MSSQL and `[...]` brackets in MSSQL/SQLite
/// - Bare `\r` line-comment termination
pub struct SqlScriptSplitterState {
    dialect: Option<SqlDialect>,
    filter_comment_only: bool,
    allow_delimiter_directive: bool,
    current_stmt: String,
    current_delimiter: String,
    in_single_quote: bool,
    single_quote_allows_backslash: bool,
    in_double_quote: bool,
    in_backtick: bool,
    in_bracket: bool,
    dollar_tag: Option<String>,
    block_comment_depth: usize,
}

impl SqlScriptSplitterState {
    pub fn new(dialect: Option<SqlDialect>) -> Self {
        Self {
            dialect,
            filter_comment_only: true,
            allow_delimiter_directive: true,
            current_stmt: String::new(),
            current_delimiter: ";".to_string(),
            in_single_quote: false,
            single_quote_allows_backslash: false,
            in_double_quote: false,
            in_backtick: false,
            in_bracket: false,
            dollar_tag: None,
            block_comment_depth: 0,
        }
    }

    pub fn new_raw(dialect: Option<SqlDialect>) -> Self {
        Self {
            filter_comment_only: false,
            allow_delimiter_directive: false,
            ..Self::new(dialect)
        }
    }

    fn allows_backslash_in_single(&self) -> bool {
        matches!(self.dialect, Some(SqlDialect::Mysql) | None)
    }

    fn allows_hash_comment(&self) -> bool {
        matches!(self.dialect, Some(SqlDialect::Mysql) | None)
    }

    fn allows_dollar_quote(&self) -> bool {
        matches!(
            self.dialect,
            Some(SqlDialect::Postgres) | Some(SqlDialect::Duckdb) | None
        )
    }

    fn allows_e_string(&self) -> bool {
        matches!(
            self.dialect,
            Some(SqlDialect::Postgres) | Some(SqlDialect::Duckdb) | None
        )
    }

    fn allows_nested_block_comment(&self) -> bool {
        matches!(
            self.dialect,
            Some(SqlDialect::Postgres) | Some(SqlDialect::Duckdb) | Some(SqlDialect::Mssql) | None
        )
    }

    fn allows_bracket_ident(&self) -> bool {
        matches!(
            self.dialect,
            Some(SqlDialect::Mssql) | Some(SqlDialect::Sqlite)
        )
    }

    fn in_any_literal_or_comment(&self) -> bool {
        self.in_single_quote
            || self.in_double_quote
            || self.in_backtick
            || self.in_bracket
            || self.dollar_tag.is_some()
            || self.block_comment_depth > 0
    }

    pub fn feed_line(&mut self, line: &str) -> Vec<String> {
        // Split on bare `\r` as well so single-line comments terminate cleanly on `\r`
        if line.contains('\r') {
            let mut all = Vec::new();
            let normalized = line.replace("\r\n", "\n");
            for sub in normalized.split(['\n', '\r']) {
                all.extend(self.feed_single_line(sub));
            }
            return all;
        }
        self.feed_single_line(line)
    }

    fn feed_single_line(&mut self, line: &str) -> Vec<String> {
        let mut completed = Vec::new();
        let trimmed_line = line.trim();

        // Check for DELIMITER directive outside quotes/comments (byte-safe for non-ASCII lines)
        if self.allow_delimiter_directive
            && !self.in_any_literal_or_comment()
            && trimmed_line
                .as_bytes()
                .get(..10)
                .map(|prefix| prefix.eq_ignore_ascii_case(b"DELIMITER "))
                .unwrap_or(false)
        {
            let parts: Vec<&str> = trimmed_line.split_whitespace().collect();
            if parts.len() >= 2 {
                self.current_delimiter = parts[1].to_string();
            }
            return completed;
        }

        // Check for PostgreSQL psql backslash meta-commands (e.g. \connect, \c, \echo, \set)
        // outside quotes/comments when no executable SQL has been accumulated yet.
        if self.allow_delimiter_directive
            && matches!(self.dialect, Some(SqlDialect::Postgres))
            && !self.in_any_literal_or_comment()
            && trimmed_line.starts_with('\\')
            && !is_executable_sql_for_dialect(&self.current_stmt, self.dialect)
        {
            self.current_stmt.clear();
            completed.push(trimmed_line.to_string());
            return completed;
        }

        let chars: Vec<char> = line.chars().collect();
        let len = chars.len();
        let delim_chars: Vec<char> = self.current_delimiter.chars().collect();
        let delim_len = delim_chars.len();
        let mut i = 0;

        while i < len {
            let c = chars[i];
            let next_c = chars.get(i + 1).copied();

            // 1. Inside block comment
            if self.block_comment_depth > 0 {
                if self.allows_nested_block_comment() && c == '/' && next_c == Some('*') {
                    self.block_comment_depth += 1;
                    self.current_stmt.push('/');
                    self.current_stmt.push('*');
                    i += 2;
                    continue;
                }
                if c == '*' && next_c == Some('/') {
                    self.block_comment_depth -= 1;
                    self.current_stmt.push('*');
                    self.current_stmt.push('/');
                    i += 2;
                    continue;
                }
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            // 2. Inside dollar-quoted string
            if let Some(ref tag) = self.dollar_tag {
                let tag_chars: Vec<char> = tag.chars().collect();
                let tlen = tag_chars.len();
                if i + tlen <= len && chars[i..i + tlen] == tag_chars[..] {
                    self.current_stmt.push_str(tag);
                    i += tlen;
                    self.dollar_tag = None;
                    continue;
                }
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            // 3. Inside single-quoted string
            if self.in_single_quote {
                if self.single_quote_allows_backslash && c == '\\' {
                    self.current_stmt.push(c);
                    if let Some(nc) = next_c {
                        self.current_stmt.push(nc);
                        i += 2;
                    } else {
                        i += 1;
                    }
                    continue;
                }
                if c == '\'' {
                    if next_c == Some('\'') {
                        self.current_stmt.push('\'');
                        self.current_stmt.push('\'');
                        i += 2;
                        continue;
                    }
                    self.in_single_quote = false;
                    self.single_quote_allows_backslash = false;
                    self.current_stmt.push(c);
                    i += 1;
                    continue;
                }
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            // 4. Inside double-quoted identifier/string
            if self.in_double_quote {
                if matches!(self.dialect, Some(SqlDialect::Mysql)) && c == '\\' {
                    self.current_stmt.push(c);
                    if let Some(nc) = next_c {
                        self.current_stmt.push(nc);
                        i += 2;
                    } else {
                        i += 1;
                    }
                    continue;
                }
                if c == '"' {
                    if next_c == Some('"') {
                        self.current_stmt.push('"');
                        self.current_stmt.push('"');
                        i += 2;
                        continue;
                    }
                    self.in_double_quote = false;
                }
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            // 5. Inside backtick identifier
            if self.in_backtick {
                if c == '`' {
                    if next_c == Some('`') {
                        self.current_stmt.push('`');
                        self.current_stmt.push('`');
                        i += 2;
                        continue;
                    }
                    self.in_backtick = false;
                }
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            // 6. Inside bracketed identifier [...]
            if self.in_bracket {
                if c == ']' {
                    if matches!(self.dialect, Some(SqlDialect::Mssql)) && next_c == Some(']') {
                        self.current_stmt.push(']');
                        self.current_stmt.push(']');
                        i += 2;
                        continue;
                    }
                    self.in_bracket = false;
                }
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            // 7. Check delimiter FIRST when custom delimiter is active (e.g. DELIMITER $$ vs dollar-quoting)
            if delim_len > 0 && i + delim_len <= len && chars[i..i + delim_len] == delim_chars[..] {
                let final_stmt = self.current_stmt.trim().to_string();
                self.current_stmt.clear();
                i += delim_len;
                if !final_stmt.is_empty()
                    && (!self.filter_comment_only
                        || is_executable_sql_for_dialect(&final_stmt, self.dialect))
                {
                    completed.push(final_stmt);
                }
                continue;
            }

            // 8. Start block comment
            if c == '/' && next_c == Some('*') {
                self.block_comment_depth = 1;
                self.current_stmt.push('/');
                self.current_stmt.push('*');
                i += 2;
                continue;
            }

            // 9. Line comment (-- always; # only when dialect permits)
            if (c == '-' && next_c == Some('-')) || (self.allows_hash_comment() && c == '#') {
                for &ch in &chars[i..] {
                    self.current_stmt.push(ch);
                }
                break;
            }

            // 10. PostgreSQL / DuckDB escape string E'...' / e'...'
            if self.allows_e_string()
                && (c == 'E' || c == 'e')
                && next_c == Some('\'')
                && (i == 0 || !(chars[i - 1].is_ascii_alphanumeric() || chars[i - 1] == '_'))
            {
                self.in_single_quote = true;
                self.single_quote_allows_backslash = true;
                self.current_stmt.push(c);
                self.current_stmt.push('\'');
                i += 2;
                continue;
            }

            // 11. Dollar-quoted string ($$...$$ or $tag$...$tag$)
            if self.allows_dollar_quote() && c == '$' {
                if let Some(tag) = parse_dollar_tag_chars(&chars, i) {
                    let tlen = tag.chars().count();
                    self.current_stmt.push_str(&tag);
                    self.dollar_tag = Some(tag);
                    i += tlen;
                    continue;
                }
            }

            // 12. Start quotes / identifiers
            if c == '\'' {
                self.in_single_quote = true;
                self.single_quote_allows_backslash = self.allows_backslash_in_single();
                self.current_stmt.push(c);
                i += 1;
                continue;
            }
            if c == '"' {
                self.in_double_quote = true;
                self.current_stmt.push(c);
                i += 1;
                continue;
            }
            if c == '`' {
                self.in_backtick = true;
                self.current_stmt.push(c);
                i += 1;
                continue;
            }
            if self.allows_bracket_ident() && c == '[' {
                self.in_bracket = true;
                self.current_stmt.push(c);
                i += 1;
                continue;
            }

            self.current_stmt.push(c);
            i += 1;
        }

        self.current_stmt.push('\n');
        completed
    }

    pub fn finish(self) -> Option<String> {
        let trailing = self.current_stmt.trim().to_string();
        if !trailing.is_empty()
            && (!self.filter_comment_only || is_executable_sql_for_dialect(&trailing, self.dialect))
        {
            Some(trailing)
        } else {
            None
        }
    }
}

/// Checks whether a statement string contains any executable SQL (i.e. not solely whitespace and comments).
pub fn is_executable_sql_for_dialect(stmt: &str, dialect: Option<SqlDialect>) -> bool {
    let allow_hash = matches!(dialect, Some(SqlDialect::Mysql) | None);
    let allow_mysql_conditional = matches!(dialect, Some(SqlDialect::Mysql) | None);
    let allow_nested_block = matches!(
        dialect,
        Some(SqlDialect::Postgres) | Some(SqlDialect::Duckdb) | Some(SqlDialect::Mssql) | None
    );
    let mut block_depth = 0usize;
    let mut in_mysql_cond = false;

    for line in stmt.split(['\n', '\r']) {
        let chars: Vec<char> = line.chars().collect();
        let len = chars.len();
        let mut i = 0;
        while i < len {
            let c = chars[i];
            let next_c = chars.get(i + 1).copied();

            if block_depth > 0 {
                if allow_nested_block && c == '/' && next_c == Some('*') {
                    block_depth += 1;
                    i += 2;
                    continue;
                }
                if c == '*' && next_c == Some('/') {
                    block_depth -= 1;
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }

            if in_mysql_cond && c == '*' && next_c == Some('/') {
                in_mysql_cond = false;
                i += 2;
                continue;
            }

            if c == '/' && next_c == Some('*') {
                // MySQL/MariaDB conditional comments (`/*!50001 ... */`, `/*M!100616 ... */`)
                // execute on matching server versions; inspect their interior instead of skipping.
                if allow_mysql_conditional && !in_mysql_cond {
                    let cond_prefix_len = if chars.get(i + 2) == Some(&'!') {
                        Some(3)
                    } else if chars.get(i + 2) == Some(&'M') && chars.get(i + 3) == Some(&'!') {
                        Some(4)
                    } else {
                        None
                    };
                    if let Some(prefix_len) = cond_prefix_len {
                        in_mysql_cond = true;
                        i += prefix_len;
                        while i < len && chars[i].is_ascii_digit() {
                            i += 1;
                        }
                        continue;
                    }
                }
                block_depth = 1;
                i += 2;
                continue;
            }

            if (c == '-' && next_c == Some('-')) || (allow_hash && c == '#') {
                break;
            }

            if !c.is_whitespace() {
                return true;
            }
            i += 1;
        }
    }
    false
}

/// Splits SQL script text into individual executable SQL statements using dialect-specific rules.
pub fn split_sql_script_for_dialect(content: &str, dialect: Option<SqlDialect>) -> Vec<String> {
    let mut splitter = SqlScriptSplitterState::new(dialect);
    let mut statements = Vec::new();
    for line in content.lines() {
        statements.extend(splitter.feed_line(line));
    }
    if let Some(trailing) = splitter.finish() {
        statements.push(trailing);
    }
    statements
}

/// Splits SQL text into raw non-empty statements (keeping comment-only fragments if present)
/// using the unified dialect-aware splitter.
pub fn split_raw_sql_statements(content: &str, dialect: Option<SqlDialect>) -> Vec<String> {
    let mut splitter = SqlScriptSplitterState::new_raw(dialect);
    let mut statements = Vec::new();
    for line in content.lines() {
        statements.extend(splitter.feed_line(line));
    }
    if let Some(trailing) = splitter.finish() {
        statements.push(trailing);
    }
    statements
}

/// Splits SQL script text into individual executable SQL statements.
/// Detects, tracks, and strips DELIMITER directives (e.g. `DELIMITER $$`).
pub fn split_sql_script(content: &str) -> Vec<String> {
    split_sql_script_for_dialect(content, None)
}

/// Parses a PostgreSQL `psql` `\connect <db>` or `\c <db>` meta-command, returning the target database name.
pub fn parse_psql_connect_directive(stmt: &str) -> Option<String> {
    let trimmed = stmt.trim();
    let rest = if let Some(r) = trimmed.strip_prefix("\\connect") {
        if !r.starts_with(char::is_whitespace) {
            return None;
        }
        r.trim()
    } else {
        let r = trimmed.strip_prefix("\\c")?;
        if !r.starts_with(char::is_whitespace) {
            return None;
        }
        r.trim()
    };

    for token in rest.split_whitespace() {
        if token.starts_with('-') {
            if token == "-" {
                return None;
            }
            continue;
        }
        let clean = token.trim_end_matches(';');
        let unquoted = if (clean.starts_with('"') && clean.ends_with('"') && clean.len() >= 2)
            || (clean.starts_with('\'') && clean.ends_with('\'') && clean.len() >= 2)
        {
            &clean[1..clean.len() - 1]
        } else {
            clean
        };
        let db = unquoted.trim();
        return if db.is_empty() || db == "-" {
            None
        } else {
            Some(db.to_string())
        };
    }
    None
}

/// Returns true if `stmt` is a `psql` backslash meta-command (e.g. `\echo`, `\set`, `\connect`).
pub fn is_psql_meta_command(stmt: &str, dialect: Option<SqlDialect>) -> bool {
    matches!(dialect, Some(SqlDialect::Postgres)) && stmt.trim_start().starts_with('\\')
}

/// Returns true if `stmt` cannot run inside a transaction block in the target dialect (e.g. PostgreSQL
/// `DROP DATABASE`, `CREATE DATABASE`, `ALTER DATABASE`, `VACUUM`, `CREATE/DROP INDEX CONCURRENTLY`, etc.).
pub fn is_non_transactional_sql(stmt: &str, dialect: Option<SqlDialect>) -> bool {
    if !matches!(dialect, Some(SqlDialect::Postgres)) {
        return false;
    }
    let stmts = crate::drivers::tokenize_sql_statements_for_dialect(stmt, SqlDialect::Postgres);
    stmts.iter().any(|tokens| {
        let first = tokens.first().map(|(w, _)| w.as_str());
        let second = tokens.get(1).map(|(w, _)| w.as_str());
        match (first, second) {
            (Some("CREATE" | "DROP" | "ALTER"), Some("DATABASE")) => true,
            (Some("CREATE" | "DROP"), Some("TABLESPACE")) => true,
            (Some("VACUUM"), _) => true,
            (Some("DISCARD"), Some("ALL")) => true,
            (Some("ALTER"), Some("SYSTEM")) => true,
            (Some("REINDEX"), Some("DATABASE" | "SYSTEM")) => true,
            (Some("REINDEX"), _) => tokens.iter().any(|(w, _)| w == "CONCURRENTLY"),
            (Some("CREATE" | "DROP"), Some("INDEX" | "UNIQUE")) => {
                tokens.iter().any(|(w, _)| w == "CONCURRENTLY")
            }
            (Some("CLUSTER"), None) => true,
            (Some("CLUSTER"), Some("VERBOSE")) => tokens.len() == 2,
            _ => false,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_splitter_handles_psql_connect_after_comments() {
        let script = r#"
-- Sample employee database
-- PostgreSQL version

DROP DATABASE IF EXISTS employees;
CREATE DATABASE employees;
\connect employees

SELECT 'CREATING DATABASE STRUCTURE' AS info;
CREATE TABLE employees (emp_no INT NOT NULL);
"#;
        let stmts = split_sql_script_for_dialect(script, Some(SqlDialect::Postgres));
        assert_eq!(stmts.len(), 5);
        assert!(stmts[0].contains("DROP DATABASE IF EXISTS employees"));
        assert_eq!(stmts[1], "CREATE DATABASE employees");
        assert_eq!(stmts[2], "\\connect employees");
        assert_eq!(stmts[3], "SELECT 'CREATING DATABASE STRUCTURE' AS info");
        assert_eq!(stmts[4], "CREATE TABLE employees (emp_no INT NOT NULL)");
    }

    #[test]
    fn test_parse_psql_connect_and_meta_commands() {
        assert_eq!(
            parse_psql_connect_directive("\\connect employees"),
            Some("employees".to_string())
        );
        assert_eq!(
            parse_psql_connect_directive("\\c \"my_db\" postgres"),
            Some("my_db".to_string())
        );
        assert_eq!(
            parse_psql_connect_directive("\\connect -reuse-previous=on app_db"),
            Some("app_db".to_string())
        );
        assert_eq!(parse_psql_connect_directive("\\connect -"), None);
        assert_eq!(parse_psql_connect_directive("SELECT 1"), None);

        assert!(is_psql_meta_command(
            "\\echo hello",
            Some(SqlDialect::Postgres)
        ));
        assert!(!is_psql_meta_command(
            "\\echo hello",
            Some(SqlDialect::Mysql)
        ));
        assert!(!is_psql_meta_command(
            "SELECT 1",
            Some(SqlDialect::Postgres)
        ));
    }

    #[test]
    fn test_is_non_transactional_sql_postgres() {
        let pg = Some(SqlDialect::Postgres);
        assert!(is_non_transactional_sql(
            "-- comment header\nDROP DATABASE IF EXISTS employees",
            pg
        ));
        assert!(is_non_transactional_sql("CREATE DATABASE employees", pg));
        assert!(is_non_transactional_sql("VACUUM ANALYZE employees", pg));
        assert!(is_non_transactional_sql(
            "CREATE INDEX CONCURRENTLY idx_emp ON employees(emp_no)",
            pg
        ));
        assert!(is_non_transactional_sql(
            "DROP INDEX CONCURRENTLY IF EXISTS idx_emp",
            pg
        ));
        assert!(is_non_transactional_sql(
            "ALTER SYSTEM SET work_mem = '64MB'",
            pg
        ));
        assert!(is_non_transactional_sql("DISCARD ALL", pg));
        assert!(is_non_transactional_sql("CLUSTER", pg));

        // Transactional statements should return false
        assert!(!is_non_transactional_sql(
            "CREATE TABLE employees (id INT)",
            pg
        ));
        assert!(!is_non_transactional_sql(
            "DROP TABLE IF EXISTS employees",
            pg
        ));
        assert!(!is_non_transactional_sql(
            "INSERT INTO employees VALUES (1)",
            pg
        ));
        assert!(!is_non_transactional_sql("CLUSTER employees", pg));

        // Non-postgres dialects should return false
        assert!(!is_non_transactional_sql(
            "DROP DATABASE IF EXISTS employees",
            Some(SqlDialect::Mysql)
        ));
    }

    #[test]
    fn test_is_executable_sql_mysql_conditional_comments() {
        let mysql = Some(SqlDialect::Mysql);

        // MySQL & MariaDB conditional comments with executable interior SQL must be preserved
        assert!(is_executable_sql_for_dialect(
            "/*!50001 CREATE VIEW v_active AS SELECT 1 */",
            mysql
        ));
        assert!(is_executable_sql_for_dialect(
            "/*!40014 SET FOREIGN_KEY_CHECKS=0 */",
            mysql
        ));
        assert!(is_executable_sql_for_dialect(
            "/*M!100616 SET @mariadb_var = 1 */",
            mysql
        ));
        assert!(is_executable_sql_for_dialect(
            "/*!50001\n  CREATE VIEW v AS SELECT 1\n*/",
            None
        ));

        // Splitter must also keep mysqldump conditional statements instead of dropping them
        let dump = "/*!40014 SET FOREIGN_KEY_CHECKS=0 */;\n/* regular comment */;\n/*!50001 CREATE VIEW v AS SELECT 1 */;\n/*!50000   */;";
        let stmts = split_sql_script_for_dialect(dump, mysql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("FOREIGN_KEY_CHECKS=0"));
        assert!(stmts[1].contains("CREATE VIEW v"));

        // Empty conditional comments and ordinary comments remain non-executable
        assert!(!is_executable_sql_for_dialect("/*!50000   */", mysql));
        assert!(!is_executable_sql_for_dialect("/*M!100616   */", mysql));
        assert!(!is_executable_sql_for_dialect("/*!   */", mysql));
        assert!(!is_executable_sql_for_dialect(
            "/* ordinary block comment */",
            mysql
        ));
        assert!(!is_executable_sql_for_dialect(
            "/*!50001 CREATE VIEW v AS SELECT 1 */",
            Some(SqlDialect::Postgres)
        ));
    }
}
