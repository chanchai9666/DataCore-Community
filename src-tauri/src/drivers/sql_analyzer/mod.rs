use crate::models::{DatabaseDriver, QueryResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlDialect {
    Postgres,
    Mysql,
    Sqlite,
    Duckdb,
    Mssql,
}

impl From<DatabaseDriver> for SqlDialect {
    fn from(driver: DatabaseDriver) -> Self {
        match driver {
            DatabaseDriver::Postgres => SqlDialect::Postgres,
            DatabaseDriver::Mysql | DatabaseDriver::Mariadb => SqlDialect::Mysql,
            DatabaseDriver::Sqlite => SqlDialect::Sqlite,
            DatabaseDriver::Duckdb => SqlDialect::Duckdb,
            DatabaseDriver::Mssql => SqlDialect::Mssql,
        }
    }
}

fn skip_block_comment(bytes: &[u8], start: usize, allow_nested: bool) -> usize {
    let len = bytes.len();
    let mut i = start + 2;
    let mut depth: usize = 1;
    while i < len && depth > 0 {
        if allow_nested && bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            depth += 1;
            i += 2;
            continue;
        }
        if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
            depth -= 1;
            i += 2;
            continue;
        }
        i += 1;
    }
    i
}

/// Extracts the target database name from the last `USE <db>` statement in a SQL batch
/// (for MySQL/MariaDB and MSSQL), stripping surrounding backticks, brackets, or double quotes.
pub(crate) fn extract_use_database(sql: &str, dialect: SqlDialect) -> Option<String> {
    if !matches!(dialect, SqlDialect::Mysql | SqlDialect::Mssql) {
        return None;
    }
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut last_db: Option<String> = None;
    let allow_nested_block_comment = matches!(dialect, SqlDialect::Mssql);

    while i < len {
        // Skip whitespace and semicolons
        while i < len && (bytes[i].is_ascii_whitespace() || bytes[i] == b';') {
            i += 1;
        }
        if i >= len {
            break;
        }
        // Skip comments
        if bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if matches!(dialect, SqlDialect::Mysql) && bytes[i] == b'#' {
            i += 1;
            while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i = skip_block_comment(bytes, i, allow_nested_block_comment);
            continue;
        }

        // Check for leading USE keyword
        if i + 3 <= len
            && bytes[i..i + 3].eq_ignore_ascii_case(b"USE")
            && (i + 3 == len || !(bytes[i + 3].is_ascii_alphanumeric() || bytes[i + 3] == b'_'))
        {
            let mut j = i + 3;
            while j < len && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < len {
                let parsed = match bytes[j] {
                    b'`' => {
                        j += 1;
                        let mut name = String::new();
                        let mut closed = false;
                        while j < len {
                            if bytes[j] == b'`' {
                                if j + 1 < len && bytes[j + 1] == b'`' {
                                    name.push('`');
                                    j += 2;
                                    continue;
                                }
                                closed = true;
                                j += 1;
                                break;
                            }
                            let ch = sql[j..].chars().next()?;
                            name.push(ch);
                            j += ch.len_utf8();
                        }
                        if closed && !name.is_empty() {
                            Some(name)
                        } else {
                            None
                        }
                    }
                    b'[' if matches!(dialect, SqlDialect::Mssql) => {
                        j += 1;
                        let mut name = String::new();
                        let mut closed = false;
                        while j < len {
                            if bytes[j] == b']' {
                                if j + 1 < len && bytes[j + 1] == b']' {
                                    name.push(']');
                                    j += 2;
                                    continue;
                                }
                                closed = true;
                                j += 1;
                                break;
                            }
                            let ch = sql[j..].chars().next()?;
                            name.push(ch);
                            j += ch.len_utf8();
                        }
                        if closed && !name.is_empty() {
                            Some(name)
                        } else {
                            None
                        }
                    }
                    b'"' => {
                        j += 1;
                        let mut name = String::new();
                        let mut closed = false;
                        while j < len {
                            if bytes[j] == b'"' {
                                if j + 1 < len && bytes[j + 1] == b'"' {
                                    name.push('"');
                                    j += 2;
                                    continue;
                                }
                                closed = true;
                                j += 1;
                                break;
                            }
                            let ch = sql[j..].chars().next()?;
                            name.push(ch);
                            j += ch.len_utf8();
                        }
                        if closed && !name.is_empty() {
                            Some(name)
                        } else {
                            None
                        }
                    }
                    _ => {
                        let start = j;
                        while j < len && !bytes[j].is_ascii_whitespace() && bytes[j] != b';' {
                            if bytes[j] == b'-' && j + 1 < len && bytes[j + 1] == b'-' {
                                break;
                            }
                            if bytes[j] == b'/' && j + 1 < len && bytes[j + 1] == b'*' {
                                break;
                            }
                            if matches!(dialect, SqlDialect::Mysql) && bytes[j] == b'#' {
                                break;
                            }
                            j += 1;
                        }
                        let raw = sql[start..j].trim();
                        if !raw.is_empty() {
                            Some(raw.to_string())
                        } else {
                            None
                        }
                    }
                };
                if let Some(db_name) = parsed {
                    last_db = Some(db_name);
                }
                i = j;
                continue;
            }
        }

        // Advance to next statement boundary
        while i < len && bytes[i] != b';' {
            if bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
                i += 2;
                while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
                continue;
            }
            if matches!(dialect, SqlDialect::Mysql) && bytes[i] == b'#' {
                i += 1;
                while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    i += 1;
                }
                continue;
            }
            if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                i = skip_block_comment(bytes, i, allow_nested_block_comment);
                continue;
            }
            if matches!(dialect, SqlDialect::Mssql) && bytes[i] == b'[' {
                i += 1;
                while i < len {
                    if bytes[i] == b']' {
                        if i + 1 < len && bytes[i + 1] == b']' {
                            i += 2;
                            continue;
                        }
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            if bytes[i] == b'\'' || bytes[i] == b'"' || bytes[i] == b'`' {
                let q = bytes[i];
                i += 1;
                while i < len {
                    if matches!(dialect, SqlDialect::Mysql) && q != b'`' && bytes[i] == b'\\' {
                        i = (i + 2).min(len);
                        continue;
                    }
                    if bytes[i] == q {
                        i += 1;
                        if i < len && bytes[i] == q {
                            i += 1;
                            continue;
                        }
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            i += 1;
        }
    }

    last_db
}

impl SqlDialect {
    pub fn from_driver_str(driver: &str) -> Self {
        match driver.trim().to_ascii_lowercase().as_str() {
            "mysql" | "mariadb" => SqlDialect::Mysql,
            "sqlite" | "sqlite3" => SqlDialect::Sqlite,
            "duckdb" => SqlDialect::Duckdb,
            "mssql" | "sqlserver" | "tsql" => SqlDialect::Mssql,
            _ => SqlDialect::Postgres,
        }
    }
}

/// Minimum estimated row count required before trusting fast metadata approximations
/// instead of running an exact `SELECT COUNT(*)`.
pub(crate) const APPROX_COUNT_THRESHOLD: u64 = 10_000;

/// Reconciles the reported `rows_affected` and `is_approximate_count` of a paged query
/// against the actual rows returned for the current page.
pub(crate) fn reconcile_page_row_count(
    res: &mut QueryResult,
    total_count: Option<u64>,
    is_approx: bool,
    limit: u32,
    offset: u32,
) {
    let fetched = res.rows.len();
    let limit_usize = limit as usize;
    let offset_usize = offset as usize;
    if fetched < limit_usize && (offset_usize == 0 || fetched > 0) {
        // Fewer rows returned than the page limit guarantees we reached the end of the result set.
        res.rows_affected = Some((offset_usize + fetched) as u64);
        res.is_approximate_count = None;
        return;
    }

    if let Some(count) = total_count {
        let min_possible = (offset_usize + fetched) as u64;
        if is_approx {
            res.rows_affected = Some(count.max(min_possible));
            res.is_approximate_count = Some(true);
        } else {
            res.rows_affected = Some(count);
            res.is_approximate_count = None;
        }
    }
}

fn parse_dollar_quote_tag(bytes: &[u8], start: usize) -> Option<usize> {
    if start >= bytes.len() || bytes[start] != b'$' {
        return None;
    }
    let mut j = start + 1;
    if j < bytes.len() && bytes[j] == b'$' {
        return Some(j + 1);
    }
    if j < bytes.len() && (bytes[j].is_ascii_alphabetic() || bytes[j] == b'_') {
        j += 1;
        while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b'$' {
            return Some(j + 1);
        }
    }
    None
}

/// Extracts uppercase SQL identifier/keyword tokens per statement using dialect-specific lexing rules,
/// skipping comments and string/identifier literals accurately.
pub(crate) fn tokenize_sql_statements_for_dialect(
    sql: &str,
    dialect: SqlDialect,
) -> Vec<Vec<(String, usize)>> {
    tokenize_sql_statements_for_dialect_with_options(sql, dialect, false)
}

pub(crate) fn tokenize_sql_statements_for_dialect_with_options(
    sql: &str,
    dialect: SqlDialect,
    no_backslash_escapes: bool,
) -> Vec<Vec<(String, usize)>> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut paren_depth: usize = 0;
    let mut statements: Vec<Vec<(String, usize)>> = vec![Vec::new()];
    let mut in_mysql_conditional_comment = false;

    let allows_backslash_in_single = matches!(dialect, SqlDialect::Mysql) && !no_backslash_escapes;
    let allows_backslash_in_double = matches!(dialect, SqlDialect::Mysql) && !no_backslash_escapes;
    let allows_hash_comment = matches!(dialect, SqlDialect::Mysql);
    let allows_dollar_quote = matches!(dialect, SqlDialect::Postgres | SqlDialect::Duckdb);
    let allows_e_string = matches!(dialect, SqlDialect::Postgres | SqlDialect::Duckdb);
    let allows_nested_block_comment = matches!(
        dialect,
        SqlDialect::Postgres | SqlDialect::Duckdb | SqlDialect::Mssql
    );
    let allows_bracket_ident = matches!(dialect, SqlDialect::Mssql | SqlDialect::Sqlite);

    while i < len {
        let b = bytes[i];

        // Skip whitespace
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }

        // Closing */ for an active MySQL executable conditional comment /*! ... */
        if in_mysql_conditional_comment && b == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
            in_mysql_conditional_comment = false;
            i += 2;
            continue;
        }

        // Single-line comment --
        if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }

        // MySQL single-line comment #
        if allows_hash_comment && b == b'#' {
            i += 1;
            while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }

        // Block comment /* ... */ (with MySQL executable /*! ... */ support)
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            if matches!(dialect, SqlDialect::Mysql) && i + 2 < len && bytes[i + 2] == b'!' {
                // MySQL conditional comment executes its body: consume /*! and optional version digits
                i += 3;
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                in_mysql_conditional_comment = true;
                continue;
            }
            i += 2;
            let mut depth: usize = 1;
            while i < len && depth > 0 {
                if allows_nested_block_comment
                    && bytes[i] == b'/'
                    && i + 1 < len
                    && bytes[i + 1] == b'*'
                {
                    depth += 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                    continue;
                }
                i += 1;
            }
            continue;
        }

        // PostgreSQL / DuckDB dollar-quoted string: $$...$$ or $tag$...$tag$
        if allows_dollar_quote && b == b'$' {
            if let Some(tag_end) = parse_dollar_quote_tag(bytes, i) {
                let tag = &bytes[i..tag_end];
                i = tag_end;
                while i + tag.len() <= len {
                    if &bytes[i..i + tag.len()] == tag {
                        i += tag.len();
                        break;
                    }
                    i += 1;
                }
                continue;
            }
        }

        // PostgreSQL / DuckDB escape string constant: E'...' / e'...'
        if allows_e_string
            && (b == b'E' || b == b'e')
            && i + 1 < len
            && bytes[i + 1] == b'\''
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
        {
            i += 2; // skip E'
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // MSSQL / SQLite bracketed identifier: [...]
        if allows_bracket_ident && b == b'[' {
            i += 1;
            while i < len {
                if bytes[i] == b']' {
                    if matches!(dialect, SqlDialect::Mssql) && i + 1 < len && bytes[i + 1] == b']' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // String / identifier literals ('...', "...", `...`)
        if b == b'\'' || b == b'"' || b == b'`' {
            let quote = b;
            let use_backslash = (quote == b'\'' && allows_backslash_in_single)
                || (quote == b'"' && allows_backslash_in_double);
            i += 1;
            let content_start = i;
            let mut content_end = i;
            while i < len {
                if use_backslash && bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    if i + 1 < len && bytes[i + 1] == quote {
                        i += 2; // doubled quote escape
                        continue;
                    }
                    content_end = i;
                    i += 1;
                    break;
                }
                i += 1;
            }
            if matches!(dialect, SqlDialect::Postgres)
                && quote == b'"'
                && &bytes[content_start..content_end] == b"set_config"
            {
                if let Some(cur) = statements.last_mut() {
                    cur.push(("SET_CONFIG".to_string(), paren_depth));
                }
            }
            continue;
        }

        // Track parentheses depth
        if b == b'(' {
            paren_depth += 1;
            i += 1;
            continue;
        }
        if b == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            i += 1;
            continue;
        }

        // Statement separator
        if b == b';' {
            if !statements.last().map(|s| s.is_empty()).unwrap_or(true) {
                statements.push(Vec::new());
            }
            i += 1;
            continue;
        }

        // Word/identifier token
        if b.is_ascii_alphanumeric() || b == b'_' {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let word = sql[start..i].to_ascii_uppercase();
            // T-SQL GO batch separator splits statements
            if matches!(dialect, SqlDialect::Mssql) && paren_depth == 0 && word == "GO" {
                if !statements.last().map(|s| s.is_empty()).unwrap_or(true) {
                    statements.push(Vec::new());
                }
                continue;
            }
            if let Some(cur) = statements.last_mut() {
                cur.push((word, paren_depth));
            }
            continue;
        }

        i += 1;
    }

    statements.into_iter().filter(|s| !s.is_empty()).collect()
}

fn is_write_keyword(word: &str) -> bool {
    matches!(
        word,
        "INSERT"
            | "UPDATE"
            | "DELETE"
            | "DROP"
            | "ALTER"
            | "CREATE"
            | "TRUNCATE"
            | "REPLACE"
            | "MERGE"
            | "UPSERT"
            | "GRANT"
            | "REVOKE"
    )
}

fn is_read_only_blocked_leading_keyword(word: &str) -> bool {
    matches!(
        word,
        "SET"
            | "DO"
            | "PRAGMA"
            | "EXEC"
            | "EXECUTE"
            | "CALL"
            | "COPY"
            | "ATTACH"
            | "DETACH"
            | "VACUUM"
            | "REINDEX"
            | "LOAD"
            | "EXPORT"
            | "IMPORT"
            | "COMMENT"
            | "LOCK"
            | "RENAME"
            | "RESET"
            | "DISCARD"
            | "PREPARE"
            | "DEALLOCATE"
            | "LISTEN"
            | "NOTIFY"
            | "CLUSTER"
            | "REFRESH"
            | "CHECKPOINT"
            | "ANALYZE"
            | "OPTIMIZE"
            | "REPAIR"
            | "FLUSH"
            | "PURGE"
            | "KILL"
            | "HANDLER"
            | "BULK"
            | "DBCC"
            | "SHUTDOWN"
            | "RECONFIGURE"
            | "BACKUP"
            | "RESTORE"
            | "INSTALL"
            | "UNINSTALL"
            | "DENY"
            | "ENABLE"
            | "DISABLE"
            | "WRITETEXT"
            | "UPDATETEXT"
            | "RECEIVE"
    )
}

fn has_read_write_mode_tokens(stmt: &[(String, usize)]) -> bool {
    stmt.windows(2)
        .any(|w| w[0].0 == "READ" && w[1].0 == "WRITE")
}

/// Shared TTL-backed cache for per-table primary-key / auto-increment column flags.
pub(crate) const PK_META_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(60);
pub(crate) type PkMetaFlags = std::collections::HashMap<String, (bool, bool)>;
pub(crate) type PkMetaEntry = (std::time::Instant, PkMetaFlags);
pub(crate) type PkMetaCache =
    std::sync::Arc<tokio::sync::Mutex<std::collections::HashMap<String, PkMetaEntry>>>;

pub(crate) async fn get_cached_pk_meta(
    cache: &PkMetaCache,
    key: &str,
    ttl: std::time::Duration,
) -> Option<PkMetaFlags> {
    let mut guard = cache.lock().await;
    if let Some((inserted_at, flags)) = guard.get(key) {
        if inserted_at.elapsed() < ttl {
            return Some(flags.clone());
        }
        guard.remove(key);
    }
    None
}

pub(crate) async fn put_cached_pk_meta(cache: &PkMetaCache, key: String, flags: PkMetaFlags) {
    cache
        .lock()
        .await
        .insert(key, (std::time::Instant::now(), flags));
}

/// Result of a single-pass dialect-aware SQL analysis (`P-07`), avoiding redundant tokenization
/// across query routing, read-only guards, transaction tracking, and DDL cache invalidation.
#[derive(Debug, Clone)]
pub(crate) struct AnalyzedSql {
    #[allow(dead_code)]
    pub statement_count: usize,
    pub is_write: bool,
    pub is_ddl_or_session_change: bool,
    pub tx_transition: Option<bool>,
    pub use_database: Option<String>,
    pub is_streaming_read_eligible: bool,
}

pub(crate) fn is_sqlx_disconnect_error(err: &sqlx::Error) -> bool {
    matches!(
        err,
        sqlx::Error::Io(_)
            | sqlx::Error::Protocol(_)
            | sqlx::Error::PoolTimedOut
            | sqlx::Error::PoolClosed
    )
}

pub(crate) fn should_retry_after_disconnect(
    dialect: SqlDialect,
    auto_reconnect: bool,
    was_in_tx: bool,
    is_disconnect: bool,
    sql: &str,
) -> bool {
    if !auto_reconnect || was_in_tx || !is_disconnect {
        return false;
    }
    !AnalyzedSql::analyze(sql, dialect).is_write
        && !is_read_only_blocked_sql_for_dialect(sql, dialect)
}

impl AnalyzedSql {
    pub(crate) fn analyze(sql: &str, dialect: SqlDialect) -> Self {
        let statements = tokenize_sql_statements_for_dialect(sql, dialect);
        let statement_count = statements.len();
        let is_write = is_write_tokens(&statements, dialect);
        let is_ddl_or_session_change = is_ddl_or_session_change_tokens(&statements);
        let tx_transition = tx_transition_from_tokens(&statements, dialect);
        let has_use = statements
            .iter()
            .any(|s| s.first().is_some_and(|(w, _)| w == "USE"));
        let use_database = if has_use {
            extract_use_database(sql, dialect)
        } else {
            None
        };
        let is_streaming_read_eligible = statement_count == 1
            && statements[0].first().is_some_and(|(w, _)| {
                matches!(
                    w.as_str(),
                    "SELECT"
                        | "WITH"
                        | "SHOW"
                        | "PRAGMA"
                        | "EXPLAIN"
                        | "DESCRIBE"
                        | "DESC"
                        | "VALUES"
                )
            })
            && !is_write
            && tx_transition.is_none()
            && use_database.is_none();

        Self {
            statement_count,
            is_write,
            is_ddl_or_session_change,
            tx_transition,
            use_database,
            is_streaming_read_eligible,
        }
    }
}

pub(crate) fn is_ddl_or_session_change_tokens(statements: &[Vec<(String, usize)>]) -> bool {
    statements.iter().any(|stmt| {
        stmt.first().is_some_and(|(w, _)| {
            matches!(
                w.as_str(),
                "CREATE"
                    | "ALTER"
                    | "DROP"
                    | "RENAME"
                    | "TRUNCATE"
                    | "SET"
                    | "USE"
                    | "ATTACH"
                    | "DETACH"
            )
        })
    })
}

pub(crate) fn should_invalidate_pk_cache_for_sql(sql: &str, dialect: SqlDialect) -> bool {
    let stmts = tokenize_sql_statements_for_dialect(sql, dialect);
    is_ddl_or_session_change_tokens(&stmts)
}

fn is_write_tokens(statements: &[Vec<(String, usize)>], dialect: SqlDialect) -> bool {
    for stmt in statements {
        let Some((first_word, _)) = stmt.first() else {
            continue;
        };
        if is_write_keyword(first_word) {
            return true;
        }
        if first_word == "WITH" && stmt.iter().any(|(w, _)| is_write_keyword(w)) {
            return true;
        }
        if stmt
            .iter()
            .any(|(w, depth)| *depth == 0 && (w == "INTO" || w == "OUTFILE" || w == "DUMPFILE"))
        {
            return true;
        }
        // T-SQL permits multiple statements in a batch without semicolons (e.g. "SELECT 1\nDELETE FROM t")
        if matches!(dialect, SqlDialect::Mssql)
            && stmt
                .iter()
                .any(|(w, depth)| *depth == 0 && is_write_keyword(w))
        {
            return true;
        }
    }
    false
}

/// Returns true if any SQL statement in the batch performs a write/DDL/DCL operation
/// under the specified SQL dialect, including CTE writes (`WITH ... DELETE/UPDATE/INSERT`),
/// `SELECT ... INTO`, and T-SQL semicolon-less batches.
pub(crate) fn is_write_sql_for_dialect(sql: &str, dialect: SqlDialect) -> bool {
    let stmts = tokenize_sql_statements_for_dialect(sql, dialect);
    is_write_tokens(&stmts, dialect)
}

/// Skips ASCII whitespace and SQLite comments (`--...\n`, `/*...*/`).
/// Returns `None` if a block comment is unterminated (fail-closed).
mod sqlite_pragma;

use sqlite_pragma::{is_safe_read_only_sqlite_pragma_raw, skip_sqlite_ws_and_comments};

pub(crate) fn tx_transition_from_tokens(
    statements: &[Vec<(String, usize)>],
    dialect: SqlDialect,
) -> Option<bool> {
    let mut state: Option<bool> = None;
    for stmt in statements {
        let Some((first, _)) = stmt.first() else {
            continue;
        };
        match first.as_str() {
            "BEGIN" => {
                // `BEGIN ATOMIC` is a SQL function body, not a transaction start
                if stmt.get(1).map(|(w, _)| w.as_str()) != Some("ATOMIC") {
                    state = Some(true);
                }
            }
            "START" => {
                if stmt.get(1).map(|(w, _)| w.as_str()) == Some("TRANSACTION") {
                    state = Some(true);
                }
            }
            "COMMIT" | "END" => {
                state = Some(false);
            }
            "ROLLBACK" => {
                let second = stmt.get(1).map(|(w, _)| w.as_str());
                let third = stmt.get(2).map(|(w, _)| w.as_str());
                let is_savepoint_rollback = if matches!(dialect, SqlDialect::Mssql) {
                    // T-SQL: `ROLLBACK` / `ROLLBACK TRANSACTION` / `ROLLBACK TRAN` / `ROLLBACK WORK`
                    // end the transaction, whereas `ROLLBACK [TRANSACTION|TRAN] <savepoint_name>`
                    // rolls back only to the savepoint and keeps the outer transaction open.
                    if stmt.len() == 1 {
                        false
                    } else if matches!(second, Some("TRANSACTION") | Some("TRAN") | Some("WORK")) {
                        stmt.len() > 2
                    } else {
                        true
                    }
                } else {
                    second == Some("TO")
                        || (matches!(second, Some("TRANSACTION") | Some("WORK"))
                            && third == Some("TO"))
                };
                if !is_savepoint_rollback {
                    state = Some(false);
                }
            }
            _ => {}
        }
    }
    state
}

/// Detects whether a SQL batch explicitly begins (`Some(true)`) or ends (`Some(false)`)
/// a transaction. `ROLLBACK TO [SAVEPOINT] ...` does NOT end the enclosing transaction.
pub(crate) fn sql_transaction_transition(sql: &str, dialect: SqlDialect) -> Option<bool> {
    let stmts = tokenize_sql_statements_for_dialect(sql, dialect);
    tx_transition_from_tokens(&stmts, dialect)
}

/// Returns true if any SQL statement in the batch must be blocked in Read-Only mode
/// under the specified SQL dialect.
pub(crate) fn is_read_only_blocked_sql_for_dialect(sql: &str, dialect: SqlDialect) -> bool {
    if matches!(dialect, SqlDialect::Mysql) {
        // Fail closed across both MySQL backslash-escape modes (default and NO_BACKSLASH_ESCAPES).
        return is_read_only_blocked_for_tokens(
            sql,
            dialect,
            &tokenize_sql_statements_for_dialect_with_options(sql, dialect, false),
        ) || is_read_only_blocked_for_tokens(
            sql,
            dialect,
            &tokenize_sql_statements_for_dialect_with_options(sql, dialect, true),
        );
    }
    let tokenized_stmts = tokenize_sql_statements_for_dialect(sql, dialect);
    is_read_only_blocked_for_tokens(sql, dialect, &tokenized_stmts)
}

fn is_read_only_blocked_for_tokens(
    sql: &str,
    dialect: SqlDialect,
    tokenized_stmts: &[Vec<(String, usize)>],
) -> bool {
    if is_write_tokens(tokenized_stmts, dialect) {
        return true;
    }
    let sqlite_raw_stmts: Option<Vec<String>> = if matches!(dialect, SqlDialect::Sqlite) {
        let mut raw = Vec::new();
        for s in crate::drivers::sqlite::split_sql_statements(sql) {
            match skip_sqlite_ws_and_comments(&s, 0) {
                Some(pos) if pos < s.len() => raw.push(s),
                Some(_) => {}
                None => return true, // Unterminated block comment -> fail closed
            }
        }
        Some(raw)
    } else {
        None
    };

    for (stmt_idx, stmt) in tokenized_stmts.iter().enumerate() {
        let Some((first_word, _)) = stmt.first() else {
            continue;
        };
        if first_word == "PRAGMA" && matches!(dialect, SqlDialect::Sqlite) {
            if let Some(ref raw_stmts) = sqlite_raw_stmts {
                if raw_stmts.len() == tokenized_stmts.len()
                    && is_safe_read_only_sqlite_pragma_raw(&raw_stmts[stmt_idx])
                {
                    continue;
                }
            }
            return true;
        }
        if is_read_only_blocked_leading_keyword(first_word) {
            return true;
        }
        // Block PostgreSQL set_config() session mutation calls (e.g. disabling default_transaction_read_only)
        if stmt.iter().any(|(w, _)| w == "SET_CONFIG") {
            return true;
        }
        // Block BEGIN READ WRITE / START TRANSACTION READ WRITE / compound BEGIN ... <write/blocked>
        if (first_word == "BEGIN" || first_word == "START")
            && (has_read_write_mode_tokens(stmt)
                || stmt
                    .iter()
                    .skip(1)
                    .any(|(w, _)| is_write_keyword(w) || is_read_only_blocked_leading_keyword(w)))
        {
            return true;
        }
        // Block EXPLAIN ANALYZE / EXPLAIN (ANALYZE ...) and EXPLAIN over write/blocked statements
        if first_word == "EXPLAIN"
            && stmt.iter().skip(1).any(|(w, _)| {
                w == "ANALYZE"
                    || w == "ANALYSE"
                    || is_write_keyword(w)
                    || is_read_only_blocked_leading_keyword(w)
            })
        {
            return true;
        }
        // T-SQL permits semicolon-less batches: block any top-level session-mutating/admin keyword
        if matches!(dialect, SqlDialect::Mssql) {
            if stmt.iter().any(|(w, depth)| {
                *depth == 0 && (is_write_keyword(w) || is_read_only_blocked_leading_keyword(w))
            }) {
                return true;
            }
            if has_read_write_mode_tokens(stmt) {
                return true;
            }
        }
    }
    false
}

/// Dialect-agnostic conservative read-only check (fails closed across Postgres, MySQL, and MSSQL).
pub(crate) fn is_read_only_blocked_sql(sql: &str) -> bool {
    is_read_only_blocked_sql_for_dialect(sql, SqlDialect::Postgres)
        || is_read_only_blocked_sql_for_dialect(sql, SqlDialect::Mysql)
        || is_read_only_blocked_sql_for_dialect(sql, SqlDialect::Mssql)
}

/// Scans `sql` using PostgreSQL lexical rules (nested block comments, `--` comments,
/// `$tag$...$tag$` dollar-quotes, `E'...'` escape strings, `'...'` and `"..."`) and verifies
/// that all literals/comments are terminated and parentheses `(...)` are strictly balanced
/// without ever dipping below depth 0.
fn has_strictly_balanced_pg_parens(sql: &str) -> bool {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut paren_depth: usize = 0;

    while i < len {
        let b = bytes[i];

        if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }

        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            let mut depth: usize = 1;
            while i < len && depth > 0 {
                if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                    continue;
                }
                i += 1;
            }
            if depth > 0 {
                return false;
            }
            continue;
        }

        if b == b'$' {
            if let Some(tag_end) = parse_dollar_quote_tag(bytes, i) {
                let tag = &bytes[i..tag_end];
                i = tag_end;
                let mut closed = false;
                while i + tag.len() <= len {
                    if &bytes[i..i + tag.len()] == tag {
                        i += tag.len();
                        closed = true;
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    return false;
                }
                continue;
            }
        }

        if (b == b'E' || b == b'e')
            && i + 1 < len
            && bytes[i + 1] == b'\''
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
        {
            i += 2;
            let mut closed = false;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return false;
            }
            continue;
        }

        if b == b'\'' || b == b'"' {
            let quote = b;
            i += 1;
            let mut closed = false;
            while i < len {
                if bytes[i] == quote {
                    if i + 1 < len && bytes[i + 1] == quote {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return false;
            }
            continue;
        }

        if b == b'(' {
            paren_depth += 1;
        } else if b == b')' {
            if paren_depth == 0 {
                return false;
            }
            paren_depth -= 1;
        }

        i += 1;
    }

    paren_depth == 0
}

/// Validates that a SQL query wrapped in PostgreSQL `COPY (<sql>) TO STDOUT`:
/// 1. Has strictly balanced parentheses and terminated literals/comments (prevents `)` breakout)
/// 2. Contains exactly one statement starting with `SELECT`, `VALUES`, `TABLE`, or `WITH`
/// 3. Is strictly read-only (blocks writable CTEs, DML, DDL, `COPY`, `DO`, `CALL`, etc.)
pub(crate) fn validate_postgres_copy_out_query(sql: &str) -> Result<(), crate::error::AppError> {
    let trimmed = sql.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err(crate::error::AppError::InvalidInput(
            "Export SQL query cannot be empty.".to_string(),
        ));
    }

    if !has_strictly_balanced_pg_parens(trimmed) {
        return Err(crate::error::AppError::InvalidInput(
            "Invalid SQL for PostgreSQL COPY: unbalanced parentheses or unterminated literal/comment."
                .to_string(),
        ));
    }

    let stmts = tokenize_sql_statements_for_dialect(trimmed, SqlDialect::Postgres);
    if stmts.len() != 1 {
        return Err(crate::error::AppError::InvalidInput(
            "PostgreSQL native COPY export only supports a single SQL statement.".to_string(),
        ));
    }

    let tokens = &stmts[0];
    let first = tokens.first().map(|(w, _)| w.as_str()).unwrap_or("");
    if !matches!(first, "SELECT" | "VALUES" | "TABLE" | "WITH") {
        return Err(crate::error::AppError::InvalidInput(format!(
            "PostgreSQL native COPY export requires a read-only SELECT/VALUES/TABLE query (found '{}').",
            first
        )));
    }

    if is_read_only_blocked_sql_for_dialect(trimmed, SqlDialect::Postgres)
        || tokens
            .iter()
            .any(|(w, _)| is_write_keyword(w) || matches!(w.as_str(), "COPY" | "DO" | "CALL"))
    {
        return Err(crate::error::AppError::InvalidInput(
            "PostgreSQL native COPY export does not allow data-modifying statements or writable CTEs."
                .to_string(),
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests;
