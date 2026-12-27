use std::fs::{File, OpenOptions};
use std::io::BufWriter;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::AppError;
use crate::services::data_transfer::neutralize_csv_formula;
use crate::services::keychain::set_secure_permissions;
use crate::services::path_guard::validate_safe_transfer_path;

fn create_secure_file(path: &Path) -> Result<File, AppError> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(path).map_err(|e| {
        AppError::Other(format!(
            "Failed to create secure file '{}': {}",
            path.display(),
            e
        ))
    })?;
    set_secure_permissions(path)?;
    Ok(file)
}

/// Computes the `.rejects.csv` path alongside the import file.
/// For `/path/to/data.csv` -> `/path/to/data.rejects.csv`.
/// For `/path/to/data.csv.gz` -> `/path/to/data.csv.rejects.csv`.
pub fn rejects_file_path_for(import_file_path: &str) -> PathBuf {
    let p = Path::new(import_file_path);
    let lower = import_file_path.to_lowercase();
    if lower.ends_with(".gz")
        || lower.ends_with(".gzip")
        || lower.ends_with(".zst")
        || lower.ends_with(".zstd")
    {
        PathBuf::from(format!("{}.rejects.csv", import_file_path))
    } else {
        p.with_extension("rejects.csv")
    }
}

/// Lazily writes rejected rows (with row number and reason) to a `*.rejects.csv` file.
pub struct RejectsWriter {
    path: PathBuf,
    headers: Vec<String>,
    writer: Option<csv::Writer<BufWriter<File>>>,
    count: usize,
}

impl RejectsWriter {
    pub fn new(import_file_path: &str, headers: Vec<String>) -> Self {
        Self {
            path: rejects_file_path_for(import_file_path),
            headers,
            writer: None,
            count: 0,
        }
    }

    pub fn write_reject(
        &mut self,
        row_number: usize,
        reason: &str,
        row: &[String],
    ) -> Result<(), AppError> {
        if self.writer.is_none() {
            let safe_path = validate_safe_transfer_path(&self.path.to_string_lossy(), &["csv"])
                .map_err(AppError::InvalidInput)?;
            let file = create_secure_file(&safe_path)?;
            self.path = safe_path;
            let mut csv_w = csv::WriterBuilder::new().from_writer(BufWriter::new(file));
            let mut header_row = Vec::with_capacity(2 + self.headers.len());
            header_row.push("row_number".to_string());
            header_row.push("reject_reason".to_string());
            header_row.extend(self.headers.iter().map(|h| neutralize_csv_formula(h)));
            csv_w
                .write_record(&header_row)
                .map_err(|e| AppError::Other(format!("Failed to write rejects header: {}", e)))?;
            self.writer = Some(csv_w);
        }

        if let Some(ref mut w) = self.writer {
            let mut record = Vec::with_capacity(2 + row.len());
            record.push(row_number.to_string());
            record.push(neutralize_csv_formula(reason));
            record.extend(row.iter().map(|cell| neutralize_csv_formula(cell)));
            w.write_record(&record)
                .map_err(|e| AppError::Other(format!("Failed to write reject row: {}", e)))?;
            self.count += 1;
        }
        Ok(())
    }

    pub fn finish(&mut self) -> Result<Option<String>, AppError> {
        if let Some(ref mut w) = self.writer {
            w.flush()
                .map_err(|e| AppError::Other(format!("Failed to flush rejects file: {}", e)))?;
            Ok(Some(self.path.to_string_lossy().to_string()))
        } else {
            Ok(None)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportCheckpoint {
    pub file_path: String,
    pub table: String,
    pub committed_rows: usize,
    pub imported_rows: usize,
    pub skipped_rows: usize,
    #[serde(default)]
    pub file_size: u64,
    #[serde(default)]
    pub mtime_epoch: u64,
}

pub fn file_size_and_mtime_epoch(path: &Path) -> (u64, u64) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (0, 0);
    };
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    (meta.len(), mtime)
}

pub fn checkpoint_file_path(import_file_path: &str) -> PathBuf {
    PathBuf::from(format!("{}.checkpoint.json", import_file_path))
}

pub fn load_checkpoint(import_file_path: &str, table: &str) -> Option<ImportCheckpoint> {
    let cp_path = checkpoint_file_path(import_file_path);
    let safe_path = validate_safe_transfer_path(&cp_path.to_string_lossy(), &["json"]).ok()?;
    let data = std::fs::read_to_string(safe_path).ok()?;
    let cp: ImportCheckpoint = serde_json::from_str(&data).ok()?;
    if cp.table != table {
        return None;
    }
    if cp.file_size > 0 || cp.mtime_epoch > 0 {
        let (cur_size, cur_mtime) = file_size_and_mtime_epoch(Path::new(import_file_path));
        if cur_size != cp.file_size || cur_mtime != cp.mtime_epoch {
            return None;
        }
    }
    Some(cp)
}

pub fn save_checkpoint(import_file_path: &str, cp: &ImportCheckpoint) -> Result<(), AppError> {
    let cp_path = checkpoint_file_path(import_file_path);
    let safe_path = validate_safe_transfer_path(&cp_path.to_string_lossy(), &["json"])
        .map_err(AppError::InvalidInput)?;
    let json = serde_json::to_string_pretty(cp)
        .map_err(|e| AppError::Other(format!("Failed to serialize checkpoint: {}", e)))?;

    let parent = safe_path.parent().unwrap_or_else(|| Path::new("."));
    let tmp_path = parent.join(format!(
        ".checkpoint.{}.{}.tmp",
        std::process::id(),
        Uuid::new_v4()
    ));

    {
        use std::io::Write;
        let mut f = create_secure_file(&tmp_path)?;
        if let Err(e) = f.write_all(json.as_bytes()).and_then(|_| f.flush()) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(AppError::Other(format!(
                "Failed to write checkpoint '{}': {}",
                safe_path.display(),
                e
            )));
        }
    }

    if let Err(e) = std::fs::rename(&tmp_path, &safe_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(AppError::Other(format!(
            "Failed to finalize checkpoint '{}': {}",
            safe_path.display(),
            e
        )));
    }
    set_secure_permissions(&safe_path)?;
    Ok(())
}

pub fn remove_checkpoint(import_file_path: &str) {
    let cp_path = checkpoint_file_path(import_file_path);
    if let Ok(safe_path) = validate_safe_transfer_path(&cp_path.to_string_lossy(), &["json"]) {
        let _ = std::fs::remove_file(safe_path);
    }
}
