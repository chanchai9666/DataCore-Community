use super::source_stream::{
    canonical_root_parent, parse_source_directive, resolve_jailed_source_path, MAX_SOURCE_DEPTH,
};
use crate::models::transfer::{SecurityFinding, SecurityFindingSeverity, SqlSecurityScanReport};
use std::borrow::Cow;
use std::collections::HashSet;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

const MAX_REPORTED_FINDINGS: usize = 100;
const MAX_CAPTURED_QUOTED_LEN: usize = 32;

fn truncate_snippet(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    let mut chars = trimmed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}...", prefix)
    } else {
        prefix
    }
}

fn parse_dollar_tag_bytes(bytes: &[u8], start: usize) -> Option<&[u8]> {
    if start >= bytes.len() || bytes[start] != b'$' {
        return None;
    }
    let mut j = start + 1;
    if j < bytes.len() && bytes[j] == b'$' {
        return Some(&bytes[start..=j]);
    }
    if j < bytes.len() && (bytes[j].is_ascii_alphabetic() || bytes[j] == b'_') {
        j += 1;
        while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b'$' {
            return Some(&bytes[start..=j]);
        }
    }
    None
}

/// Streaming, comment-stripping, whitespace-normalizing SQL token scanner for hard-blocked
/// statements and token sequences across lines and block comments.
struct SqlHardBlockScanner {
    backslash_escapes: bool,
    dollar_quotes: bool,
    in_block_comment: bool,
    conditional_comment_depth: usize,
    in_single_quote: bool,
    in_double_quote: bool,
    dollar_tag: Option<Vec<u8>>,
    capture_quote: bool,
    quoted_buf: Vec<u8>,
    quoted_overflow: bool,
    at_stmt_start: bool,
    prev_token: Option<String>,
}

impl SqlHardBlockScanner {
    fn new(backslash_escapes: bool, dollar_quotes: bool) -> Self {
        Self {
            backslash_escapes,
            dollar_quotes,
            in_block_comment: false,
            conditional_comment_depth: 0,
            in_single_quote: false,
            in_double_quote: false,
            dollar_tag: None,
            capture_quote: false,
            quoted_buf: Vec::new(),
            quoted_overflow: false,
            at_stmt_start: true,
            prev_token: None,
        }
    }

    fn in_comment_or_quote(&self) -> bool {
        self.in_block_comment
            || self.in_single_quote
            || self.in_double_quote
            || self.dollar_tag.is_some()
    }

    fn start_quote_capture(&mut self, always: bool) {
        self.capture_quote = always || self.prev_token.as_deref() == Some("LANGUAGE");
        self.quoted_buf.clear();
        self.quoted_overflow = false;
    }

    fn push_captured_byte(&mut self, b: u8) {
        if !self.capture_quote || self.quoted_overflow {
            return;
        }
        if self.quoted_buf.len() < MAX_CAPTURED_QUOTED_LEN {
            self.quoted_buf.push(b);
        } else {
            self.quoted_overflow = true;
        }
    }

    fn finish_captured_quote(&mut self, is_double_quote: bool) -> Option<&'static str> {
        let capture = self.capture_quote;
        self.capture_quote = false;
        let hit = if capture && !self.quoted_overflow {
            if self.prev_token.as_deref() == Some("LANGUAGE")
                && self.quoted_buf.eq_ignore_ascii_case(b"c")
            {
                Some(
                    "Blocked potentially unsafe SQL import statement: native plugin/C-function loading",
                )
            } else if is_double_quote {
                std::str::from_utf8(&self.quoted_buf)
                    .ok()
                    .and_then(|s| match s.to_ascii_uppercase().as_str() {
                        "LOAD_FILE" => Some(
                            "Blocked potentially unsafe SQL import statement: server file read (LOAD_FILE)",
                        ),
                        "XP_CMDSHELL" | "SP_CONFIGURE" | "OPENROWSET" => Some(
                            "Blocked potentially unsafe SQL import statement: privileged MSSQL execution/configuration (xp_cmdshell / sp_configure / OPENROWSET)",
                        ),
                        _ => None,
                    })
            } else {
                None
            }
        } else {
            None
        };
        self.quoted_buf.clear();
        self.quoted_overflow = false;
        hit
    }

    fn check_token(&self, tok: &str) -> Option<&'static str> {
        match (self.prev_token.as_deref(), tok) {
            (Some("INTO"), "OUTFILE" | "DUMPFILE") => Some(
                "Blocked potentially unsafe SQL import statement: file write (INTO OUTFILE / INTO DUMPFILE)",
            ),
            (Some("TO" | "FROM"), "PROGRAM") => Some(
                "Blocked potentially unsafe SQL import statement: OS program execution (TO PROGRAM / FROM PROGRAM)",
            ),
            (Some("INSTALL"), "PLUGIN") | (Some("LANGUAGE"), "C") => Some(
                "Blocked potentially unsafe SQL import statement: native plugin/C-function loading",
            ),
            _ => match tok {
                "LOAD_FILE" => Some(
                    "Blocked potentially unsafe SQL import statement: server file read (LOAD_FILE)",
                ),
                "ATTACH" if self.at_stmt_start => Some(
                    "Blocked potentially unsafe SQL import statement: SQLite/DuckDB ATTACH",
                ),
                "XP_CMDSHELL" | "SP_CONFIGURE" | "OPENROWSET" => Some(
                    "Blocked potentially unsafe SQL import statement: privileged MSSQL execution/configuration (xp_cmdshell / sp_configure / OPENROWSET)",
                ),
                _ => None,
            },
        }
    }

    fn scan_chunk(&mut self, chunk: &str) -> Option<&'static str> {
        let bytes = chunk.as_bytes();
        let len = bytes.len();
        let mut i = 0;
        let mut first_hit: Option<&'static str> = None;

        while i < len {
            if self.in_block_comment {
                if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    self.in_block_comment = false;
                    i += 2;
                } else {
                    i += 1;
                }
                continue;
            }

            if self.in_single_quote {
                if self.backslash_escapes && bytes[i] == b'\\' && i + 1 < len {
                    self.push_captured_byte(bytes[i + 1]);
                    i += 2;
                } else if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        self.push_captured_byte(b'\'');
                        i += 2;
                    } else {
                        self.in_single_quote = false;
                        if let Some(reason) = self.finish_captured_quote(false) {
                            first_hit.get_or_insert(reason);
                        }
                        self.prev_token = None;
                        self.at_stmt_start = false;
                        i += 1;
                    }
                } else {
                    self.push_captured_byte(bytes[i]);
                    i += 1;
                }
                continue;
            }

            if self.in_double_quote {
                if self.backslash_escapes && bytes[i] == b'\\' && i + 1 < len {
                    self.push_captured_byte(bytes[i + 1]);
                    i += 2;
                } else if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        self.push_captured_byte(b'"');
                        i += 2;
                    } else {
                        self.in_double_quote = false;
                        if let Some(reason) = self.finish_captured_quote(true) {
                            first_hit.get_or_insert(reason);
                        }
                        self.prev_token = None;
                        self.at_stmt_start = false;
                        i += 1;
                    }
                } else {
                    self.push_captured_byte(bytes[i]);
                    i += 1;
                }
                continue;
            }

            if let Some(tag_len) = self
                .dollar_tag
                .as_ref()
                .map(|tag| (bytes[i..].starts_with(tag.as_slice()), tag.len()))
            {
                if tag_len.0 {
                    self.dollar_tag = None;
                    if let Some(reason) = self.finish_captured_quote(false) {
                        first_hit.get_or_insert(reason);
                    }
                    self.prev_token = None;
                    self.at_stmt_start = false;
                    i += tag_len.1;
                } else {
                    self.push_captured_byte(bytes[i]);
                    i += 1;
                }
                continue;
            }

            let b = bytes[i];
            if b.is_ascii_whitespace() {
                i += 1;
                continue;
            }
            if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
                i += 2;
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if self.backslash_escapes && b == b'#' {
                i += 1;
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                // MySQL `/*!50000 ... */` and MariaDB `/*M!100000 ... */` conditional comments
                // execute their SQL body, so consume only the opener prefix and scan interior tokens.
                if i + 2 < len && bytes[i + 2] == b'!' {
                    self.conditional_comment_depth += 1;
                    i += 3;
                    while i < len && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    continue;
                }
                if i + 3 < len && bytes[i + 2] == b'M' && bytes[i + 3] == b'!' {
                    self.conditional_comment_depth += 1;
                    i += 4;
                    while i < len && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    continue;
                }
                self.in_block_comment = true;
                i += 2;
                continue;
            }
            if self.conditional_comment_depth > 0
                && b == b'*'
                && i + 1 < len
                && bytes[i + 1] == b'/'
            {
                self.conditional_comment_depth -= 1;
                i += 2;
                continue;
            }
            if (b == b'E' || b == b'e' || b == b'N' || b == b'n')
                && i + 1 < len
                && bytes[i + 1] == b'\''
            {
                self.start_quote_capture(false);
                self.in_single_quote = true;
                i += 2;
                continue;
            }
            if (b == b'U' || b == b'u')
                && i + 2 < len
                && bytes[i + 1] == b'&'
                && bytes[i + 2] == b'\''
            {
                self.start_quote_capture(false);
                self.in_single_quote = true;
                i += 3;
                continue;
            }
            if b == b'\'' {
                self.start_quote_capture(false);
                self.in_single_quote = true;
                i += 1;
                continue;
            }
            if b == b'"' {
                self.start_quote_capture(true);
                self.in_double_quote = true;
                i += 1;
                continue;
            }
            if self.dollar_quotes && b == b'$' {
                if let Some(tag) = parse_dollar_tag_bytes(bytes, i) {
                    let tag_len = tag.len();
                    let tag_vec = tag.to_vec();
                    self.start_quote_capture(false);
                    self.dollar_tag = Some(tag_vec);
                    i += tag_len;
                    continue;
                }
            }
            if b == b';' {
                self.prev_token = None;
                self.at_stmt_start = true;
                i += 1;
                continue;
            }
            if b.is_ascii_alphanumeric() || b == b'_' {
                let start = i;
                i += 1;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let tok = chunk[start..i].to_ascii_uppercase();
                if let Some(reason) = self.check_token(&tok) {
                    first_hit.get_or_insert(reason);
                }
                self.prev_token = Some(tok);
                self.at_stmt_start = false;
                continue;
            }

            // Punctuation or other delimiter breaks two-token adjacency
            self.prev_token = None;
            self.at_stmt_start = false;
            i += 1;
        }

        first_hit
    }
}

/// Fail-closed dual-mode scanner checking both SQL-standard (`standard_conforming_strings=on` +
/// dollar-quoting) and MySQL (`\'` backslash escapes + `#` comments, no dollar-quoting) rules.
struct DualModeHardBlockScanner {
    standard: SqlHardBlockScanner,
    backslash: SqlHardBlockScanner,
}

impl Default for DualModeHardBlockScanner {
    fn default() -> Self {
        Self {
            standard: SqlHardBlockScanner::new(false, true),
            backslash: SqlHardBlockScanner::new(true, false),
        }
    }
}

impl DualModeHardBlockScanner {
    fn scan_chunk(&mut self, chunk: &str) -> Option<&'static str> {
        let std_hit = self.standard.scan_chunk(chunk);
        let bs_hit = self.backslash.scan_chunk(chunk);
        std_hit.or(bs_hit)
    }

    fn in_comment_or_quote(&self) -> bool {
        self.standard.in_comment_or_quote() && self.backslash.in_comment_or_quote()
    }
}

/// Extract single-quoted string literals from a SQL line (typically an `INSERT` statement)
/// to scan for second-order / stored payloads that might execute later.
fn extract_sql_string_literals(line: &str) -> Vec<String> {
    let mut literals = Vec::new();
    let mut current = String::new();
    let mut in_quote = false;
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if !in_quote {
            if ch == '\'' {
                in_quote = true;
                current.clear();
            }
        } else if ch == '\'' {
            // Escaped '' inside SQL string
            if i + 1 < chars.len() && chars[i + 1] == '\'' {
                current.push('\'');
                i += 1;
            } else {
                in_quote = false;
                if !current.is_empty() {
                    literals.push(std::mem::take(&mut current));
                }
            }
        } else if ch == '\\' && i + 1 < chars.len() {
            current.push(chars[i + 1]);
            i += 1;
        } else {
            current.push(ch);
        }
        i += 1;
    }
    literals
}

/// Inspect a single string literal extracted from an `INSERT` / `VALUES` row for
/// second-order payloads (XSS, Excel Formula Injection, or embedded command/SQL payloads).
fn inspect_inserted_literal(
    literal: &str,
    line_no: usize,
    file_name: &str,
) -> Option<SecurityFinding> {
    let trimmed = literal.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();

    // 1. Stored XSS / Script tags
    if lower.contains("<script")
        || lower.contains("javascript:")
        || lower.contains("onerror=")
        || lower.contains("onload=")
    {
        return Some(SecurityFinding {
            severity: SecurityFindingSeverity::Warning,
            category: "stored_xss_payload".to_string(),
            line_number: line_no,
            file_name: Some(file_name.to_string()),
            snippet: truncate_snippet(trimmed, 120),
            message: "Inserted data contains potential Stored XSS / script payload (<script, javascript:, or event handler).".to_string(),
        });
    }

    // 2. Excel / CSV Formula Injection (risky when exported later to Excel/CSV)
    if let Some(first) = trimmed.chars().next() {
        if matches!(first, '=' | '+' | '-' | '@') {
            let is_negative_number = first == '-'
                && trimmed.len() > 1
                && trimmed[1..].chars().all(|c| c.is_ascii_digit() || c == '.');
            let is_formula_vector = !is_negative_number
                && (lower.starts_with("=cmd")
                    || lower.starts_with("=hyperlink(")
                    || lower.starts_with("=importxml(")
                    || lower.starts_with("=webservice(")
                    || lower.starts_with("@sum(")
                    || lower.starts_with("+cmd")
                    || lower.starts_with("-cmd")
                    || (first == '=' && trimmed.contains('(') && trimmed.contains('|')));
            if is_formula_vector {
                return Some(SecurityFinding {
                    severity: SecurityFindingSeverity::Warning,
                    category: "formula_injection_payload".to_string(),
                    line_number: line_no,
                    file_name: Some(file_name.to_string()),
                    snippet: truncate_snippet(trimmed, 120),
                    message: "Inserted data starts with a spreadsheet formula injection pattern (could execute commands if exported to Excel).".to_string(),
                });
            }
        }
    }

    // 3. Embedded Shell / OS Command / Second-Order SQL execution strings in data
    if lower.contains("$(curl ")
        || lower.contains("$(wget ")
        || lower.contains("`curl ")
        || lower.contains("`wget ")
        || lower.contains("xp_cmdshell")
        || lower.contains("into outfile")
        || lower.contains("to program")
    {
        return Some(SecurityFinding {
            severity: SecurityFindingSeverity::Warning,
            category: "embedded_command_payload".to_string(),
            line_number: line_no,
            file_name: Some(file_name.to_string()),
            snippet: truncate_snippet(trimmed, 120),
            message: "Inserted data contains embedded shell or privileged SQL execution pattern."
                .to_string(),
        });
    }

    None
}

/// Returns true if a SQL statement is hard-blocked by DataCore's SQL import security policy.
pub fn is_hard_blocked_sql_statement(stmt: &str) -> Option<&'static str> {
    DualModeHardBlockScanner::default().scan_chunk(stmt)
}

#[derive(Default)]
struct SqlScanState {
    files_scanned: usize,
    total_findings: usize,
    has_blocked_statements: bool,
    findings: Vec<SecurityFinding>,
    active_stack: HashSet<PathBuf>,
    visited_files: HashSet<PathBuf>,
}

impl SqlScanState {
    fn push_finding(&mut self, finding: SecurityFinding) {
        if finding.severity == SecurityFindingSeverity::Blocked {
            self.has_blocked_statements = true;
        }
        self.total_findings += 1;
        if self.findings.len() < MAX_REPORTED_FINDINGS {
            self.findings.push(finding);
        }
    }
}

fn extract_source_targets(trimmed: &str) -> Vec<String> {
    if let Some(target) = parse_source_directive(trimmed) {
        return vec![target];
    }
    if trimmed.contains(';') {
        return trimmed
            .split(';')
            .filter_map(parse_source_directive)
            .collect();
    }
    Vec::new()
}

fn scan_sql_file_recursive(
    path: &Path,
    root_canonical_parent: &Path,
    depth: usize,
    state: &mut SqlScanState,
) -> Result<(), String> {
    let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !state.active_stack.insert(canon.clone()) {
        return Ok(());
    }
    if !state.visited_files.insert(canon.clone()) {
        state.active_stack.remove(&canon);
        return Ok(());
    }

    let res = (|| -> Result<(), String> {
        let stream_reader = crate::services::transfer_compression::open_decompressed_reader(
            &path.to_string_lossy(),
        )
        .map_err(|e| {
            format!(
                "Failed to open '{}' for security scan: {}",
                path.display(),
                e
            )
        })?;
        state.files_scanned += 1;
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string());

        let mut reader = BufReader::with_capacity(256 * 1024, stream_reader);
        let mut raw_buf = Vec::new();
        let mut line_no = 0usize;
        let mut hard_block_scanner = DualModeHardBlockScanner::default();

        loop {
            raw_buf.clear();
            let bytes_read = reader.read_until(b'\n', &mut raw_buf).map_err(|e| {
                format!(
                    "Failed to read '{}' for security scan at line {}: {}",
                    path.display(),
                    line_no + 1,
                    e
                )
            })?;
            if bytes_read == 0 {
                break;
            }
            line_no += 1;
            while matches!(raw_buf.last(), Some(b'\n' | b'\r')) {
                raw_buf.pop();
            }

            let line: Cow<'_, str> = match std::str::from_utf8(&raw_buf) {
                Ok(s) => Cow::Borrowed(s),
                Err(_) => {
                    let lossy = String::from_utf8_lossy(&raw_buf);
                    state.push_finding(SecurityFinding {
                        severity: SecurityFindingSeverity::Blocked,
                        category: "invalid_utf8_encoding".to_string(),
                        line_number: line_no,
                        file_name: Some(file_name.clone()),
                        snippet: truncate_snippet(lossy.trim(), 140),
                        message: "Blocked SQL import line with invalid UTF-8 byte sequence (fail-closed against encoding-based scan evasion).".to_string(),
                    });
                    lossy
                }
            };
            let trimmed = line.trim();
            let starts_in_comment_or_quote = hard_block_scanner.in_comment_or_quote();

            // 1. Check hard-blocked SQL statements across lines and comments
            let hard_blocked = if let Some(reason) = hard_block_scanner.scan_chunk(&line) {
                state.push_finding(SecurityFinding {
                    severity: SecurityFindingSeverity::Blocked,
                    category: "blocked_sql_statement".to_string(),
                    line_number: line_no,
                    file_name: Some(file_name.clone()),
                    snippet: truncate_snippet(trimmed, 140),
                    message: reason.to_string(),
                });
                true
            } else {
                false
            };

            // 2. Expand and jail `source` / `\.` directives so included scripts are pre-scanned too
            if !starts_in_comment_or_quote && !trimmed.is_empty() && !trimmed.starts_with("--") {
                for target_rel in extract_source_targets(trimmed) {
                    match resolve_jailed_source_path(path, &target_rel, root_canonical_parent) {
                        Ok(safe_target) => {
                            if depth + 1 > MAX_SOURCE_DEPTH {
                                state.push_finding(SecurityFinding {
                                    severity: SecurityFindingSeverity::Blocked,
                                    category: "blocked_source_directive".to_string(),
                                    line_number: line_no,
                                    file_name: Some(file_name.clone()),
                                    snippet: truncate_snippet(trimmed, 140),
                                    message: format!(
                                        "Blocked SQL source directive '{}': maximum include depth ({}) exceeded.",
                                        target_rel, MAX_SOURCE_DEPTH
                                    ),
                                });
                            } else if state.active_stack.contains(&safe_target) {
                                state.push_finding(SecurityFinding {
                                    severity: SecurityFindingSeverity::Blocked,
                                    category: "blocked_source_directive".to_string(),
                                    line_number: line_no,
                                    file_name: Some(file_name.clone()),
                                    snippet: truncate_snippet(trimmed, 140),
                                    message: format!(
                                        "Blocked SQL source directive '{}': cyclic include detected.",
                                        target_rel
                                    ),
                                });
                            } else {
                                scan_sql_file_recursive(
                                    &safe_target,
                                    root_canonical_parent,
                                    depth + 1,
                                    state,
                                )?;
                            }
                        }
                        Err(reason) => {
                            state.push_finding(SecurityFinding {
                                severity: SecurityFindingSeverity::Blocked,
                                category: "blocked_source_directive".to_string(),
                                line_number: line_no,
                                file_name: Some(file_name.clone()),
                                snippet: truncate_snippet(trimmed, 140),
                                message: format!(
                                    "Blocked unsafe SQL source directive '{}': {}",
                                    target_rel, reason
                                ),
                            });
                        }
                    }
                }
            }

            if hard_blocked || trimmed.is_empty() || trimmed.starts_with("--") {
                continue;
            }

            // 3. Check persistent execution objects (triggers, scheduled events, stored routines)
            let upper = trimmed.to_ascii_uppercase();
            if upper.contains("CREATE TRIGGER")
                || upper.contains("CREATE DEFINER")
                || upper.contains("CREATE EVENT")
                || upper.contains("CREATE PROCEDURE")
                || upper.contains("CREATE FUNCTION")
            {
                state.push_finding(SecurityFinding {
                    severity: SecurityFindingSeverity::Warning,
                    category: "persistent_sql_routine".to_string(),
                    line_number: line_no,
                    file_name: Some(file_name.clone()),
                    snippet: truncate_snippet(trimmed, 140),
                    message: "Creates a persistent trigger, event, or stored routine that can execute automatically later.".to_string(),
                });
            }

            // 4. Scan string values in INSERT / VALUES lines for second-order payloads
            if upper.starts_with("INSERT ") || upper.contains(" VALUES") || trimmed.starts_with('(')
            {
                for lit in extract_sql_string_literals(trimmed) {
                    if let Some(finding) = inspect_inserted_literal(&lit, line_no, &file_name) {
                        state.push_finding(finding);
                    }
                }
            }
        }

        Ok(())
    })();

    state.active_stack.remove(&canon);
    res
}

/// Stream-scan a list of SQL/plain-dump files (plus any jailed `source` / `\.` includes) for
/// dangerous SQL statements, persistent triggers/events, and suspicious payloads embedded inside
/// `INSERT` data rows.
pub fn scan_sql_files_security_impl(
    file_paths: &[PathBuf],
) -> Result<SqlSecurityScanReport, String> {
    let mut state = SqlScanState::default();

    for path in file_paths {
        if !path.exists() || !path.is_file() {
            continue;
        }
        // Skip binary PGDMP files
        if path
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase().ends_with(".dump"))
            .unwrap_or(false)
            && crate::services::data_transfer::is_pg_custom_binary_dump(path)
        {
            continue;
        }

        let root_canonical_parent = canonical_root_parent(path)?;
        scan_sql_file_recursive(path, &root_canonical_parent, 0, &mut state)?;
    }

    let truncated_findings_count = state.total_findings.saturating_sub(state.findings.len());

    Ok(SqlSecurityScanReport {
        files_scanned: state.files_scanned,
        total_findings: state.total_findings,
        has_blocked_statements: state.has_blocked_statements,
        findings: state.findings,
        truncated_findings_count,
    })
}

#[cfg(test)]
mod sql_security_scanner_tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_hard_blocked_sql_and_persistent_routine_and_insert_payloads() {
        let dir = tempdir().unwrap();
        let sql_path = dir.path().join("suspicious.sql");
        std::fs::write(
            &sql_path,
            r#"CREATE TABLE users (id INT, bio TEXT);
CREATE TRIGGER auto_exec AFTER INSERT ON users FOR EACH ROW BEGIN END;
INSERT INTO users VALUES (1, '<script>alert(1)</script>');
INSERT INTO users VALUES (2, '=CMD|''/C calc''!A0');
INSERT INTO users VALUES (3, 'normal user bio -50');
SELECT * FROM users INTO OUTFILE '/tmp/leak.txt';
EXEC xp_cmdshell 'whoami';
"#,
        )
        .unwrap();

        let report = scan_sql_files_security_impl(&[sql_path]).unwrap();
        assert_eq!(report.files_scanned, 1);
        assert!(report.has_blocked_statements);
        assert!(report
            .findings
            .iter()
            .any(|f| f.category == "persistent_sql_routine"));
        assert!(report
            .findings
            .iter()
            .any(|f| f.category == "stored_xss_payload"));
        assert!(report
            .findings
            .iter()
            .any(|f| f.category == "formula_injection_payload"));
        assert!(
            report
                .findings
                .iter()
                .filter(|f| f.severity == SecurityFindingSeverity::Blocked)
                .count()
                == 2
        );
        // Normal negative number '-50' should not trigger formula injection
        assert!(!report
            .findings
            .iter()
            .any(|f| f.snippet.contains("normal user bio")));
    }

    #[test]
    fn test_lexical_evasion_comments_and_multiline() {
        let blocked_cases = [
            "SELECT * FROM users INTO/**/OUTFILE '/tmp/leak.txt';",
            "SELECT * FROM users INTO /* comment */ DUMPFILE '/tmp/leak.txt';",
            "COPY users TO\nPROGRAM 'id';",
            "COPY users FROM\n/* c */ PROGRAM 'cat /etc/passwd';",
            "INSERT INTO a SELECT LOAD_FILE('/etc/passwd');",
            "INSERT INTO a SELECT LOAD_FILE /**/ ('/etc/passwd');",
            "INSTALL /* c */ PLUGIN evil SONAME 'evil.so';",
            "CREATE FUNCTION f() RETURNS int AS 'evil' LANGUAGE /* c */ C;",
            "/* c */ ATTACH DATABASE '/tmp/x.db' AS x;",
            "SELECT 1; /* c */ ATTACH '/tmp/x.db' AS x;",
            "EXEC dbo.xp_cmdshell 'whoami';",
            "EXEC sp_configure 'show advanced options', 1;",
            "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;');",
        ];
        for stmt in blocked_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_some(),
                "expected hard block for: {}",
                stmt
            );
        }

        let safe_cases = [
            "SELECT * FROM attach WHERE name = 'into outfile';",
            "INSERT INTO logs VALUES ('how to program in C');",
            "SELECT id, name FROM users WHERE bio != 'xp_cmdshell';",
        ];
        for stmt in safe_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_none(),
                "expected safe statement to pass: {}",
                stmt
            );
        }

        let dir = tempdir().unwrap();
        let sql_path = dir.path().join("evasion.sql");
        std::fs::write(
            &sql_path,
            "COPY users TO\nPROGRAM 'id';\nSELECT * FROM users INTO/**/OUTFILE '/tmp/x';\n",
        )
        .unwrap();
        let report = scan_sql_files_security_impl(&[sql_path]).unwrap();
        assert!(report.has_blocked_statements);
        assert_eq!(
            report
                .findings
                .iter()
                .filter(|f| f.severity == SecurityFindingSeverity::Blocked)
                .count(),
            2
        );
    }

    #[test]
    fn test_mysql_conditional_comments_blocked_and_regular_comments_ignored() {
        let blocked_cases = [
            "/*!50000 INTO OUTFILE '/tmp/pwn' */",
            "SELECT * FROM users /*!50000 INTO OUTFILE '/tmp/pwn' */;",
            "SELECT * FROM users /*! INTO DUMPFILE '/tmp/pwn' */;",
            "SELECT * FROM users INTO /*!50000 OUTFILE */ '/tmp/pwn';",
            "SELECT * FROM users /*!50000 INTO */ OUTFILE '/tmp/pwn';",
            "SELECT * FROM users /*M!100000 INTO OUTFILE '/tmp/pwn' */;",
        ];
        for stmt in blocked_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_some(),
                "expected conditional comment hard block for: {}",
                stmt
            );
        }

        let safe_cases = [
            "/* INTO OUTFILE '/tmp/pwn' */ SELECT 1;",
            "/*!40101 SET NAMES utf8mb4 */;",
            "/*!50003 CREATE TABLE safe_t (id INT) */;",
        ];
        for stmt in safe_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_none(),
                "expected safe statement to pass: {}",
                stmt
            );
        }

        let dir = tempdir().unwrap();
        let sql_path = dir.path().join("cond.sql");
        std::fs::write(
            &sql_path,
            "/*!40101 SET NAMES utf8mb4 */;\nSELECT * FROM users /*!50000 INTO OUTFILE '/tmp/pwn' */;\n",
        )
        .unwrap();
        let report = scan_sql_files_security_impl(&[sql_path]).unwrap();
        assert!(report.has_blocked_statements);
        assert_eq!(
            report
                .findings
                .iter()
                .filter(|f| f.severity == SecurityFindingSeverity::Blocked)
                .count(),
            1
        );
    }

    #[test]
    fn test_backslash_escape_differential_and_dollar_quotes() {
        let blocked_cases = [
            "SELECT '\\'; COPY users TO PROGRAM 'id'; --'",
            "SELECT 'a\\' ; -- ' ; SELECT * FROM users INTO OUTFILE '/tmp/pwn' ; -- '",
            "SELECT $$ ' $$; COPY users TO PROGRAM 'id'; --",
            "SELECT $tag$ ' $tag$; COPY users TO PROGRAM 'id'; --",
            "DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT * FROM users INTO OUTFILE '/tmp/pwn'; END$$\nDELIMITER ;",
        ];
        for stmt in blocked_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_some(),
                "expected hard block for differential/dollar-quote payload: {}",
                stmt
            );
        }

        let safe_cases = [
            "INSERT INTO users VALUES (1, 'O\\'Brien');",
            "SELECT 'C:\\temp\\';",
            "DELIMITER $$\nCREATE PROCEDURE GetUsers() BEGIN SELECT * FROM users; END$$\nDELIMITER ;",
        ];
        for stmt in safe_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_none(),
                "expected benign statement to pass: {}",
                stmt
            );
        }

        let dir = tempdir().unwrap();
        let sql_path = dir.path().join("backslash.sql");
        std::fs::write(&sql_path, "SELECT '\\'; COPY users TO PROGRAM 'id'; --'\n").unwrap();
        let report = scan_sql_files_security_impl(&[sql_path]).unwrap();
        assert!(report.has_blocked_statements);
    }

    #[test]
    fn test_language_c_quoted_variants_blocked() {
        let blocked_cases = [
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE 'c';",
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE 'C';",
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE \"c\";",
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE \"C\";",
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE /* comment */ 'c';",
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE\n'c';",
            "CREATE FUNCTION f() RETURNS int AS 'evil.so' LANGUAGE $$c$$;",
        ];
        for stmt in blocked_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_some(),
                "expected LANGUAGE C hard block for: {}",
                stmt
            );
        }

        let safe_cases = [
            "CREATE FUNCTION f() RETURNS int AS 'SELECT 1' LANGUAGE 'sql';",
            "CREATE FUNCTION f() RETURNS int AS 'SELECT 1' LANGUAGE 'plpgsql';",
            "SELECT 'c';",
            "SELECT \"c\" FROM t;",
        ];
        for stmt in safe_cases {
            assert!(
                is_hard_blocked_sql_statement(stmt).is_none(),
                "expected safe statement to pass: {}",
                stmt
            );
        }
    }

    #[test]
    fn test_invalid_utf8_line_fails_closed_and_scans_embedded_sql() {
        let dir = tempdir().unwrap();
        let sql_path = dir.path().join("invalid_utf8.sql");
        std::fs::write(
            &sql_path,
            b"/* \x80 */ SELECT * FROM users INTO OUTFILE '/tmp/pwn';\n",
        )
        .unwrap();

        let report = scan_sql_files_security_impl(&[sql_path]).unwrap();
        assert!(report.has_blocked_statements);
        assert!(
            report
                .findings
                .iter()
                .any(|f| f.category == "invalid_utf8_encoding"
                    && f.severity == SecurityFindingSeverity::Blocked),
            "expected invalid_utf8_encoding blocked finding, got: {:?}",
            report.findings
        );
        assert!(
            report
                .findings
                .iter()
                .any(|f| f.category == "blocked_sql_statement"
                    && f.severity == SecurityFindingSeverity::Blocked),
            "expected embedded blocked_sql_statement finding, got: {:?}",
            report.findings
        );

        let only_bad_utf8 = dir.path().join("only_bad.sql");
        std::fs::write(&only_bad_utf8, b"-- comment \xff\xfe\nSELECT 1;\n").unwrap();
        let report2 = scan_sql_files_security_impl(&[only_bad_utf8]).unwrap();
        assert!(report2.has_blocked_statements);
        assert!(report2
            .findings
            .iter()
            .any(|f| f.category == "invalid_utf8_encoding"));
    }

    #[test]
    fn test_prescan_expands_source_directives_and_enforces_jail_and_cycles() {
        let parent = tempdir().unwrap();
        let root_dir = parent.path().join("import_root");
        let sub_dir = root_dir.join("sub");
        let outside_dir = parent.path().join("outside");
        std::fs::create_dir_all(&sub_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let outside_sql = outside_dir.join("secret.sql");
        std::fs::write(&outside_sql, "SELECT 1;\n").unwrap();

        // 1. In-jail included file with dangerous SQL must be scanned and blocked
        let evil_child = sub_dir.join("evil.sql");
        std::fs::write(
            &evil_child,
            "SELECT * FROM users INTO OUTFILE '/tmp/pwn';\n",
        )
        .unwrap();
        let main_evil = root_dir.join("main_evil.sql");
        std::fs::write(&main_evil, "SELECT 1;\nsource sub/evil.sql;\n").unwrap();

        let report = scan_sql_files_security_impl(&[main_evil]).unwrap();
        assert_eq!(report.files_scanned, 2);
        assert!(report.has_blocked_statements);
        assert!(report
            .findings
            .iter()
            .any(|f| f.file_name.as_deref() == Some("evil.sql")
                && f.category == "blocked_sql_statement"));

        // 2. Inline `SELECT 1; \. sub/evil.sql` must also be expanded and blocked
        let main_inline = root_dir.join("main_inline.sql");
        std::fs::write(&main_inline, "SELECT 1; \\. sub/evil.sql\n").unwrap();
        let report_inline = scan_sql_files_security_impl(&[main_inline]).unwrap();
        assert_eq!(report_inline.files_scanned, 2);
        assert!(report_inline.has_blocked_statements);

        // 3. Clean in-jail `\. sub/clean.sql` passes with zero findings
        let clean_child = sub_dir.join("clean.sql");
        std::fs::write(&clean_child, "INSERT INTO t VALUES (1, 'ok');\n").unwrap();
        let main_clean = root_dir.join("main_clean.sql");
        std::fs::write(
            &main_clean,
            "CREATE TABLE t (id INT, v TEXT);\n\\. sub/clean.sql\n",
        )
        .unwrap();
        let report_clean = scan_sql_files_security_impl(&[main_clean]).unwrap();
        assert_eq!(report_clean.files_scanned, 2);
        assert!(!report_clean.has_blocked_statements);
        assert_eq!(report_clean.total_findings, 0);

        // 4. Relative `..` escape outside root dir must be blocked
        let main_traversal = root_dir.join("main_traversal.sql");
        std::fs::write(&main_traversal, "source ../outside/secret.sql;\n").unwrap();
        let report_trav = scan_sql_files_security_impl(&[main_traversal]).unwrap();
        assert!(report_trav.has_blocked_statements);
        assert!(report_trav
            .findings
            .iter()
            .any(|f| f.category == "blocked_source_directive"));

        // 5. Absolute path outside root dir must be blocked
        let main_abs = root_dir.join("main_abs.sql");
        std::fs::write(
            &main_abs,
            format!("source {};\n", outside_sql.to_string_lossy()),
        )
        .unwrap();
        let report_abs = scan_sql_files_security_impl(&[main_abs]).unwrap();
        assert!(report_abs.has_blocked_statements);
        assert!(report_abs
            .findings
            .iter()
            .any(|f| f.category == "blocked_source_directive"));

        // 6. Cyclic source directive must be caught without infinite recursion
        let cyclic = root_dir.join("cyclic.sql");
        std::fs::write(&cyclic, "source cyclic.sql;\n").unwrap();
        let report_cyclic = scan_sql_files_security_impl(&[cyclic]).unwrap();
        assert!(report_cyclic.has_blocked_statements);
        assert!(report_cyclic
            .findings
            .iter()
            .any(|f| f.category == "blocked_source_directive"));
    }

    #[test]
    fn test_phase1_blocks_postgres_escape_and_unicode_language_c() {
        let dir = tempdir().unwrap();
        let f_escape = dir.path().join("escape_lang_c.sql");
        std::fs::write(
            &f_escape,
            "CREATE FUNCTION evil() RETURNS void AS '/tmp/evil.so', 'evil' LANGUAGE E'c';\n",
        )
        .unwrap();
        let report_e = scan_sql_files_security_impl(&[f_escape]).unwrap();
        assert!(
            report_e.has_blocked_statements,
            "LANGUAGE E'c' must be blocked"
        );

        let f_unicode = dir.path().join("unicode_lang_c.sql");
        std::fs::write(
            &f_unicode,
            "CREATE FUNCTION evil2() RETURNS void AS '/tmp/evil.so', 'evil' LANGUAGE U&'c';\n",
        )
        .unwrap();
        let report_u = scan_sql_files_security_impl(&[f_unicode]).unwrap();
        assert!(
            report_u.has_blocked_statements,
            "LANGUAGE U&'c' must be blocked"
        );
    }
}
