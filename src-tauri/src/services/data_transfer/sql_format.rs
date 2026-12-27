use super::*;
use crate::error::AppError;
use crate::models::CellValue;

///
/// Any value starting with `=`, `+`, `-`, `@`, `\t`, or `\r` — or whose first non-whitespace
/// character is `=`, `+`, `-`, or `@` — is prefixed with a single quote (`'`) so spreadsheet
/// applications (Excel, LibreOffice Calc, Google Sheets) render it as literal text instead of
/// executing it as a formula.
pub fn neutralize_csv_formula(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    let starts_dangerous = matches!(
        value.chars().next(),
        Some('=' | '+' | '-' | '@' | '\t' | '\r')
    );
    let trimmed_starts_dangerous = matches!(
        value.trim_start().chars().next(),
        Some('=' | '+' | '-' | '@')
    );
    if starts_dangerous || trimmed_starts_dangerous {
        format!("'{}", value)
    } else {
        value.to_string()
    }
}

const SECRET_PII_PATTERNS: &[&str] = &[
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "access_token",
    "accesstoken",
    "refresh_token",
    "refreshtoken",
    "auth_token",
    "authtoken",
    "private_key",
    "privatekey",
    "credential",
];

const EMAIL_PII_PATTERNS: &[&str] = &["email", "mail"];
const CVV_PII_PATTERNS: &[&str] = &["cvv", "cvc"];

const OTHER_PII_PATTERNS: &[&str] = &[
    "ssn",
    "social_security",
    "social_security_number",
    "national_id",
    "nationalid",
    "citizen_id",
    "citizenid",
    "tax_id",
    "taxid",
    "passport",
    "passport_number",
    "dob",
    "date_of_birth",
    "birth_date",
    "first_name",
    "firstname",
    "last_name",
    "lastname",
    "full_name",
    "fullname",
    "credit_card",
    "creditcard",
    "card_num",
    "card_number",
    "cardnumber",
    "cc_num",
    "ccnum",
    "iban",
    "bank_account",
    "phone",
    "phone_number",
    "telephone",
    "tel",
    "mobile",
    "mobile_no",
    "home_address",
    "street_address",
    "address",
    "line_id",
    "lineid",
];

fn matches_pii_pattern(normalized: &str, patterns: &[&str]) -> bool {
    patterns.iter().any(|&pat| {
        normalized == pat
            || normalized.starts_with(&format!("{}_", pat))
            || normalized.ends_with(&format!("_{}", pat))
            || normalized.contains(&format!("_{}_", pat))
    })
}

pub(crate) fn is_pii_sensitive_column(column_name: &str) -> bool {
    let trimmed = column_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let normalized = trimmed.to_ascii_lowercase();
    matches_pii_pattern(&normalized, SECRET_PII_PATTERNS)
        || matches_pii_pattern(&normalized, EMAIL_PII_PATTERNS)
        || matches_pii_pattern(&normalized, CVV_PII_PATTERNS)
        || matches_pii_pattern(&normalized, OTHER_PII_PATTERNS)
}

#[cfg(test)]
pub(crate) fn mask_pii_cell_value(cell: &CellValue, column_name: &str) -> CellValue {
    mask_pii_cell_value_with_mode(cell, column_name, None)
}

pub(crate) fn mask_pii_cell_value_with_mode(
    cell: &CellValue,
    column_name: &str,
    mode: Option<&str>,
) -> CellValue {
    let raw = match cell {
        CellValue::Null => return CellValue::Null,
        CellValue::Text(s) => s.clone(),
        CellValue::Integer(i) => i.to_string(),
        CellValue::Float(f) => f.to_string(),
        CellValue::Boolean(b) => b.to_string(),
        CellValue::Json(v) => v.to_string(),
        CellValue::Bytes(b) => b.clone(),
    };
    if raw.is_empty() {
        return CellValue::Text(String::new());
    }
    if let Some(m) = mode {
        match m {
            "none" => return cell.clone(),
            "full" => return CellValue::Text("••••••••".to_string()),
            "email" => {
                if let Some((local, domain)) = raw.split_once('@') {
                    if !local.is_empty() && !domain.is_empty() {
                        let chars: Vec<char> = local.chars().collect();
                        if chars.len() <= 2 {
                            return CellValue::Text(format!("•@{}", domain));
                        }
                        let masked_mid = "•".repeat(chars.len().saturating_sub(2).max(1));
                        return CellValue::Text(format!(
                            "{}{}{}@{}",
                            chars[0],
                            masked_mid,
                            chars[chars.len() - 1],
                            domain
                        ));
                    }
                }
                return CellValue::Text("••••••••".to_string());
            }
            "last4" => {
                let chars: Vec<char> = raw.chars().collect();
                if chars.len() > 4 {
                    let prefix = "•".repeat(chars.len() - 4);
                    let tail: String = chars[chars.len() - 4..].iter().collect();
                    return CellValue::Text(format!("{}{}", prefix, tail));
                }
                return CellValue::Text("••••••••".to_string());
            }
            "first2" => {
                let chars: Vec<char> = raw.chars().collect();
                if chars.len() > 2 {
                    let head: String = chars[..2].iter().collect();
                    let suffix = "•".repeat((chars.len() - 2).max(4));
                    return CellValue::Text(format!("{}{}", head, suffix));
                }
                return CellValue::Text("••••••••".to_string());
            }
            "first_last" => {
                let chars: Vec<char> = raw.chars().collect();
                if chars.len() > 4 {
                    let head: String = chars[..2].iter().collect();
                    let tail: String = chars[chars.len() - 2..].iter().collect();
                    let mid = "•".repeat((chars.len() - 4).max(2));
                    return CellValue::Text(format!("{}{}{}", head, mid, tail));
                }
                if chars.len() > 2 {
                    let mid = "•".repeat(chars.len() - 2);
                    return CellValue::Text(format!(
                        "{}{}{}",
                        chars[0],
                        mid,
                        chars[chars.len() - 1]
                    ));
                }
                return CellValue::Text("••••••••".to_string());
            }
            _ => {}
        }
    }
    let col = column_name.trim().to_ascii_lowercase();
    if matches_pii_pattern(&col, SECRET_PII_PATTERNS) {
        return CellValue::Text("••••••••".to_string());
    }
    if matches_pii_pattern(&col, EMAIL_PII_PATTERNS) {
        if let Some((local, domain)) = raw.split_once('@') {
            if !local.is_empty() && !domain.is_empty() {
                let chars: Vec<char> = local.chars().collect();
                if chars.len() <= 2 {
                    return CellValue::Text(format!("•@{}", domain));
                }
                let masked_mid = "•".repeat(chars.len().saturating_sub(2).max(1));
                return CellValue::Text(format!(
                    "{}{}{}@{}",
                    chars[0],
                    masked_mid,
                    chars[chars.len() - 1],
                    domain
                ));
            }
        }
        return CellValue::Text("••••••••".to_string());
    }
    if matches_pii_pattern(&col, CVV_PII_PATTERNS) {
        let len = raw.chars().count().max(3);
        return CellValue::Text("•".repeat(len));
    }
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() > 4 {
        let prefix = "•".repeat(chars.len() - 4);
        let tail: String = chars[chars.len() - 4..].iter().collect();
        CellValue::Text(format!("{}{}", prefix, tail))
    } else {
        CellValue::Text("••••••••".to_string())
    }
}

pub(crate) fn mask_pii_chunk_rows(
    columns: &[crate::models::ColumnMeta],
    rows: &[Vec<CellValue>],
    mask_rules: Option<&std::collections::HashMap<String, String>>,
) -> Option<Vec<Vec<CellValue>>> {
    let modes: Vec<Option<String>> = columns
        .iter()
        .map(|c| {
            let key = c.name.trim().to_ascii_lowercase();
            if let Some(rule) = mask_rules.and_then(|r| r.get(&key)) {
                if rule == "none" {
                    None
                } else {
                    Some(rule.clone())
                }
            } else if is_pii_sensitive_column(&c.name) {
                Some("auto".to_string())
            } else {
                None
            }
        })
        .collect();
    if !modes.iter().any(|m| m.is_some()) {
        return None;
    }
    let masked = rows
        .iter()
        .map(|row| {
            row.iter()
                .enumerate()
                .map(|(i, cell)| {
                    if let Some(Some(mode)) = modes.get(i) {
                        let mode_arg = if mode == "auto" {
                            None
                        } else {
                            Some(mode.as_str())
                        };
                        mask_pii_cell_value_with_mode(cell, &columns[i].name, mode_arg)
                    } else {
                        cell.clone()
                    }
                })
                .collect()
        })
        .collect();
    Some(masked)
}

pub(super) fn cell_to_csv_field(cell: &CellValue) -> String {
    match cell {
        CellValue::Null => String::new(),
        CellValue::Text(s) => neutralize_csv_formula(s),
        CellValue::Integer(i) => i.to_string(),
        CellValue::Float(f) => f.to_string(),
        CellValue::Boolean(b) => b.to_string(),
        CellValue::Json(v) => {
            if v.is_number() {
                v.to_string()
            } else {
                neutralize_csv_formula(&v.to_string())
            }
        }
        CellValue::Bytes(b) => neutralize_csv_formula(b),
    }
}

pub(super) fn is_plain_finite_number(value: &str) -> bool {
    if value.is_empty()
        || value != value.trim()
        || value.starts_with('+')
        || value.contains('\t')
        || value.contains('\r')
    {
        return false;
    }
    value.parse::<i64>().is_ok() || value.parse::<f64>().is_ok_and(|f| f.is_finite())
}

/// Scans `buf` (assumed to start at a CSV record boundary) and returns the byte offset
/// immediately after the last unquoted `\n` (end of the last complete CSV record), or `0`
/// if `buf` does not yet contain a complete terminated record.
///
/// Quote-aware for RFC-4180 / PostgreSQL `COPY ... WITH (FORMAT csv)` doubled quotes (`""`)
/// and quoted multiline fields so embedded newlines never split a record mid-field.
pub(super) fn find_last_complete_csv_record_end(buf: &[u8], delim: u8) -> usize {
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut last_record_end = 0usize;
    let mut i = 0usize;
    while i < buf.len() {
        let b = buf[i];
        if in_quotes {
            if b == b'"' {
                if i + 1 < buf.len() && buf[i + 1] == b'"' {
                    i += 2;
                    continue;
                }
                in_quotes = false;
            }
        } else if b == b'"' && at_field_start {
            in_quotes = true;
            at_field_start = false;
        } else if b == delim {
            at_field_start = true;
        } else if b == b'\n' {
            last_record_end = i + 1;
            at_field_start = true;
        } else if b != b'\r' {
            at_field_start = false;
        }
        i += 1;
    }
    last_record_end
}

pub(super) fn neutralize_csv_copy_chunk(
    chunk: &[u8],
    delim: char,
) -> Result<(Vec<u8>, usize), AppError> {
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delim as u8)
        .has_headers(false)
        .flexible(true)
        .from_reader(chunk);
    let mut out = Vec::with_capacity(chunk.len() + 16);
    let mut record_count = 0usize;
    {
        let mut writer = csv::WriterBuilder::new()
            .delimiter(delim as u8)
            .from_writer(&mut out);
        for result in reader.records() {
            let record = result.map_err(|e| {
                AppError::Other(format!("CSV copy neutralization parse error: {}", e))
            })?;
            record_count += 1;
            let safe_fields: Vec<String> = record
                .iter()
                .map(|field| {
                    if is_plain_finite_number(field) {
                        field.to_string()
                    } else {
                        neutralize_csv_formula(field)
                    }
                })
                .collect();
            writer.write_record(&safe_fields).map_err(|e| {
                AppError::Other(format!("CSV copy neutralization write error: {}", e))
            })?;
        }
        writer
            .flush()
            .map_err(|e| AppError::Other(format!("CSV copy neutralization flush error: {}", e)))?;
    }
    Ok((out, record_count))
}

pub(super) struct JsonRow<'a> {
    pub(super) col_names: &'a [&'a str],
    pub(super) row: &'a [CellValue],
}

impl<'a> serde::Serialize for JsonRow<'a> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(self.row.len()))?;
        for (i, cell) in self.row.iter().enumerate() {
            let key = self.col_names.get(i).copied().unwrap_or("unknown");
            match cell {
                CellValue::Null => map.serialize_entry(key, &())?,
                CellValue::Text(s) => map.serialize_entry(key, s)?,
                CellValue::Integer(n) => map.serialize_entry(key, n)?,
                CellValue::Float(f) => {
                    if f.is_finite() {
                        map.serialize_entry(key, f)?;
                    } else {
                        map.serialize_entry(key, &())?;
                    }
                }
                CellValue::Boolean(b) => map.serialize_entry(key, b)?,
                CellValue::Json(v) => map.serialize_entry(key, v)?,
                CellValue::Bytes(b) => map.serialize_entry(key, b)?,
            }
        }
        map.end()
    }
}

pub(super) fn write_pretty_indented_json_row(
    out: &mut Vec<u8>,
    col_names: &[&str],
    row: &[CellValue],
) -> Result<(), AppError> {
    let mut tmp = Vec::with_capacity(256);
    serde_json::to_writer_pretty(&mut tmp, &JsonRow { col_names, row })
        .map_err(|e| AppError::Other(format!("JSON serialization error: {}", e)))?;
    out.extend_from_slice(b"  ");
    for &b in &tmp {
        out.push(b);
        if b == b'\n' {
            out.extend_from_slice(b"  ");
        }
    }
    Ok(())
}

/// Returns `Err(ValueError)` if `target_type` is numeric or boolean and the value cannot be parsed,
/// preventing silent NULL conversions.
/// Returns true when the base SQL type name (before any `(` parameters or modifiers)
/// represents an integer type (avoids false positives like `POINT` / `MULTIPOINT` / `INTERVAL`
/// containing the substring `"int"`).
pub(crate) fn is_integer_type_name(data_type: &str) -> bool {
    let upper = data_type.trim().to_uppercase();
    let base = upper.split('(').next().unwrap_or(&upper).trim();
    base.split_whitespace().any(|tok| {
        matches!(
            tok,
            "INT"
                | "INTEGER"
                | "BIGINT"
                | "SMALLINT"
                | "TINYINT"
                | "MEDIUMINT"
                | "INT2"
                | "INT4"
                | "INT8"
                | "SERIAL"
                | "BIGSERIAL"
                | "SMALLSERIAL"
                | "HUGEINT"
                | "UTINYINT"
                | "USMALLINT"
                | "UINTEGER"
                | "UBIGINT"
        )
    })
}

pub(crate) fn is_valid_decimal_literal(trimmed: &str) -> bool {
    let s = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    if s.is_empty() {
        return false;
    }
    let (mantissa, exp_part) = match s.find(['e', 'E']) {
        Some(idx) => (&s[..idx], Some(&s[idx + 1..])),
        None => (s, None),
    };
    if let Some(exp) = exp_part {
        let exp_digits = exp.strip_prefix(['+', '-']).unwrap_or(exp);
        if exp_digits.is_empty() || !exp_digits.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    let mut parts = mantissa.split('.');
    let int_part = parts.next().unwrap_or("");
    let frac_part = parts.next();
    if parts.next().is_some() {
        return false;
    }
    let has_int = !int_part.is_empty() && int_part.bytes().all(|b| b.is_ascii_digit());
    let has_frac = frac_part
        .map(|f| !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or(false);
    match frac_part {
        Some(f) => {
            (int_part.is_empty() || int_part.bytes().all(|b| b.is_ascii_digit()))
                && (f.is_empty() || f.bytes().all(|b| b.is_ascii_digit()))
                && (has_int || has_frac)
        }
        None => has_int,
    }
}

pub(crate) fn format_sql_text_literal(val: &str, dialect: &str) -> String {
    let d = SqlLiteralDialect::from_dialect(dialect);
    let mut buf = String::with_capacity(val.len() + 4);
    let _ = crate::services::sql_dialect::append_sql_text_literal(&mut buf, val, d, false);
    buf
}

pub fn format_sql_literal_with_options(
    val: &str,
    target_type: Option<&str>,
    empty_as_null: bool,
    dialect: &str,
) -> Result<String, ValueError> {
    let trimmed = val.trim();
    let dialect_lower = dialect.to_lowercase();
    let is_mssql = dialect_lower.contains("mssql");
    let use_numeric_bool = dialect_lower.contains("sqlite") || is_mssql;

    if let Some(data_type) = target_type {
        let dt = data_type.to_lowercase();
        if dt.contains("char")
            || dt.contains("text")
            || dt.contains("clob")
            || dt.contains("string")
        {
            if val.is_empty() {
                return Ok(if empty_as_null {
                    "NULL".to_string()
                } else {
                    "''".to_string()
                });
            }
            return Ok(format_sql_text_literal(val, dialect));
        }
        if is_integer_type_name(data_type) {
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
                return Ok("NULL".to_string());
            }
            if let Ok(i) = trimmed.parse::<i64>() {
                return Ok(i.to_string());
            }
            return Err(ValueError {
                column: None,
                value: val.to_string(),
                expected_type: data_type.to_string(),
                reason: "invalid integer value".to_string(),
            });
        }
        if dt.contains("numeric") || dt.contains("decimal") {
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
                return Ok("NULL".to_string());
            }
            if is_valid_decimal_literal(trimmed) {
                return Ok(trimmed.to_string());
            }
            return Err(ValueError {
                column: None,
                value: val.to_string(),
                expected_type: data_type.to_string(),
                reason: "invalid decimal/numeric value".to_string(),
            });
        }
        if dt.contains("float") || dt.contains("double") || dt.contains("real") {
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
                return Ok("NULL".to_string());
            }
            if let Ok(f) = trimmed.parse::<f64>() {
                if f.is_finite() {
                    return Ok(f.to_string());
                }
            }
            return Err(ValueError {
                column: None,
                value: val.to_string(),
                expected_type: data_type.to_string(),
                reason: "invalid floating-point/numeric value".to_string(),
            });
        }
        if dt.contains("bool") || (is_mssql && dt.split('(').next().unwrap_or(&dt).trim() == "bit")
        {
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
                return Ok("NULL".to_string());
            }
            if trimmed.eq_ignore_ascii_case("true") || trimmed == "1" {
                return Ok(if use_numeric_bool {
                    "1".to_string()
                } else {
                    "TRUE".to_string()
                });
            }
            if trimmed.eq_ignore_ascii_case("false") || trimmed == "0" {
                return Ok(if use_numeric_bool {
                    "0".to_string()
                } else {
                    "FALSE".to_string()
                });
            }
            return Err(ValueError {
                column: None,
                value: val.to_string(),
                expected_type: data_type.to_string(),
                reason: "invalid boolean value".to_string(),
            });
        }
    }

    if val.is_empty() {
        return Ok(if empty_as_null {
            "NULL".to_string()
        } else {
            "''".to_string()
        });
    }
    if trimmed.eq_ignore_ascii_case("null") || trimmed == "\\N" {
        return Ok("NULL".to_string());
    }

    if trimmed.eq_ignore_ascii_case("true") {
        return Ok(if use_numeric_bool {
            "1".to_string()
        } else {
            "TRUE".to_string()
        });
    }
    if trimmed.eq_ignore_ascii_case("false") {
        return Ok(if use_numeric_bool {
            "0".to_string()
        } else {
            "FALSE".to_string()
        });
    }

    // Do NOT coerce numbers with leading zeroes (e.g. "0123", "007") or leading "-0" into integers!
    let has_leading_zero =
        (trimmed.starts_with('0') && trimmed.len() > 1 && !trimmed.starts_with("0."))
            || (trimmed.starts_with("-0") && trimmed.len() > 2 && !trimmed.starts_with("-0."));

    if !has_leading_zero {
        // Try parsing as integer
        if let Ok(i) = trimmed.parse::<i64>() {
            return Ok(i.to_string());
        }

        // Try parsing as float if it contains decimal point or exponent
        if trimmed.contains('.') || trimmed.contains('e') || trimmed.contains('E') {
            if let Ok(f) = trimmed.parse::<f64>() {
                if f.is_finite() {
                    return Ok(f.to_string());
                }
            }
        }
    }

    // Escape single quotes (and backslashes for MySQL, N'...' prefix for MSSQL)
    Ok(format_sql_text_literal(val, dialect))
}

/// Generates one or more multi-row `INSERT INTO` SQL statements from `rows` using a pre-built
/// `insert_prefix` (e.g. `"INSERT INTO \"tbl\" (\"a\", \"b\") VALUES\n"`), bounded by both
/// `max_rows` and `max_sql_bytes` to prevent `max_allowed_packet` errors and OOM on wide rows.
/// Shared internal builder for batch INSERT statements from `CellValue` rows.
fn generate_batch_insert_cells_sql_batches_inner(
    insert_prefix: &str,
    rows: &[Vec<CellValue>],
    d: SqlLiteralDialect,
    max_rows: usize,
    max_sql_bytes: usize,
    strict_errors: bool,
    col_types: Option<&[&str]>,
) -> Result<Vec<String>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let max_rows = max_rows.max(1);
    let max_sql_bytes = max_sql_bytes.max(insert_prefix.len() + 64);

    let mut statements = Vec::new();
    let initial_cap = (insert_prefix.len() + rows.len().min(max_rows) * 64).min(max_sql_bytes);
    let mut buf = String::with_capacity(initial_cap);
    buf.push_str(insert_prefix);
    let mut rows_in_buf: usize = 0;

    for row in rows {
        let checkpoint_len = buf.len();
        if rows_in_buf > 0 {
            buf.push_str(",\n");
        }
        buf.push('(');
        for (i, val) in row.iter().enumerate() {
            if i > 0 {
                buf.push_str(", ");
            }
            let col_type = col_types.and_then(|ts| ts.get(i).copied());
            if strict_errors {
                crate::services::sql_dialect::append_cell_value_sql_literal_typed(
                    &mut buf, val, d, true, col_type,
                )?;
            } else {
                let _ = crate::services::sql_dialect::append_cell_value_sql_literal_typed(
                    &mut buf, val, d, false, col_type,
                );
            }
        }
        buf.push(')');
        rows_in_buf += 1;

        if rows_in_buf > 1 && buf.len() + 1 > max_sql_bytes {
            let row_start = checkpoint_len + 2; // skip ",\n"
            let overflow_tuple = buf[row_start..].to_string();
            buf.truncate(checkpoint_len);
            buf.push(';');
            statements.push(std::mem::replace(
                &mut buf,
                String::with_capacity(
                    (insert_prefix.len() + overflow_tuple.len() + 64).min(max_sql_bytes),
                ),
            ));
            buf.push_str(insert_prefix);
            buf.push_str(&overflow_tuple);
            rows_in_buf = 1;
        }

        if rows_in_buf >= max_rows {
            buf.push(';');
            statements.push(std::mem::replace(
                &mut buf,
                String::with_capacity(initial_cap),
            ));
            buf.push_str(insert_prefix);
            rows_in_buf = 0;
        }
    }

    if rows_in_buf > 0 {
        buf.push(';');
        statements.push(buf);
    }

    Ok(statements)
}

pub fn generate_batch_insert_cells_sql_batches(
    insert_prefix: &str,
    rows: &[Vec<CellValue>],
    d: SqlLiteralDialect,
    max_rows: usize,
    max_sql_bytes: usize,
) -> Result<Vec<String>, AppError> {
    generate_batch_insert_cells_sql_batches_inner(
        insert_prefix,
        rows,
        d,
        max_rows,
        max_sql_bytes,
        true,
        None,
    )
}

pub fn generate_batch_insert_cells_sql_batches_typed(
    insert_prefix: &str,
    rows: &[Vec<CellValue>],
    d: SqlLiteralDialect,
    max_rows: usize,
    max_sql_bytes: usize,
    col_types: &[&str],
) -> Result<Vec<String>, AppError> {
    generate_batch_insert_cells_sql_batches_inner(
        insert_prefix,
        rows,
        d,
        max_rows,
        max_sql_bytes,
        true,
        Some(col_types),
    )
}

/// Generates a batch INSERT SQL statement for given CellValue rows.
#[cfg(test)]
pub fn generate_batch_insert_cells_sql(
    table: &str,
    target_columns: &[String],
    rows: &[Vec<CellValue>],
    dialect: &str,
) -> String {
    generate_batch_insert_cells_sql_typed(table, target_columns, rows, dialect, None)
}

#[cfg(test)]
pub fn generate_batch_insert_cells_sql_typed(
    table: &str,
    target_columns: &[String],
    rows: &[Vec<CellValue>],
    dialect: &str,
    col_types: Option<&[&str]>,
) -> String {
    let quoted_table = quote_table_name(table, dialect);
    let quoted_cols: Vec<String> = target_columns
        .iter()
        .map(|c| quote_identifier(c, dialect))
        .collect();
    let d = SqlLiteralDialect::from_dialect(dialect);

    let prefix = format!(
        "INSERT INTO {} ({}) VALUES\n",
        quoted_table,
        quoted_cols.join(", ")
    );
    generate_batch_insert_cells_sql_batches_inner(
        &prefix,
        rows,
        d,
        usize::MAX,
        usize::MAX,
        false,
        col_types,
    )
    .ok()
    .and_then(|mut stmts| stmts.pop())
    .unwrap_or_else(|| format!("{prefix};"))
}

/// Generates a batch INSERT SQL statement for given rows with column types and empty-string policy.
pub fn generate_batch_insert_sql_with_options(
    table: &str,
    target_columns: &[String],
    target_types: &[Option<String>],
    rows: &[Vec<String>],
    treat_empty_as_null: bool,
    dialect: &str,
) -> Result<String, ValueError> {
    let quoted_table = quote_table_name(table, dialect);
    let quoted_cols: Vec<String> = target_columns
        .iter()
        .map(|c| quote_identifier(c, dialect))
        .collect();

    let mut value_tuples = Vec::with_capacity(rows.len());

    for row in rows {
        let mut formatted_vals = Vec::with_capacity(row.len());
        for (i, val) in row.iter().enumerate() {
            let target_type = target_types.get(i).and_then(|opt| opt.as_deref());
            match format_sql_literal_with_options(val, target_type, treat_empty_as_null, dialect) {
                Ok(lit) => formatted_vals.push(lit),
                Err(mut err) => {
                    err.column = target_columns.get(i).cloned();
                    return Err(err);
                }
            }
        }
        value_tuples.push(format!("({})", formatted_vals.join(", ")));
    }

    Ok(format!(
        "INSERT INTO {} ({}) VALUES\n{};",
        quoted_table,
        quoted_cols.join(", "),
        value_tuples.join(",\n")
    ))
}

/// Generates a batch INSERT SQL statement for given rows.
#[cfg(test)]
pub fn generate_batch_insert_sql(
    table: &str,
    target_columns: &[String],
    rows: &[Vec<String>],
    dialect: &str,
) -> String {
    generate_batch_insert_sql_with_options(table, target_columns, &[], rows, true, dialect)
        .expect("untyped batch insert SQL generation is infallible")
}
