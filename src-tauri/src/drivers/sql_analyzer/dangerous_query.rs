use super::{tokenize_sql_statements_for_dialect_with_options, SqlDialect};

/// Detects destructive SQL statements (DROP, TRUNCATE, unbounded/tautological DELETE or UPDATE,
/// or EXPLAIN ANALYZE wrapping any of them) for the given SQL dialect.
/// Fails closed across MySQL backslash-escape modes and across dialects when `dialect` is `None`.
pub(crate) fn detect_dangerous_sql_for_dialect(
    sql: &str,
    dialect: Option<SqlDialect>,
) -> Option<String> {
    if sql.trim().is_empty() {
        return None;
    }

    match dialect {
        Some(SqlDialect::Mysql) => detect_for_dialect(sql, SqlDialect::Mysql, false)
            .or_else(|| detect_for_dialect(sql, SqlDialect::Mysql, true)),
        Some(d) => detect_for_dialect(sql, d, false),
        None => detect_for_dialect(sql, SqlDialect::Postgres, false)
            .or_else(|| detect_for_dialect(sql, SqlDialect::Mysql, false))
            .or_else(|| detect_for_dialect(sql, SqlDialect::Mysql, true)),
    }
}

fn detect_for_dialect(
    sql: &str,
    dialect: SqlDialect,
    no_backslash_escapes: bool,
) -> Option<String> {
    let stmts =
        tokenize_sql_statements_for_dialect_with_options(sql, dialect, no_backslash_escapes);
    let raw_stmts = split_raw_statements(sql, dialect, no_backslash_escapes);

    for (idx, tokens) in stmts.iter().enumerate() {
        let Some((first_word, _)) = tokens.first() else {
            continue;
        };

        let effective_tokens: &[(String, usize)] = if first_word == "EXPLAIN" {
            let has_analyze = tokens
                .iter()
                .skip(1)
                .any(|(w, _)| w == "ANALYZE" || w == "ANALYSE");
            if !has_analyze {
                continue;
            }
            unwrap_explain_tokens(tokens)
        } else {
            tokens.as_slice()
        };

        if let Some(reason) = check_drop_or_truncate(effective_tokens) {
            return Some(reason);
        }

        let raw_stmt = raw_stmts.get(idx).map(String::as_str).unwrap_or(sql);
        if let Some(reason) =
            check_unbounded_dml(effective_tokens, raw_stmt, dialect, no_backslash_escapes)
        {
            return Some(reason);
        }
    }

    None
}

fn unwrap_explain_tokens(tokens: &[(String, usize)]) -> &[(String, usize)] {
    // Skip `EXPLAIN`, optional parenthesized options `(ANALYZE, BUFFERS)`, `ANALYZE`/`ANALYSE`,
    // `QUERY PLAN`, `FORMAT` ... until we hit the actual statement keyword.
    let mut i = 1;
    while i < tokens.len() {
        let (ref w, depth) = tokens[i];
        if depth > 0 {
            i += 1;
            continue;
        }
        if matches!(
            w.as_str(),
            "ANALYZE"
                | "ANALYSE"
                | "VERBOSE"
                | "COSTS"
                | "BUFFERS"
                | "TIMING"
                | "QUERY"
                | "PLAN"
                | "FORMAT"
                | "TEXT"
                | "JSON"
                | "XML"
                | "YAML"
        ) {
            i += 1;
            continue;
        }
        break;
    }
    &tokens[i..]
}

fn check_drop_or_truncate(tokens: &[(String, usize)]) -> Option<String> {
    for i in 0..tokens.len() {
        let (ref word, _) = tokens[i];
        if word == "DROP" {
            if let Some((next, _)) = tokens.get(i + 1) {
                if matches!(next.as_str(), "DATABASE" | "SCHEMA" | "TABLE" | "VIEW") {
                    return Some(format!("Destructive DROP {} command detected", next));
                }
                if next == "MATERIALIZED"
                    && tokens.get(i + 2).map(|(w, _)| w.as_str()) == Some("VIEW")
                {
                    return Some("Destructive DROP MATERIALIZED VIEW command detected".to_string());
                }
            }
        } else if word == "TRUNCATE" {
            return Some("TRUNCATE command detected".to_string());
        }
    }
    None
}

fn check_unbounded_dml(
    tokens: &[(String, usize)],
    raw_stmt: &str,
    dialect: SqlDialect,
    no_backslash_escapes: bool,
) -> Option<String> {
    let mut has_delete = false;
    let mut has_update = false;

    for (i, (word, depth)) in tokens.iter().enumerate() {
        let prev_is_on = i > 0 && tokens[i - 1].0 == "ON";
        if prev_is_on {
            continue;
        }
        if word == "DELETE" {
            has_delete = true;
            let has_where = tokens[i + 1..]
                .iter()
                .any(|(w, d)| *d == *depth && w == "WHERE");
            if !has_where {
                return Some("DELETE statement without WHERE clause detected".to_string());
            }
        } else if word == "UPDATE" {
            if let Some(set_rel_idx) = tokens[i + 1..]
                .iter()
                .position(|(w, d)| *d == *depth && w == "SET")
            {
                has_update = true;
                let after_set = &tokens[i + 1 + set_rel_idx + 1..];
                let has_where = after_set.iter().any(|(w, d)| *d == *depth && w == "WHERE");
                if !has_where {
                    return Some("UPDATE statement without WHERE clause detected".to_string());
                }
            }
        }
    }

    if has_delete || has_update {
        for where_body in extract_where_bodies(raw_stmt, dialect, no_backslash_escapes) {
            if is_tautological_where(&where_body) {
                let kind = if has_delete { "DELETE" } else { "UPDATE" };
                return Some(format!(
                    "{} statement with tautological WHERE clause detected",
                    kind
                ));
            }
        }
    }

    None
}

/// Splits raw SQL into statement slices using dialect comment/quote rules.
fn split_raw_statements(sql: &str, dialect: SqlDialect, no_backslash_escapes: bool) -> Vec<String> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut start = 0;
    let mut out = Vec::new();
    let mut in_mysql_cond = false;

    while i < len {
        if let Some(next_i) =
            skip_non_code(bytes, i, dialect, no_backslash_escapes, &mut in_mysql_cond)
        {
            i = next_i;
            continue;
        }
        if bytes[i] == b';' {
            let chunk = sql[start..i].trim();
            if !chunk.is_empty() {
                out.push(chunk.to_string());
            }
            i += 1;
            start = i;
            continue;
        }
        i += 1;
    }
    let tail = sql[start..].trim();
    if !tail.is_empty() {
        out.push(tail.to_string());
    }
    out
}

/// Extracts raw `WHERE` clause bodies (up to RETURNING / ORDER BY / LIMIT / `;` / unmatched `)`).
fn extract_where_bodies(
    stmt: &str,
    dialect: SqlDialect,
    no_backslash_escapes: bool,
) -> Vec<String> {
    let bytes = stmt.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut depth: usize = 0;
    let mut in_mysql_cond = false;
    let mut bodies = Vec::new();

    while i < len {
        if let Some(next_i) =
            skip_non_code(bytes, i, dialect, no_backslash_escapes, &mut in_mysql_cond)
        {
            i = next_i;
            continue;
        }
        let b = bytes[i];
        if b == b'(' {
            depth += 1;
            i += 1;
            continue;
        }
        if b == b')' {
            depth = depth.saturating_sub(1);
            i += 1;
            continue;
        }
        if b.is_ascii_alphanumeric() || b == b'_' {
            let word_start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            if stmt[word_start..i].eq_ignore_ascii_case("WHERE") {
                let body_start = i;
                let base_depth = depth;
                let mut inner_depth = depth;
                let mut j = i;
                let mut body_end = len;
                let mut inner_cond = in_mysql_cond;
                while j < len {
                    if let Some(next_j) =
                        skip_non_code(bytes, j, dialect, no_backslash_escapes, &mut inner_cond)
                    {
                        j = next_j;
                        continue;
                    }
                    let c = bytes[j];
                    if c == b'(' {
                        inner_depth += 1;
                        j += 1;
                        continue;
                    }
                    if c == b')' {
                        if inner_depth <= base_depth {
                            body_end = j;
                            break;
                        }
                        inner_depth -= 1;
                        j += 1;
                        continue;
                    }
                    if inner_depth == base_depth && c == b';' {
                        body_end = j;
                        break;
                    }
                    if inner_depth == base_depth && (c.is_ascii_alphanumeric() || c == b'_') {
                        let w_start = j;
                        while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                            j += 1;
                        }
                        let w = &stmt[w_start..j];
                        if w.eq_ignore_ascii_case("RETURNING") || w.eq_ignore_ascii_case("LIMIT") {
                            body_end = w_start;
                            break;
                        }
                        if w.eq_ignore_ascii_case("ORDER") && is_followed_by_by(stmt, j) {
                            body_end = w_start;
                            break;
                        }
                        continue;
                    }
                    j += 1;
                }
                bodies.push(stmt[body_start..body_end].trim().to_string());
            }
            continue;
        }
        i += 1;
    }

    bodies
}

fn is_followed_by_by(s: &str, after_order: usize) -> bool {
    let rest = s[after_order..].trim_start();
    rest.len() >= 2
        && rest[..2].eq_ignore_ascii_case("BY")
        && (rest.len() == 2
            || !(rest.as_bytes()[2].is_ascii_alphanumeric() || rest.as_bytes()[2] == b'_'))
}

/// Skips comments, string literals, and quoted identifiers starting at `i`.
/// Returns `Some(next_index)` if `bytes[i]` began a non-code construct, or `None`.
fn skip_non_code(
    bytes: &[u8],
    i: usize,
    dialect: SqlDialect,
    no_backslash_escapes: bool,
    in_mysql_cond: &mut bool,
) -> Option<usize> {
    let len = bytes.len();
    let b = bytes[i];

    if *in_mysql_cond && b == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
        *in_mysql_cond = false;
        return Some(i + 2);
    }

    // -- line comment
    if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
        let mut j = i + 2;
        while j < len && bytes[j] != b'\n' && bytes[j] != b'\r' {
            j += 1;
        }
        return Some(j);
    }

    // # MySQL line comment
    if matches!(dialect, SqlDialect::Mysql) && b == b'#' {
        let mut j = i + 1;
        while j < len && bytes[j] != b'\n' && bytes[j] != b'\r' {
            j += 1;
        }
        return Some(j);
    }

    // /* ... */ block comment
    if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
        if matches!(dialect, SqlDialect::Mysql) && i + 2 < len && bytes[i + 2] == b'!' {
            let mut j = i + 3;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            *in_mysql_cond = true;
            return Some(j);
        }
        let allow_nested = matches!(
            dialect,
            SqlDialect::Postgres | SqlDialect::Duckdb | SqlDialect::Mssql
        );
        let mut j = i + 2;
        let mut depth = 1usize;
        while j < len && depth > 0 {
            if allow_nested && bytes[j] == b'/' && j + 1 < len && bytes[j + 1] == b'*' {
                depth += 1;
                j += 2;
            } else if bytes[j] == b'*' && j + 1 < len && bytes[j + 1] == b'/' {
                depth -= 1;
                j += 2;
            } else {
                j += 1;
            }
        }
        return Some(j);
    }

    // Postgres/DuckDB E'...'
    if matches!(dialect, SqlDialect::Postgres | SqlDialect::Duckdb)
        && (b == b'E' || b == b'e')
        && i + 1 < len
        && bytes[i + 1] == b'\''
    {
        let mut j = i + 2;
        while j < len {
            if bytes[j] == b'\\' && j + 1 < len {
                j += 2;
            } else if bytes[j] == b'\'' {
                if j + 1 < len && bytes[j + 1] == b'\'' {
                    j += 2;
                } else {
                    return Some(j + 1);
                }
            } else {
                j += 1;
            }
        }
        return Some(j);
    }

    // Postgres/DuckDB $tag$...$tag$
    if matches!(dialect, SqlDialect::Postgres | SqlDialect::Duckdb) && b == b'$' {
        let mut j = i + 1;
        while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
            j += 1;
        }
        if j < len && bytes[j] == b'$' {
            let tag = &bytes[i..=j];
            j += 1;
            while j + tag.len() <= len {
                if &bytes[j..j + tag.len()] == tag {
                    return Some(j + tag.len());
                }
                j += 1;
            }
            return Some(len);
        }
    }

    // Bracketed identifier [...]
    if matches!(dialect, SqlDialect::Mssql | SqlDialect::Sqlite) && b == b'[' {
        let mut j = i + 1;
        while j < len {
            if bytes[j] == b']' {
                if matches!(dialect, SqlDialect::Mssql) && j + 1 < len && bytes[j + 1] == b']' {
                    j += 2;
                } else {
                    return Some(j + 1);
                }
            } else {
                j += 1;
            }
        }
        return Some(j);
    }

    // Quoted strings / identifiers
    if b == b'\'' || b == b'"' || b == b'`' {
        let use_backslash = matches!(dialect, SqlDialect::Mysql)
            && !no_backslash_escapes
            && (b == b'\'' || b == b'"');
        let mut j = i + 1;
        while j < len {
            if use_backslash && bytes[j] == b'\\' && j + 1 < len {
                j += 2;
            } else if bytes[j] == b {
                if j + 1 < len && bytes[j + 1] == b {
                    j += 2;
                } else {
                    return Some(j + 1);
                }
            } else {
                j += 1;
            }
        }
        return Some(j);
    }

    None
}

fn strip_outer_parens(text: &str) -> &str {
    let mut s = text.trim();
    while s.starts_with('(') && s.ends_with(')') {
        let bytes = s.as_bytes();
        let mut depth = 0usize;
        let mut matched_outer = false;
        for (idx, &b) in bytes.iter().enumerate() {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    matched_outer = idx == bytes.len() - 1;
                    break;
                }
            }
        }
        if matched_outer {
            s = s[1..s.len() - 1].trim();
        } else {
            break;
        }
    }
    s
}

fn split_top_level_bool_op<'a>(s: &'a str, op: &str) -> Vec<&'a str> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let op_bytes = op.as_bytes();
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut depth = 0usize;
    let mut in_single = false;
    let mut in_double = false;

    while i < len {
        let b = bytes[i];
        if b == b'\'' && !in_double {
            if in_single && i + 1 < len && bytes[i + 1] == b'\'' {
                i += 2;
                continue;
            }
            in_single = !in_single;
            i += 1;
            continue;
        }
        if b == b'"' && !in_single {
            in_double = !in_double;
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
            } else if depth == 0
                && i + op_bytes.len() <= len
                && bytes[i..i + op_bytes.len()].eq_ignore_ascii_case(op_bytes)
            {
                let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')';
                let next_ok = i + op_bytes.len() == len
                    || bytes[i + op_bytes.len()].is_ascii_whitespace()
                    || bytes[i + op_bytes.len()] == b'(';
                if prev_ok && next_ok && !s[start..i].trim().is_empty() {
                    parts.push(s[start..i].trim());
                    i += op_bytes.len();
                    start = i;
                    continue;
                }
            }
        }
        i += 1;
    }
    let tail = s[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

fn is_atomic_tautology(clause: &str) -> bool {
    let s = strip_outer_parens(clause);
    if s.eq_ignore_ascii_case("TRUE") || s == "1" {
        return true;
    }
    for op in ["<=>", "==", "="] {
        if let Some((left, right)) = s.split_once(op) {
            let l = left.trim();
            let r = right.trim();
            if !l.is_empty() && l == r {
                return true;
            }
            if let (Ok(nl), Ok(nr)) = (l.parse::<f64>(), r.parse::<f64>()) {
                if nl == nr {
                    return true;
                }
            }
            return false;
        }
    }
    false
}

fn is_tautological_where(where_body: &str) -> bool {
    let cleaned = strip_outer_parens(where_body);
    if cleaned.is_empty() {
        return false;
    }
    let or_branches = split_top_level_bool_op(cleaned, "OR");
    for branch in or_branches {
        let stripped = strip_outer_parens(branch);
        let and_parts = split_top_level_bool_op(stripped, "AND");
        if !and_parts.is_empty()
            && and_parts
                .iter()
                .all(|part| is_tautological_where_part(part))
        {
            return true;
        }
    }
    false
}

fn is_tautological_where_part(part: &str) -> bool {
    let s = strip_outer_parens(part);
    if (s.contains(" OR ") || s.contains(" or ") || s.contains(" AND ") || s.contains(" and "))
        && (split_top_level_bool_op(s, "OR").len() > 1
            || split_top_level_bool_op(s, "AND").len() > 1)
    {
        return is_tautological_where(s);
    }
    is_atomic_tautology(s)
}
