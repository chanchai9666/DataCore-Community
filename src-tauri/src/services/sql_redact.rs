fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn has_word_boundary_before(s: &str, pos: usize) -> bool {
    pos == 0
        || s[..pos]
            .chars()
            .next_back()
            .is_none_or(|c| !is_ident_char(c))
}

fn has_word_boundary_after(s: &str, end: usize) -> bool {
    s[end..].chars().next().is_none_or(|c| !is_ident_char(c))
}

fn skip_whitespace(s: &str, mut pos: usize) -> usize {
    let bytes = s.as_bytes();
    while pos < bytes.len() {
        if let Some(c) = s[pos..].chars().next() {
            if c.is_whitespace() {
                pos += c.len_utf8();
                continue;
            }
        }
        if bytes[pos..].starts_with(b"/*") {
            if let Some(rel_end) = s[pos + 2..].find("*/") {
                pos = pos + 2 + rel_end + 2;
                continue;
            }
            return bytes.len();
        }
        if bytes[pos..].starts_with(b"--") {
            if let Some(rel_nl) = s[pos + 2..].find('\n') {
                pos = pos + 2 + rel_nl + 1;
                continue;
            }
            return bytes.len();
        }
        break;
    }
    pos
}

/// Matches an ASCII keyword sequence (separated by 1+ whitespace chars) at `pos`
/// with word boundaries on both ends. Pure ASCII matching on UTF-8 bytes never
/// splits multi-byte codepoints and never shifts byte offsets on Unicode chars.
fn match_ascii_words_at(s: &str, pos: usize, words: &[&str]) -> Option<usize> {
    if words.is_empty() || !has_word_boundary_before(s, pos) {
        return None;
    }
    let bytes = s.as_bytes();
    let mut cursor = pos;
    for (idx, word) in words.iter().enumerate() {
        if idx > 0 {
            let ws_start = cursor;
            cursor = skip_whitespace(s, cursor);
            if cursor == ws_start {
                return None;
            }
        }
        let end = cursor.checked_add(word.len())?;
        if end > bytes.len() || !bytes[cursor..end].eq_ignore_ascii_case(word.as_bytes()) {
            return None;
        }
        cursor = end;
    }
    if has_word_boundary_after(s, cursor) {
        Some(cursor)
    } else {
        None
    }
}

fn find_closing_quote_doubled_only(s: &str, start_quote: usize, q: char) -> Option<usize> {
    let bytes = s.as_bytes();
    let q_byte = q as u8;
    let mut i = start_quote + q.len_utf8();
    while i < bytes.len() {
        if bytes[i] == q_byte {
            if i + 1 < bytes.len() && bytes[i + 1] == q_byte {
                i += 2;
                continue;
            }
            return Some(i);
        }
        let c = s[i..].chars().next()?;
        i += c.len_utf8();
    }
    None
}

/// Finds the byte index of the closing quote matching `q` (starting after `start_quote`),
/// handling SQL doubled quotes (`''` / `""`) and backslash escapes (`\'` / `\"` / `\\`).
/// If backslash-aware scanning finds no closing quote (e.g., a standard-SQL password ending
/// in a literal backslash such as `'p@ss\'`), falls back to standard doubled-quote scanning.
fn find_closing_quote(s: &str, start_quote: usize, q: char) -> Option<usize> {
    let bytes = s.as_bytes();
    let q_byte = q as u8;
    let mut i = start_quote + q.len_utf8();
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 1;
            if let Some(escaped) = s[i..].chars().next() {
                i += escaped.len_utf8();
            }
            continue;
        }
        if bytes[i] == q_byte {
            if i + 1 < bytes.len() && bytes[i + 1] == q_byte {
                i += 2;
                continue;
            }
            return Some(i);
        }
        let c = s[i..].chars().next()?;
        i += c.len_utf8();
    }
    find_closing_quote_doubled_only(s, start_quote, q)
}

/// If `s[pos..]` begins with a PostgreSQL dollar-quoted literal (`$$...$$` or `$tag$...$tag$`),
/// returns `(literal_start, closing_delim_end_inclusive)`.
fn find_dollar_quoted_literal_at(s: &str, pos: usize) -> Option<(usize, usize)> {
    let bytes = s.as_bytes();
    if bytes.get(pos) != Some(&b'$') {
        return None;
    }
    let mut i = pos + 1;
    while i < bytes.len() && bytes[i] != b'$' {
        let b = bytes[i];
        let valid = if i == pos + 1 {
            b.is_ascii_alphabetic() || b == b'_'
        } else {
            b.is_ascii_alphanumeric() || b == b'_'
        };
        if !valid {
            return None;
        }
        i += 1;
    }
    if i >= bytes.len() || bytes[i] != b'$' {
        return None;
    }
    let delim = &s[pos..=i];
    let body_start = i + 1;
    let rel_end = s[body_start..].find(delim)?;
    Some((pos, body_start + rel_end + delim.len() - 1))
}

/// If `s[pos..]` begins with a quoted literal (optionally preceded by `N`/`E` string prefix)
/// or a PostgreSQL dollar-quoted literal (`$$...$$` / `$tag$...$tag$`),
/// returns `(literal_start, closing_quote_end_inclusive)`.
fn find_quoted_literal_at(s: &str, pos: usize) -> Option<(usize, usize)> {
    let bytes = s.as_bytes();
    if pos >= bytes.len() {
        return None;
    }
    if bytes[pos] == b'$' {
        return find_dollar_quoted_literal_at(s, pos);
    }
    let quote_pos =
        if (bytes[pos] == b'N' || bytes[pos] == b'n' || bytes[pos] == b'E' || bytes[pos] == b'e')
            && pos + 1 < bytes.len()
            && (bytes[pos + 1] == b'\'' || bytes[pos + 1] == b'"')
        {
            pos + 1
        } else if bytes[pos] == b'\'' || bytes[pos] == b'"' {
            pos
        } else {
            return None;
        };
    let q = bytes[quote_pos] as char;
    let end_quote = find_closing_quote(s, quote_pos, q)?;
    Some((quote_pos, end_quote))
}

/// Matches `words` at `pos`, additionally supporting schema-qualified `PRAGMA <schema>.<key>`.
fn match_keyword_pattern_at(s: &str, pos: usize, words: &[&str]) -> Option<usize> {
    if let Some(end) = match_ascii_words_at(s, pos, words) {
        return Some(end);
    }
    if words.len() == 2 && words[0].eq_ignore_ascii_case("PRAGMA") {
        let after_pragma = match_ascii_words_at(s, pos, &["PRAGMA"])?;
        let mut cursor = skip_whitespace(s, after_pragma);
        let ident_start = cursor;
        while let Some(c) = s[cursor..].chars().next() {
            if is_ident_char(c) {
                cursor += c.len_utf8();
            } else {
                break;
            }
        }
        if cursor > ident_start && s.as_bytes().get(cursor) == Some(&b'.') {
            return match_ascii_words_at(s, cursor + 1, &[words[1]]);
        }
    }
    None
}

/// Finds an unquoted secret value right after `=` (e.g. libpq/ODBC `password=MySecret123`),
/// skipping placeholders (`?`, `$1`), function calls (`PASSWORD(...)`), SQL literals, and `[REDACTED]`.
fn find_unquoted_kv_secret_at(s: &str, pos: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if pos >= bytes.len() || s[pos..].starts_with("[REDACTED]") {
        return None;
    }
    let mut end = pos;
    while end < bytes.len() {
        let b = bytes[end];
        if b.is_ascii_whitespace()
            || matches!(
                b,
                b';' | b',' | b')' | b']' | b'}' | b'&' | b'\'' | b'"' | b'('
            )
        {
            break;
        }
        if let Some(c) = s[end..].chars().next() {
            if c.is_whitespace() {
                break;
            }
            end += c.len_utf8();
        } else {
            break;
        }
    }
    if end == pos {
        return None;
    }
    // Leave function calls (e.g. `PASSWORD('...')`) for subsequent passes to redact inside parens
    if bytes.get(end) == Some(&b'(') {
        return None;
    }
    let token = &s[pos..end];
    if token == "[REDACTED]"
        || token == "?"
        || (token.starts_with('$')
            && token.len() > 1
            && token[1..].bytes().all(|b| b.is_ascii_digit()))
        || token.eq_ignore_ascii_case("NULL")
        || token.eq_ignore_ascii_case("DEFAULT")
        || token.eq_ignore_ascii_case("TRUE")
        || token.eq_ignore_ascii_case("FALSE")
    {
        return None;
    }
    Some(end)
}

/// Skips a single plugin identifier token (quoted or bare) after `IDENTIFIED WITH`.
fn skip_plugin_token(s: &str, pos: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if pos >= bytes.len() {
        return None;
    }
    let b = bytes[pos];
    if b == b'\'' || b == b'"' || b == b'`' {
        let end = find_closing_quote(s, pos, b as char)?;
        return Some(end + 1);
    }
    let mut cursor = pos;
    while let Some(c) = s[cursor..].chars().next() {
        if c.is_alphanumeric() || c == '_' || c == '-' || c == '.' {
            cursor += c.len_utf8();
        } else {
            break;
        }
    }
    if cursor > pos {
        Some(cursor)
    } else {
        None
    }
}

/// Redacts passwords in SQL queries and error messages (CREATE USER, ALTER USER, PRAGMA key, etc.).
/// Uses pure ASCII case-insensitive scanning on original UTF-8 bytes so expanding/shrinking Unicode
/// characters (ß, ΐ, ﬁ, ı) can never cause slice panics.
pub fn redact_sensitive_sql(sql: &str) -> String {
    const REDACTED: &str = "'[REDACTED]'";
    let mut out = sql.to_string();

    // Pass 1: Redact ALL occurrences of:
    //   IDENTIFIED [WITH <plugin>] (BY | AS) '<secret>' [REPLACE '<old_secret>']
    let mut search_start = 0;
    while search_start < out.len() {
        let bytes = out.as_bytes();
        let b = bytes[search_start];
        if b == b'I' || b == b'i' {
            if let Some(mut cursor) = match_ascii_words_at(&out, search_start, &["IDENTIFIED"]) {
                cursor = skip_whitespace(&out, cursor);

                let mut saw_with = false;
                if let Some(after_with) = match_ascii_words_at(&out, cursor, &["WITH"]) {
                    saw_with = true;
                    let plugin_start = skip_whitespace(&out, after_with);
                    if let Some(after_plugin) = skip_plugin_token(&out, plugin_start) {
                        cursor = skip_whitespace(&out, after_plugin);
                    }
                }

                let after_by = match_ascii_words_at(&out, cursor, &["BY"]).or_else(|| {
                    if saw_with {
                        match_ascii_words_at(&out, cursor, &["AS"])
                    } else {
                        None
                    }
                });

                if let Some(by_end) = after_by {
                    let lit_pos = skip_whitespace(&out, by_end);
                    if let Some((start_quote, end_quote)) = find_quoted_literal_at(&out, lit_pos) {
                        out.replace_range(start_quote..=end_quote, REDACTED);
                        let mut next_pos = start_quote + REDACTED.len();

                        // Also redact optional `REPLACE '<old_password>'` clause
                        let after_ws = skip_whitespace(&out, next_pos);
                        if let Some(after_replace) =
                            match_ascii_words_at(&out, after_ws, &["REPLACE"])
                        {
                            let rep_lit_pos = skip_whitespace(&out, after_replace);
                            if let Some((rep_start, rep_end)) =
                                find_quoted_literal_at(&out, rep_lit_pos)
                            {
                                out.replace_range(rep_start..=rep_end, REDACTED);
                                next_pos = rep_start + REDACTED.len();
                            }
                        }

                        search_start = next_pos;
                        continue;
                    }
                }
            }
        }

        if let Some(c) = out[search_start..].chars().next() {
            search_start += c.len_utf8();
        } else {
            break;
        }
    }

    // Pass 1b: Redact ALL occurrences of:
    //   SET PASSWORD FOR <user_expr> = '<secret>' [REPLACE '<old_secret>']
    let mut search_start = 0;
    while search_start < out.len() {
        let b = out.as_bytes()[search_start];
        if b == b'S' || b == b's' {
            if let Some(after_for) =
                match_ascii_words_at(&out, search_start, &["SET", "PASSWORD", "FOR"])
            {
                let mut cursor = skip_whitespace(&out, after_for);
                // Scan <user_expr> until '=' without crossing ';'
                while cursor < out.len() {
                    let cb = out.as_bytes()[cursor];
                    if cb == b'=' || cb == b';' {
                        break;
                    }
                    if cb == b'\'' || cb == b'"' || cb == b'`' {
                        if let Some(end_q) = find_closing_quote(&out, cursor, cb as char) {
                            cursor = end_q + 1;
                            continue;
                        }
                        break;
                    }
                    if let Some(c) = out[cursor..].chars().next() {
                        cursor += c.len_utf8();
                    } else {
                        break;
                    }
                }
                if out.as_bytes().get(cursor) == Some(&b'=') {
                    cursor = skip_whitespace(&out, cursor + 1);
                    if let Some((start_quote, end_quote)) = find_quoted_literal_at(&out, cursor) {
                        out.replace_range(start_quote..=end_quote, REDACTED);
                        let mut next_pos = start_quote + REDACTED.len();

                        let after_ws = skip_whitespace(&out, next_pos);
                        if let Some(after_replace) =
                            match_ascii_words_at(&out, after_ws, &["REPLACE"])
                        {
                            let rep_lit_pos = skip_whitespace(&out, after_replace);
                            if let Some((rep_start, rep_end)) =
                                find_quoted_literal_at(&out, rep_lit_pos)
                            {
                                out.replace_range(rep_start..=rep_end, REDACTED);
                                next_pos = rep_start + REDACTED.len();
                            }
                        }

                        search_start = next_pos;
                        continue;
                    }
                }
                search_start = after_for;
                continue;
            }
        }

        if let Some(c) = out[search_start..].chars().next() {
            search_start += c.len_utf8();
        } else {
            break;
        }
    }

    // Pass 2: Redact ALL occurrences of sensitive keyword patterns
    let keyword_sequences: &[&[&str]] = &[
        &["WITH", "PASSWORD"],
        &["OLD_PASSWORD"],
        &["PASSWORD"],
        &["SECRET"],
        &["SESSION_TOKEN"],
        &["S3_SECRET_ACCESS_KEY"],
        &["S3_SESSION_TOKEN"],
        &["PRAGMA", "KEY"],
        &["PRAGMA", "REKEY"],
        &["PRAGMA", "HEXKEY"],
        &["PRAGMA", "HEXREKEY"],
    ];

    for words in keyword_sequences {
        let first_byte_upper = words[0].as_bytes()[0];
        let first_byte_lower = first_byte_upper.to_ascii_lowercase();
        let mut search_start = 0;

        while search_start < out.len() {
            let b = out.as_bytes()[search_start];
            if b == first_byte_upper || b == first_byte_lower {
                if let Some(after_kw) = match_keyword_pattern_at(&out, search_start, words) {
                    let mut cursor = skip_whitespace(&out, after_kw);
                    let mut saw_eq = false;
                    if let Some(c) = out[cursor..].chars().next() {
                        if c == '=' || c == '(' {
                            saw_eq = c == '=';
                            cursor += c.len_utf8();
                            cursor = skip_whitespace(&out, cursor);
                        }
                    }
                    if let Some((start_quote, end_quote)) = find_quoted_literal_at(&out, cursor) {
                        out.replace_range(start_quote..=end_quote, REDACTED);
                        search_start = start_quote + REDACTED.len();
                        continue;
                    }
                    if saw_eq {
                        if let Some(val_end) = find_unquoted_kv_secret_at(&out, cursor) {
                            const UNQUOTED_REDACTED: &str = "[REDACTED]";
                            out.replace_range(cursor..val_end, UNQUOTED_REDACTED);
                            search_start = cursor + UNQUOTED_REDACTED.len();
                            continue;
                        }
                    }
                    search_start = after_kw;
                    continue;
                }
            }

            if let Some(c) = out[search_start..].chars().next() {
                search_start += c.len_utf8();
            } else {
                break;
            }
        }
    }

    // Pass 3: Redact URI credentials (://user:password@ -> ://user:[REDACTED]@)
    let mut uri_search = 0;
    while let Some(rel) = out[uri_search..].find("://") {
        let auth_start = uri_search + rel + 3;
        let rest = &out[auth_start..];
        let mut at_pos = None;
        let mut colon_pos = None;
        for (idx, ch) in rest.char_indices() {
            if ch == '@' {
                at_pos = Some(idx);
                continue;
            }
            if ch == ':' && colon_pos.is_none() {
                colon_pos = Some(idx);
            }
            if ch.is_whitespace()
                || ch == '/'
                || ch == '?'
                || ch == '#'
                || ch == '\''
                || ch == '"'
                || ch == ';'
            {
                break;
            }
        }
        if let (Some(colon), Some(at)) = (colon_pos, at_pos) {
            if colon < at {
                let pass_start = auth_start + colon + 1;
                let pass_end = auth_start + at;
                out.replace_range(pass_start..pass_end, "[REDACTED]");
                uri_search = pass_start + "[REDACTED]".len() + 1;
                continue;
            }
        }
        uri_search = auth_start;
    }

    out
}

#[cfg(test)]
mod tests {
    use super::redact_sensitive_sql;

    #[test]
    fn test_redact_sensitive_sql_patterns() {
        assert_eq!(
            redact_sensitive_sql("CREATE USER 'app'@'%' IDENTIFIED BY 'MySecret123';"),
            "CREATE USER 'app'@'%' IDENTIFIED BY '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("ALTER USER alice WITH PASSWORD 'MySecret123';"),
            "ALTER USER alice WITH PASSWORD '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("ALTER USER alice PASSWORD 'MySecret123';"),
            "ALTER USER alice PASSWORD '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("SET PASSWORD = 'MySecret123';"),
            "SET PASSWORD = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql(
                "CREATE USER 'bob' IDENTIFIED WITH mysql_native_password BY 'pass456';"
            ),
            "CREATE USER 'bob' IDENTIFIED WITH mysql_native_password BY '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("SELECT * FROM users WHERE name = 'Alice';"),
            "SELECT * FROM users WHERE name = 'Alice';"
        );
        assert_eq!(
            redact_sensitive_sql("PRAGMA key = 'SuperSecretKey';"),
            "PRAGMA key = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("PRAGMA rekey('NewSecretKey');"),
            "PRAGMA rekey('[REDACTED]');"
        );
        assert_eq!(
            redact_sensitive_sql("PRAGMA hexkey = \"deadbeef\";"),
            "PRAGMA hexkey = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("SELECT PASSWORD('MyPass123');"),
            "SELECT PASSWORD('[REDACTED]');"
        );
        assert_eq!(
            redact_sensitive_sql("SELECT * FROM users WHERE password_hash = 'abc';"),
            "SELECT * FROM users WHERE password_hash = 'abc';"
        );
    }

    #[test]
    fn test_redact_sensitive_sql_unicode_no_panic_and_error_message_redaction() {
        let unicode_sql = "SELECT 'ß ΐ ﬁ ı'; CREATE USER 'straße_ﬁ_ı_ΐ' IDENTIFIED BY 'pßΐﬁı''sec\\'ret\\\\'; ALTER USER 'b_ß' IDENTIFIED WITH caching_sha2_password BY 'second_ß_pass' REPLACE 'old_ﬁ_pass';";
        let redacted = redact_sensitive_sql(unicode_sql);
        assert!(
            !redacted.contains("pßΐﬁı"),
            "First password must be redacted: {redacted}"
        );
        assert!(
            !redacted.contains("second_ß_pass"),
            "Second password must be redacted: {redacted}"
        );
        assert!(
            !redacted.contains("old_ﬁ_pass"),
            "REPLACE old password must be redacted: {redacted}"
        );
        assert!(redacted.contains("IDENTIFIED BY '[REDACTED]'"));
        assert!(redacted.contains(
            "IDENTIFIED WITH caching_sha2_password BY '[REDACTED]' REPLACE '[REDACTED]'"
        ));

        let pw_sql = "/* ß ΐ ﬁ ı */ ALTER USER u WITH PASSWORD 'it''s_a_\\'secret\\'' ; SET PASSWORD = \"d\\\"o\\\"uble\"; PRAGMA key = 'kß''ﬁ';";
        let pw_redacted = redact_sensitive_sql(pw_sql);
        assert!(
            !pw_redacted.contains("secret"),
            "Leaked secret: {pw_redacted}"
        );
        assert!(
            !pw_redacted.contains("uble"),
            "Leaked double-quoted secret: {pw_redacted}"
        );
        assert!(
            !pw_redacted.contains("kß"),
            "Leaked pragma key: {pw_redacted}"
        );
        assert_eq!(pw_redacted.matches("'[REDACTED]'").count(), 3);

        let err_msg = "syntax error near ß ΐ ﬁ ı IDENTIFIED BY 'ErrSecret''123' AND PASSWORD = 'ErrPass\\'456'";
        let err_redacted = redact_sensitive_sql(err_msg);
        assert!(!err_redacted.contains("ErrSecret"));
        assert!(!err_redacted.contains("ErrPass"));
    }

    #[test]
    fn test_redact_sensitive_sql_trailing_backslash_and_set_password_for() {
        assert_eq!(
            redact_sensitive_sql(r"ALTER USER alice WITH PASSWORD 'p@ss\';"),
            "ALTER USER alice WITH PASSWORD '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql(r"CREATE USER 'u' IDENTIFIED BY 'p''a@ss\';"),
            "CREATE USER 'u' IDENTIFIED BY '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql(r#"PRAGMA key = "secret\";"#),
            "PRAGMA key = '[REDACTED]';"
        );

        assert_eq!(
            redact_sensitive_sql("SET PASSWORD FOR 'bob'@'localhost' = 'MySecret123';"),
            "SET PASSWORD FOR 'bob'@'localhost' = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql(r"SET PASSWORD FOR bob@localhost = 'p@ss\';"),
            "SET PASSWORD FOR bob@localhost = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql(
                "SET PASSWORD FOR 'alice'@'%' = 'NewPass''1' REPLACE 'OldPass\\'2';"
            ),
            "SET PASSWORD FOR 'alice'@'%' = '[REDACTED]' REPLACE '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("SET PASSWORD FOR CURRENT_USER() = 'Sec123';"),
            "SET PASSWORD FOR CURRENT_USER() = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("SET PASSWORD FOR 'bob'@'%' = PASSWORD('MyPass');"),
            "SET PASSWORD FOR 'bob'@'%' = PASSWORD('[REDACTED]');"
        );
        let multi = "SET PASSWORD FOR 'straße_ﬁ'@'%' = 'sßΐ1'; SET PASSWORD FOR 'ı_user'@'localhost' = 'sﬁ2\\';";
        let redacted_multi = redact_sensitive_sql(multi);
        assert!(!redacted_multi.contains("sßΐ1"));
        assert!(!redacted_multi.contains("sﬁ2"));
        assert_eq!(redacted_multi.matches("'[REDACTED]'").count(), 2);
    }

    #[test]
    fn test_redact_sensitive_sql_phase_e_dollar_quotes_secrets_and_kv_pairs() {
        assert_eq!(
            redact_sensitive_sql("ALTER USER alice WITH PASSWORD $$My$ecret'123$$;"),
            "ALTER USER alice WITH PASSWORD '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("CREATE ROLE bob LOGIN PASSWORD $pw$Top$$Secret!99$pw$;"),
            "CREATE ROLE bob LOGIN PASSWORD '[REDACTED]';"
        );

        assert_eq!(
            redact_sensitive_sql(
                "CREATE SECRET s3_prod (TYPE S3, KEY_ID 'AKIA123', SECRET 'wJalrXUtnFEMI/K7MDENG', SESSION_TOKEN 'FwoGZXIvYXdz');"
            ),
            "CREATE SECRET s3_prod (TYPE S3, KEY_ID 'AKIA123', SECRET '[REDACTED]', SESSION_TOKEN '[REDACTED]');"
        );
        assert_eq!(
            redact_sensitive_sql("SET s3_secret_access_key = 'SuperS3SecretKey';"),
            "SET s3_secret_access_key = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql(
                "CREATE DATABASE SCOPED CREDENTIAL my_cred WITH IDENTITY = 'sa', SECRET = 'MssqlScoped#1';"
            ),
            "CREATE DATABASE SCOPED CREDENTIAL my_cred WITH IDENTITY = 'sa', SECRET = '[REDACTED]';"
        );

        let libpq = redact_sensitive_sql(
            "host=localhost port=5432 user=pg password=MySecret123 dbname=prod",
        );
        assert!(!libpq.contains("MySecret123"));
        assert_eq!(
            libpq,
            "host=localhost port=5432 user=pg password=[REDACTED] dbname=prod"
        );

        let odbc =
            redact_sensitive_sql("Server=db.local;User Id=sa;Password=S3cr3t!#$;Encrypt=true");
        assert!(!odbc.contains("S3cr3t"));
        assert_eq!(
            odbc,
            "Server=db.local;User Id=sa;Password=[REDACTED];Encrypt=true"
        );

        assert_eq!(
            redact_sensitive_sql("PRAGMA main.key = 'CipherKey123';"),
            "PRAGMA main.key = '[REDACTED]';"
        );
        assert_eq!(
            redact_sensitive_sql("CREATE USER 'u' IDENTIFIED /* comment */ BY 'InlineSecret1';"),
            "CREATE USER 'u' IDENTIFIED /* comment */ BY '[REDACTED]';"
        );

        assert_eq!(redact_sensitive_sql(&libpq), libpq);
        assert_eq!(
            redact_sensitive_sql(
                "SELECT secret_name, password_hash FROM users WHERE password = $1;"
            ),
            "SELECT secret_name, password_hash FROM users WHERE password = $1;"
        );
    }

    #[test]
    fn test_redact_sensitive_sql_handles_at_sign_in_uri_password() {
        let sql = "ATTACH 'postgres://admin:p@ss@word@db.internal:5432/app' AS remote;";
        assert_eq!(
            redact_sensitive_sql(sql),
            "ATTACH 'postgres://admin:[REDACTED]@db.internal:5432/app' AS remote;"
        );
    }
}
