use std::fmt;
use std::time::{Duration, Instant};

use crate::error::AppError;

pub use crate::services::sql_dialect::{
    append_cell_value_sql_literal, append_hex_upper, append_sql_text_literal,
    cell_value_to_sql_literal, escape_sql_string, quote_identifier, quote_qualified_table,
    quote_table_name, SqlLiteralDialect,
};
pub use crate::services::transfer_registry::{
    add_transfer_job_connection, cancel_transfer_job, has_transfer_job, is_transfer_cancelled,
    register_cancellation_token, register_transfer_job, register_transfer_job_multi,
    remove_cancellation_token, trigger_cancellation, TransferJob, TransferJobGuard,
};

mod export;
mod import;
mod preview;
mod sql_format;

pub use export::{export_data_impl, export_data_with_progress_impl};
pub use import::{clamp_import_batch_size, import_data_impl};
pub use preview::{
    detect_csv_delimiter, parse_csv_preview, parse_json_preview, preview_import_file_impl,
};

/// Returns true when the file begins with the PostgreSQL custom binary dump magic header (`PGDMP`).
pub fn is_pg_custom_binary_dump(path: &std::path::Path) -> bool {
    use std::io::Read;
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 5];
    f.read_exact(&mut magic).is_ok() && &magic == b"PGDMP"
}
pub(crate) use sql_format::is_integer_type_name;
pub use sql_format::{
    format_sql_literal_with_options, generate_batch_insert_cells_sql_batches,
    generate_batch_insert_cells_sql_batches_typed, generate_batch_insert_sql_with_options,
    neutralize_csv_formula,
};
#[cfg(test)]
pub use sql_format::{
    generate_batch_insert_cells_sql, generate_batch_insert_cells_sql_typed,
    generate_batch_insert_sql,
};
#[cfg(test)]
pub(crate) use sql_format::{
    is_pii_sensitive_column, mask_pii_cell_value, mask_pii_cell_value_with_mode,
    mask_pii_chunk_rows,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValueError {
    pub column: Option<String>,
    pub value: String,
    pub expected_type: String,
    pub reason: String,
}

impl fmt::Display for ValueError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(ref col) = self.column {
            write!(
                f,
                "Column '{}' expected {}: {} (value: '{}')",
                col, self.expected_type, self.reason, self.value
            )
        } else {
            write!(
                f,
                "Expected {}: {} (value: '{}')",
                self.expected_type, self.reason, self.value
            )
        }
    }
}

impl std::error::Error for ValueError {}

impl From<ValueError> for AppError {
    fn from(err: ValueError) -> Self {
        AppError::InvalidInput(err.to_string())
    }
}

/// Time-based progress throttler preventing IPC event flooding during high-throughput streaming.
pub struct ProgressThrottler {
    min_interval: Duration,
    last_emitted: Option<Instant>,
}

impl ProgressThrottler {
    pub fn new(min_interval: Duration) -> Self {
        Self {
            min_interval,
            last_emitted: None,
        }
    }

    pub fn default_interval() -> Self {
        Self::new(Duration::from_millis(100))
    }

    pub fn should_emit(&mut self) -> bool {
        let now = Instant::now();
        match self.last_emitted {
            None => {
                self.last_emitted = Some(now);
                true
            }
            Some(prev) if now.duration_since(prev) >= self.min_interval => {
                self.last_emitted = Some(now);
                true
            }
            _ => false,
        }
    }

    pub fn force_emit(&mut self) {
        self.last_emitted = Some(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_progress_throttler_emits_first_then_throttles_until_interval() {
        let mut t = ProgressThrottler::new(Duration::from_millis(50));
        assert!(t.should_emit());
        assert!(!t.should_emit());
        std::thread::sleep(Duration::from_millis(60));
        assert!(t.should_emit());
    }
}
