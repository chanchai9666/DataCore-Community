pub mod connection_store;
pub mod data_transfer;
pub mod keychain;
pub mod path_guard;
pub mod preferences;
pub mod sql_dialect;
pub mod sql_redact;
pub mod sql_transfer;
pub mod table_list;
pub mod transfer_checkpoint;
pub mod transfer_compression;
pub mod transfer_registry;
pub mod workspace_store;

pub use connection_store::*;
pub use data_transfer::*;
pub use keychain::*;
pub use path_guard::*;
pub use preferences::*;
pub use sql_dialect::*;
pub use sql_redact::*;
pub use sql_transfer::*;
pub use table_list::*;
pub use transfer_checkpoint::*;
pub use transfer_compression::*;
pub use transfer_registry::*;
pub use workspace_store::*;

/// Atomically writes `data` to `path` via a unique sibling temp file with 0o600
/// permissions on Unix (and 0o700 on newly created/existing parent directory).
pub fn write_atomic_0600(
    path: &std::path::Path,
    data: &[u8],
) -> Result<(), crate::error::AppError> {
    use std::io::Write;

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    if !parent.exists() {
        std::fs::create_dir_all(parent)?;
        keychain::set_secure_dir_permissions(parent)?;
    }

    let file_name = path.file_name().and_then(|f| f.to_str()).unwrap_or("file");
    let tmp_path = parent.join(format!(
        "{}.{}.{}.tmp",
        file_name,
        std::process::id(),
        uuid::Uuid::new_v4()
    ));

    let write_res = (|| -> Result<(), crate::error::AppError> {
        let mut opts = std::fs::OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        file.write_all(data)?;
        file.flush()?;
        file.sync_data()?;
        keychain::set_secure_permissions(&tmp_path)?;
        std::fs::rename(&tmp_path, path)?;
        keychain::set_secure_permissions(path)?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    write_res
}

#[cfg(test)]
mod connection_store_test;
#[cfg(test)]
mod data_transfer_test;
#[cfg(test)]
mod keychain_test;
#[cfg(test)]
mod sql_transfer_test;
#[cfg(test)]
mod table_list_test;
