use crate::drivers::SqlDialect;

pub(super) fn is_batchable_insert_sql(stmt: &str, dialect: Option<SqlDialect>) -> bool {
    let d = dialect.unwrap_or(SqlDialect::Postgres);
    let tokens = crate::drivers::tokenize_sql_statements_for_dialect(stmt, d);
    tokens.len() == 1
        && tokens[0]
            .first()
            .is_some_and(|(w, _)| w.as_str() == "INSERT")
}

const MAX_COALESCED_INSERT_ROWS: usize = 1000;

fn skip_sql_ws_and_comments(bytes: &[u8], mut i: usize) -> usize {
    let len = bytes.len();
    while i < len {
        if bytes[i].is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if i + 1 < len && bytes[i] == b'-' && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'#' {
            i += 1;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if i + 1 < len && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(len);
            continue;
        }
        break;
    }
    i
}

/// Skips a quoted literal/identifier, bracketed identifier, or dollar-quoted string starting at `i`.
/// Returns `Some(next_index)` if `bytes[i]` starts such a token, or `None` otherwise.
fn skip_sql_quoted_token(bytes: &[u8], i: usize) -> Option<usize> {
    let len = bytes.len();
    if i >= len {
        return None;
    }
    match bytes[i] {
        b'\'' | b'"' => {
            let quote = bytes[i];
            let mut j = i + 1;
            while j < len {
                if bytes[j] == b'\\' && j + 1 < len {
                    j += 2;
                    continue;
                }
                if bytes[j] == quote {
                    if j + 1 < len && bytes[j + 1] == quote {
                        j += 2;
                        continue;
                    }
                    return Some(j + 1);
                }
                j += 1;
            }
            Some(len)
        }
        b'`' => {
            let mut j = i + 1;
            while j < len {
                if bytes[j] == b'`' {
                    if j + 1 < len && bytes[j + 1] == b'`' {
                        j += 2;
                        continue;
                    }
                    return Some(j + 1);
                }
                j += 1;
            }
            Some(len)
        }
        b'[' => {
            let mut j = i + 1;
            while j < len {
                if bytes[j] == b']' {
                    if j + 1 < len && bytes[j + 1] == b']' {
                        j += 2;
                        continue;
                    }
                    return Some(j + 1);
                }
                j += 1;
            }
            Some(len)
        }
        b'$' => {
            let mut j = i + 1;
            while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j < len && bytes[j] == b'$' {
                let tag = &bytes[i..=j];
                let mut k = j + 1;
                while k + tag.len() <= len {
                    if &bytes[k..k + tag.len()] == tag {
                        return Some(k + tag.len());
                    }
                    k += 1;
                }
                Some(len)
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Attempts to split a single-row `INSERT ... VALUES (...)` statement into `(prefix, tuple)`.
///
/// Returns `None` for non-`VALUES` inserts (`INSERT ... SELECT`, `DEFAULT VALUES`), multi-tuple
/// inserts, or statements with trailing clauses (`ON CONFLICT`, `ON DUPLICATE KEY UPDATE`,
/// `RETURNING`, `OUTPUT`) so they execute unmodified.
pub fn extract_coalesceable_insert(stmt: &str) -> Option<(&str, &str)> {
    let s = stmt.trim().trim_end_matches(';').trim();
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = skip_sql_ws_and_comments(bytes, 0);
    let mut depth: usize = 0;
    let mut saw_insert = false;

    while i < len {
        let next = skip_sql_ws_and_comments(bytes, i);
        if next != i {
            i = next;
            continue;
        }
        if let Some(after_quote) = skip_sql_quoted_token(bytes, i) {
            if !saw_insert {
                return None;
            }
            i = after_quote;
            continue;
        }

        let b = bytes[i];
        if b == b'(' {
            if !saw_insert {
                return None;
            }
            depth += 1;
            i += 1;
            continue;
        }
        if b == b')' {
            depth = depth.checked_sub(1)?;
            i += 1;
            continue;
        }

        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let word = &s[start..i];
            if !saw_insert {
                if word.eq_ignore_ascii_case("INSERT") {
                    saw_insert = true;
                    continue;
                }
                return None;
            }
            if depth == 0 && word.eq_ignore_ascii_case("VALUES") {
                let prefix = s[..i].trim_end();
                let tuple_start = skip_sql_ws_and_comments(bytes, i);
                if tuple_start >= len || bytes[tuple_start] != b'(' {
                    return None;
                }
                let mut t_idx = tuple_start + 1;
                let mut t_depth = 1usize;
                while t_idx < len && t_depth > 0 {
                    let ws_next = skip_sql_ws_and_comments(bytes, t_idx);
                    if ws_next != t_idx {
                        t_idx = ws_next;
                        continue;
                    }
                    if let Some(q_next) = skip_sql_quoted_token(bytes, t_idx) {
                        t_idx = q_next;
                        continue;
                    }
                    match bytes[t_idx] {
                        b'(' => t_depth += 1,
                        b')' => t_depth -= 1,
                        _ => {}
                    }
                    t_idx += 1;
                }
                if t_depth != 0 {
                    return None;
                }
                let tuple_end = t_idx - 1;
                let trailing = skip_sql_ws_and_comments(bytes, t_idx);
                if trailing != len {
                    return None;
                }
                return Some((prefix, &s[tuple_start..=tuple_end]));
            }
            continue;
        }

        if !saw_insert {
            return None;
        }
        i += 1;
    }

    None
}

/// Coalesces consecutive single-row `INSERT ... VALUES (...)` statements with identical prefixes
/// into multi-row `INSERT` statements (capped at `MAX_COALESCED_INSERT_ROWS` per statement).
/// Statements that cannot be coalesced safely are emitted individually as before.
pub fn build_coalesced_insert_batch_sql(batch_stmts: &[String]) -> String {
    let total_bytes: usize = batch_stmts.iter().map(|s| s.len() + 2).sum();
    let mut out = String::with_capacity(total_bytes);
    let mut active_prefix: Option<&str> = None;
    let mut active_count: usize = 0;

    let close_active =
        |out: &mut String, active_prefix: &mut Option<&str>, active_count: &mut usize| {
            if active_prefix.take().is_some() {
                out.push_str("\n;");
                *active_count = 0;
            }
        };

    for stmt in batch_stmts {
        if let Some((prefix, tuple)) = extract_coalesceable_insert(stmt) {
            if active_prefix == Some(prefix) && active_count < MAX_COALESCED_INSERT_ROWS {
                out.push_str(",\n");
                out.push_str(tuple);
                active_count += 1;
            } else {
                close_active(&mut out, &mut active_prefix, &mut active_count);
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(prefix);
                out.push('\n');
                out.push_str(tuple);
                active_prefix = Some(prefix);
                active_count = 1;
            }
        } else {
            close_active(&mut out, &mut active_prefix, &mut active_count);
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(stmt.trim().trim_end_matches(';'));
            out.push_str("\n;");
        }
    }

    close_active(&mut out, &mut active_prefix, &mut active_count);
    out
}
