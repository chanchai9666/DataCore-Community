use std::collections::{BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use crate::error::AppError;
use crate::models::ImportPreview;
use crate::services::transfer_compression::{open_decompressed_reader, strip_compression_ext};

/// Detects the most likely CSV delimiter (',', ';', '\t') from a sample text.
pub fn detect_csv_delimiter(sample: &str) -> char {
    let delimiters = [',', ';', '\t'];
    let mut scores: HashMap<char, usize> = HashMap::new();

    for delim in &delimiters {
        scores.insert(*delim, 0);
    }

    for line in sample.lines().take(10) {
        if line.trim().is_empty() {
            continue;
        }
        for delim in &delimiters {
            let count = line.chars().filter(|c| c == delim).count();
            if count > 0 {
                *scores.entry(*delim).or_insert(0) += count;
            }
        }
    }

    let mut best_delim = ',';
    let mut max_count = 0;

    for delim in &delimiters {
        let count = scores.get(delim).copied().unwrap_or(0);
        if count > max_count {
            max_count = count;
            best_delim = *delim;
        }
    }

    best_delim
}

const MAX_CSV_PREVIEW_BYTES: u64 = 16 * 1024 * 1024;

/// Parses preview rows and headers from a CSV reader.
pub fn parse_csv_preview<R: Read>(
    reader: R,
    delimiter: Option<char>,
) -> Result<ImportPreview, AppError> {
    let mut bounded = reader.take(MAX_CSV_PREVIEW_BYTES);
    let mut initial_buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let n = bounded
        .read(&mut chunk)
        .map_err(|e| AppError::Other(e.to_string()))?;
    initial_buf.extend_from_slice(&chunk[..n]);

    let detected_delim = match delimiter {
        Some(d) => d,
        None => {
            let sample = String::from_utf8_lossy(&initial_buf);
            detect_csv_delimiter(&sample)
        }
    };

    let full_reader = std::io::Cursor::new(initial_buf).chain(bounded);
    let mut csv_reader = csv::ReaderBuilder::new()
        .delimiter(detected_delim as u8)
        .has_headers(false)
        .flexible(true)
        .from_reader(full_reader);

    let mut records = Vec::new();
    for result in csv_reader.records() {
        match result {
            Ok(record) => {
                let row: Vec<String> = record.iter().map(|s| s.to_string()).collect();
                records.push(row);
                if records.len() >= 6 {
                    break;
                }
            }
            Err(e) => return Err(AppError::Other(format!("Failed to parse CSV: {}", e))),
        }
    }

    if records.is_empty() {
        return Ok(ImportPreview {
            detected_delimiter: detected_delim,
            headers: Vec::new(),
            preview_rows: Vec::new(),
            total_preview_rows: 0,
        });
    }

    let headers = records[0].clone();
    let preview_rows: Vec<Vec<String>> = records.into_iter().skip(1).take(5).collect();
    let total_preview = preview_rows.len();

    Ok(ImportPreview {
        detected_delimiter: detected_delim,
        headers,
        preview_rows,
        total_preview_rows: total_preview,
    })
}

/// Maximum bytes read when previewing a JSON/NDJSON file so preview never exhausts memory.
const MAX_JSON_PREVIEW_BYTES: u64 = 16 * 1024 * 1024;

/// Parses preview rows and headers from a JSON or NDJSON reader.
/// Stream-parses at most 5 objects with a bounded byte budget so large JSON files
/// are never loaded completely into memory.
pub fn parse_json_preview<R: Read>(reader: R) -> Result<ImportPreview, AppError> {
    let bounded = reader.take(MAX_JSON_PREVIEW_BYTES);
    let mut buf_reader = BufReader::new(bounded);
    let mut prefix_bytes = Vec::new();
    let mut first_non_ws = None;
    let mut byte_buf = [0u8; 1];

    loop {
        match buf_reader.read(&mut byte_buf) {
            Ok(0) => break,
            Ok(_) => {
                prefix_bytes.push(byte_buf[0]);
                if !byte_buf[0].is_ascii_whitespace() {
                    first_non_ws = Some(byte_buf[0]);
                    break;
                }
            }
            Err(e) => return Err(AppError::Other(e.to_string())),
        }
    }

    let Some(first_byte) = first_non_ws else {
        return Ok(ImportPreview {
            detected_delimiter: ',',
            headers: Vec::new(),
            preview_rows: Vec::new(),
            total_preview_rows: 0,
        });
    };

    let is_array = first_byte == b'[';
    let full_reader = std::io::Cursor::new(prefix_bytes).chain(buf_reader);

    let mut parsed_objects: Vec<serde_json::Map<String, serde_json::Value>> = Vec::new();

    if is_array {
        let mut stream_bytes = full_reader.bytes();

        fn next_non_ws<I: Iterator<Item = std::io::Result<u8>>>(
            iter: &mut I,
        ) -> Result<Option<u8>, AppError> {
            for b_res in iter {
                let b = b_res.map_err(|e| AppError::Other(format!("Read error: {}", e)))?;
                if !b.is_ascii_whitespace() {
                    return Ok(Some(b));
                }
            }
            Ok(None)
        }

        let mut next_char = next_non_ws(&mut stream_bytes)?;
        if next_char == Some(b'[') {
            next_char = next_non_ws(&mut stream_bytes)?;
        }

        while let Some(ch) = next_char {
            if ch == b']' || parsed_objects.len() >= 5 {
                break;
            }
            if ch == b',' {
                next_char = next_non_ws(&mut stream_bytes)?;
                continue;
            }
            if ch == b'{' {
                let mut obj_bytes = vec![b'{'];
                let mut brace_depth = 1usize;
                let mut in_string = false;
                let mut escape_next = false;

                for byte_res in &mut stream_bytes {
                    let b = byte_res.map_err(|e| AppError::Other(format!("Read error: {}", e)))?;
                    obj_bytes.push(b);

                    if escape_next {
                        escape_next = false;
                        continue;
                    }
                    if b == b'\\' && in_string {
                        escape_next = true;
                        continue;
                    }
                    if b == b'"' {
                        in_string = !in_string;
                        continue;
                    }
                    if !in_string {
                        if b == b'{' {
                            brace_depth += 1;
                        } else if b == b'}' {
                            brace_depth -= 1;
                            if brace_depth == 0 {
                                break;
                            }
                        }
                    }
                }

                if brace_depth != 0 {
                    return Err(AppError::Other(
                        "Invalid JSON array: unexpected end of object".to_string(),
                    ));
                }
                let val: serde_json::Value = serde_json::from_slice(&obj_bytes)
                    .map_err(|e| AppError::Other(format!("Invalid JSON array: {}", e)))?;
                if let serde_json::Value::Object(map) = val {
                    parsed_objects.push(map);
                }
                if parsed_objects.len() >= 5 {
                    break;
                }
                next_char = next_non_ws(&mut stream_bytes)?;
            } else {
                return Err(AppError::Other(format!(
                    "Invalid JSON array: unexpected character '{}'",
                    ch as char
                )));
            }
        }
    } else {
        // Assume NDJSON (line by line)
        let reader = BufReader::new(full_reader);
        for line in reader.lines() {
            let l = line.map_err(|e| AppError::Other(e.to_string()))?;
            let trimmed = l.trim();
            if trimmed.is_empty() {
                continue;
            }
            match serde_json::from_str::<serde_json::Value>(trimmed) {
                Ok(serde_json::Value::Object(map)) => {
                    parsed_objects.push(map);
                    if parsed_objects.len() >= 5 {
                        break;
                    }
                }
                Ok(_) => {
                    return Err(AppError::InvalidInput(
                        "Malformed NDJSON: expected JSON object".to_string(),
                    ));
                }
                Err(e) => {
                    return Err(AppError::InvalidInput(format!("Malformed NDJSON: {}", e)));
                }
            }
        }
    }

    if parsed_objects.is_empty() {
        return Ok(ImportPreview {
            detected_delimiter: ',',
            headers: Vec::new(),
            preview_rows: Vec::new(),
            total_preview_rows: 0,
        });
    }

    // Collect all unique keys for headers in deterministic order
    let mut header_set = BTreeSet::new();
    for obj in &parsed_objects {
        for k in obj.keys() {
            header_set.insert(k.clone());
        }
    }
    let headers: Vec<String> = header_set.into_iter().collect();

    let mut preview_rows = Vec::new();
    for obj in &parsed_objects {
        let mut row = Vec::new();
        for h in &headers {
            let val_str = match obj.get(h) {
                Some(serde_json::Value::Null) | None => String::new(),
                Some(serde_json::Value::String(s)) => s.clone(),
                Some(v) => v.to_string(),
            };
            row.push(val_str);
        }
        preview_rows.push(row);
    }

    let total_preview = preview_rows.len();

    Ok(ImportPreview {
        detected_delimiter: ',',
        headers,
        preview_rows,
        total_preview_rows: total_preview,
    })
}

/// Previews an import file (CSV or JSON, optionally gzip/zstd compressed) from disk.
pub fn preview_import_file_impl(
    file_path: &str,
    delimiter: Option<char>,
) -> Result<ImportPreview, AppError> {
    let path = Path::new(file_path);
    if !path.exists() {
        return Err(AppError::NotFound(format!(
            "File '{}' not found",
            file_path
        )));
    }

    let reader = open_decompressed_reader(file_path)?;
    let inner_path = Path::new(strip_compression_ext(file_path));
    let ext = inner_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    if ext == "json" || ext == "ndjson" || ext == "jsonl" {
        parse_json_preview(reader)
    } else {
        parse_csv_preview(reader, delimiter)
    }
}
