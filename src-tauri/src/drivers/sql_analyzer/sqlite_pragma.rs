pub(super) fn skip_sqlite_ws_and_comments(s: &str, mut pos: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    while pos < len {
        let b = bytes[pos];
        if b.is_ascii_whitespace() {
            pos += 1;
            continue;
        }
        if b == b'-' && pos + 1 < len && bytes[pos + 1] == b'-' {
            pos += 2;
            while pos < len && bytes[pos] != b'\n' && bytes[pos] != b'\r' {
                pos += 1;
            }
            continue;
        }
        if b == b'/' && pos + 1 < len && bytes[pos + 1] == b'*' {
            pos += 2;
            let mut closed = false;
            while pos + 1 < len {
                if bytes[pos] == b'*' && bytes[pos + 1] == b'/' {
                    pos += 2;
                    closed = true;
                    break;
                }
                pos += 1;
            }
            if !closed {
                return None;
            }
            continue;
        }
        break;
    }
    Some(pos)
}

/// Parses a single SQLite identifier (double-quoted, backtick-quoted, bracketed, or bare).
/// Never skips quoted identifiers; returns the unquoted identifier name and next byte offset.
fn parse_sqlite_pragma_ident(s: &str, pos: usize) -> Option<(String, usize)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    if pos >= len {
        return None;
    }
    match bytes[pos] {
        b'"' | b'`' => {
            let q = bytes[pos];
            let mut i = pos + 1;
            let mut name = String::new();
            while i < len {
                if bytes[i] == q {
                    if i + 1 < len && bytes[i + 1] == q {
                        name.push(q as char);
                        i += 2;
                        continue;
                    }
                    return if name.is_empty() {
                        None
                    } else {
                        Some((name, i + 1))
                    };
                }
                let ch = s[i..].chars().next()?;
                name.push(ch);
                i += ch.len_utf8();
            }
            None
        }
        b'[' => {
            let mut i = pos + 1;
            let mut name = String::new();
            while i < len {
                if bytes[i] == b']' {
                    return if name.is_empty() {
                        None
                    } else {
                        Some((name, i + 1))
                    };
                }
                let ch = s[i..].chars().next()?;
                name.push(ch);
                i += ch.len_utf8();
            }
            None
        }
        b if b.is_ascii_alphabetic() || b == b'_' => {
            let start = pos;
            let mut i = pos + 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            Some((s[start..i].to_string(), i))
        }
        _ => None,
    }
}

/// Parses a single SQLite pragma argument inside `(...)`: single-quoted string literal,
/// quoted/bracketed identifier, or bare identifier.
fn parse_sqlite_pragma_arg(s: &str, pos: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    if pos >= len {
        return None;
    }
    if bytes[pos] == b'\'' {
        let mut i = pos + 1;
        while i < len {
            if bytes[i] == b'\'' {
                if i + 1 < len && bytes[i + 1] == b'\'' {
                    i += 2;
                    continue;
                }
                return Some(i + 1);
            }
            let ch = s[i..].chars().next()?;
            i += ch.len_utf8();
        }
        return None;
    }
    parse_sqlite_pragma_ident(s, pos).map(|(_, next)| next)
}

/// Strictly validates a raw SQLite statement as one of the 8 read-only metadata PRAGMAs:
/// `PRAGMA [<schema>.]<pragma_name>[(<arg>)][;]`.
/// Rejects any `=` assignment outside string literals/comments, never skips quoted pragma names,
/// requires an explicit `.` for schema qualification, and rejects trailing tokens.
pub(super) fn is_safe_read_only_sqlite_pragma_raw(raw_stmt: &str) -> bool {
    let bytes = raw_stmt.as_bytes();
    let len = bytes.len();

    let Some(pos) = skip_sqlite_ws_and_comments(raw_stmt, 0) else {
        return false;
    };
    if pos + 6 > len || !bytes[pos..pos + 6].eq_ignore_ascii_case(b"PRAGMA") {
        return false;
    }
    let after_pragma = pos + 6;
    if after_pragma < len
        && (bytes[after_pragma].is_ascii_alphanumeric() || bytes[after_pragma] == b'_')
    {
        return false;
    }

    let Some(pos) = skip_sqlite_ws_and_comments(raw_stmt, after_pragma) else {
        return false;
    };
    let Some((first_ident, pos)) = parse_sqlite_pragma_ident(raw_stmt, pos) else {
        return false;
    };
    let Some(mut pos) = skip_sqlite_ws_and_comments(raw_stmt, pos) else {
        return false;
    };

    let pragma_name = if pos < len && bytes[pos] == b'.' {
        pos += 1;
        let Some(after_dot) = skip_sqlite_ws_and_comments(raw_stmt, pos) else {
            return false;
        };
        let Some((second_ident, after_second)) = parse_sqlite_pragma_ident(raw_stmt, after_dot)
        else {
            return false;
        };
        let Some(next_pos) = skip_sqlite_ws_and_comments(raw_stmt, after_second) else {
            return false;
        };
        pos = next_pos;
        second_ident
    } else {
        first_ident
    };

    let is_allowed_name = matches!(
        pragma_name.to_ascii_uppercase().as_str(),
        "TABLE_INFO"
            | "TABLE_XINFO"
            | "FOREIGN_KEY_LIST"
            | "INDEX_LIST"
            | "INDEX_INFO"
            | "INDEX_XINFO"
            | "DATABASE_LIST"
            | "TABLE_LIST"
    );
    if !is_allowed_name {
        return false;
    }

    // Reject any `=` assignment (e.g. `PRAGMA table_info = 1;`)
    if pos < len && bytes[pos] == b'=' {
        return false;
    }

    // Optional single parenthesized argument: `(<arg>)`
    if pos < len && bytes[pos] == b'(' {
        pos += 1;
        let Some(arg_start) = skip_sqlite_ws_and_comments(raw_stmt, pos) else {
            return false;
        };
        let Some(arg_end) = parse_sqlite_pragma_arg(raw_stmt, arg_start) else {
            return false;
        };
        let Some(close_pos) = skip_sqlite_ws_and_comments(raw_stmt, arg_end) else {
            return false;
        };
        if close_pos >= len || bytes[close_pos] != b')' {
            return false;
        }
        let Some(after_close) = skip_sqlite_ws_and_comments(raw_stmt, close_pos + 1) else {
            return false;
        };
        pos = after_close;
    }

    // Optional trailing semicolon followed only by whitespace/comments
    if pos < len && bytes[pos] == b';' {
        let Some(after_semi) = skip_sqlite_ws_and_comments(raw_stmt, pos + 1) else {
            return false;
        };
        pos = after_semi;
    }

    pos == len
}
