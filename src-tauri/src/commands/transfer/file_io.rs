use super::*;

pub(crate) const ALLOWED_TEXT_SAVE_EXTS: &[&str] = &[
    "svg", "xml", "txt", "sql", "json", "csv", "tsv", "md", "html",
];

pub(crate) const ALLOWED_TEXT_READ_EXTS: &[&str] = &[
    "svg", "xml", "txt", "sql", "json", "csv", "tsv", "md", "html",
];

pub(crate) const ALLOWED_BINARY_BLOB_EXTS: &[&str] = &[
    "bin", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "pdf", "zip", "gz", "txt",
    "json", "xml",
];

pub(crate) const DEFAULT_MAX_BLOB_READ_BYTES: usize = 10 * 1024 * 1024;
pub(crate) const HARD_MAX_BLOB_READ_BYTES: usize = 100 * 1024 * 1024;
pub(crate) const DEFAULT_MAX_TEXT_READ_BYTES: usize = 10 * 1024 * 1024;
pub(crate) const HARD_MAX_TEXT_READ_BYTES: usize = 25 * 1024 * 1024;

fn write_validated_file_bytes(safe_path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    if let Ok(lmeta) = std::fs::symlink_metadata(safe_path) {
        if lmeta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to write to symlink '{}'",
                safe_path.display()
            ));
        }
    }
    let parent = safe_path.parent().ok_or_else(|| {
        format!(
            "Target path '{}' has no parent directory",
            safe_path.display()
        )
    })?;
    let file_name = safe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output");
    let tmp_path = parent.join(format!(
        ".{}.datacore-tmp-{}",
        file_name,
        uuid::Uuid::new_v4()
    ));

    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = opts
        .open(&tmp_path)
        .map_err(|e| format!("Failed to create temp file '{}': {}", tmp_path.display(), e))?;
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to write file '{}': {}",
            safe_path.display(),
            e
        ));
    }
    drop(file);

    if let Err(e) = std::fs::rename(&tmp_path, safe_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to finalize file '{}': {}",
            safe_path.display(),
            e
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn save_text_file(file_path: String, content: String) -> Result<(), String> {
    if content.len() > HARD_MAX_TEXT_READ_BYTES {
        return Err(format!(
            "Text payload ({} bytes) exceeds maximum allowed size ({} bytes)",
            content.len(),
            HARD_MAX_TEXT_READ_BYTES
        ));
    }
    let safe_path = validate_safe_transfer_path(&file_path, ALLOWED_TEXT_SAVE_EXTS)?;
    tokio::task::spawn_blocking(move || write_validated_file_bytes(&safe_path, content.as_bytes()))
        .await
        .map_err(|e| format!("Save file task failed: {}", e))?
}

#[tauri::command]
pub async fn save_base64_binary_file(file_path: String, base64_data: String) -> Result<(), String> {
    use base64::Engine;
    let trimmed = base64_data.trim();
    let max_b64_bytes = (HARD_MAX_BLOB_READ_BYTES / 3 + 1) * 4 + 4;
    if trimmed.len() > max_b64_bytes {
        return Err(format!(
            "Base64 payload exceeds maximum allowed binary size ({} bytes)",
            HARD_MAX_BLOB_READ_BYTES
        ));
    }
    let safe_path = validate_safe_transfer_path(&file_path, ALLOWED_BINARY_BLOB_EXTS)?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Invalid Base64 binary payload: {}", e))?;
    if decoded.len() > HARD_MAX_BLOB_READ_BYTES {
        return Err(format!(
            "Decoded binary payload ({} bytes) exceeds maximum allowed size ({} bytes)",
            decoded.len(),
            HARD_MAX_BLOB_READ_BYTES
        ));
    }
    tokio::task::spawn_blocking(move || write_validated_file_bytes(&safe_path, &decoded))
        .await
        .map_err(|e| format!("Save binary file task failed: {}", e))?
}

async fn read_validated_file_bytes(
    file_path: String,
    max_bytes: Option<usize>,
    default_limit: usize,
    hard_limit: usize,
    allowed_exts: &[&str],
) -> Result<Vec<u8>, String> {
    let safe_path = validate_safe_transfer_path(&file_path, allowed_exts)?;
    let limit = max_bytes.unwrap_or(default_limit).clamp(1, hard_limit);
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let file = crate::services::transfer_compression::open_safe_read_path(&safe_path)
            .map_err(|e| e.to_string())?;
        let meta = file
            .metadata()
            .map_err(|e| format!("Failed to inspect file '{}': {}", safe_path.display(), e))?;
        if meta.len() > limit as u64 {
            return Err(format!(
                "File '{}' ({} bytes) exceeds maximum allowed size ({} bytes)",
                safe_path.display(),
                meta.len(),
                limit
            ));
        }
        let mut bytes = Vec::with_capacity((meta.len() as usize).min(limit));
        file.take((limit as u64).saturating_add(1))
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Failed to read file '{}': {}", safe_path.display(), e))?;
        if bytes.len() > limit {
            return Err(format!(
                "File '{}' ({} bytes) exceeds maximum allowed size ({} bytes)",
                safe_path.display(),
                bytes.len(),
                limit
            ));
        }
        Ok(bytes)
    })
    .await
    .map_err(|e| format!("Read file task failed: {}", e))?
}

#[tauri::command]
pub async fn read_file_as_base64(
    file_path: String,
    max_bytes: Option<usize>,
) -> Result<String, String> {
    use base64::Engine;
    let bytes = read_validated_file_bytes(
        file_path,
        max_bytes,
        DEFAULT_MAX_BLOB_READ_BYTES,
        HARD_MAX_BLOB_READ_BYTES,
        ALLOWED_BINARY_BLOB_EXTS,
    )
    .await?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

#[tauri::command]
pub async fn read_text_file(file_path: String, max_bytes: Option<usize>) -> Result<String, String> {
    let bytes = read_validated_file_bytes(
        file_path,
        max_bytes,
        DEFAULT_MAX_TEXT_READ_BYTES,
        HARD_MAX_TEXT_READ_BYTES,
        ALLOWED_TEXT_READ_EXTS,
    )
    .await?;
    String::from_utf8(bytes).map_err(|e| format!("File is not valid UTF-8 text: {}", e))
}
