use super::SqlScriptSplitterState;
use crate::drivers::SqlDialect;
use crate::error::AppError;
use crate::services::data_transfer::{is_transfer_cancelled, quote_identifier};
use crate::services::transfer_compression::open_decompressed_reader_with_counter;
use std::collections::HashSet;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

pub(super) const MAX_SOURCE_DEPTH: usize = 8;
const MAX_SQL_STMT_BYTES: usize = 64 * 1024 * 1024;
const SOURCE_ALLOWED_EXTS: &[&str] = &["sql", "dump", "txt", "gz", "gzip", "zst", "zstd"];

/// Canonicalizes the root SQL script and returns its parent directory used as the `source` jail.
pub(super) fn canonical_root_parent(root_path: &Path) -> Result<PathBuf, String> {
    let canon_root = std::fs::canonicalize(root_path).map_err(|e| {
        format!(
            "Failed to canonicalize root SQL import file '{}': {}",
            root_path.display(),
            e
        )
    })?;
    canon_root.parent().map(Path::to_path_buf).ok_or_else(|| {
        format!(
            "Root SQL import file '{}' has no parent directory",
            root_path.display()
        )
    })
}

/// Resolves a `source` / `\.` directive target, enforcing `path_guard` checks and jailing the
/// canonical target within `root_canonical_parent`.
pub(super) fn resolve_jailed_source_path(
    current_file: &Path,
    target_rel: &str,
    root_canonical_parent: &Path,
) -> Result<PathBuf, String> {
    let candidate = if Path::new(target_rel).is_absolute() {
        PathBuf::from(target_rel)
    } else {
        current_file
            .parent()
            .unwrap_or(root_canonical_parent)
            .join(target_rel)
    };
    let safe_target = crate::services::path_guard::validate_safe_transfer_path(
        &candidate.to_string_lossy(),
        SOURCE_ALLOWED_EXTS,
    )?;
    let canonical_target = std::fs::canonicalize(&safe_target)
        .map_err(|e| format!("Failed to resolve source target '{}': {}", target_rel, e))?;
    if !canonical_target.starts_with(root_canonical_parent) {
        return Err(format!(
            "Source target '{}' escapes the root SQL import directory",
            target_rel
        ));
    }
    if !canonical_target.is_file() {
        return Err(format!("Source target '{}' is not a file", target_rel));
    }
    Ok(canonical_target)
}

/// Builds a dialect-specific statement to select the target database or schema before SQL import.
pub fn build_use_schema_sql(schema: &str, dialect: Option<SqlDialect>) -> Option<String> {
    let trimmed = schema.trim();
    if trimmed.is_empty() {
        return None;
    }
    match dialect {
        Some(SqlDialect::Mysql) => Some(format!("USE {}", quote_identifier(trimmed, "mysql"))),
        Some(SqlDialect::Mssql) => Some(format!("USE {}", quote_identifier(trimmed, "mssql"))),
        Some(SqlDialect::Postgres) => Some(format!(
            "SET search_path TO {}",
            quote_identifier(trimmed, "postgres")
        )),
        _ => None,
    }
}

/// Parses a MySQL/MariaDB client `source <file>` or `\. <file>` directive.
pub fn parse_source_directive(stmt: &str) -> Option<String> {
    let trimmed = stmt.trim().trim_end_matches(';').trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = if lower.starts_with("source ") || lower.starts_with("source\t") {
        trimmed["source".len()..].trim()
    } else if trimmed.starts_with("\\. ") || trimmed.starts_with("\\.\t") {
        trimmed["\\.".len()..].trim()
    } else {
        return None;
    };

    if rest.is_empty() {
        return None;
    }
    let unquoted = if (rest.starts_with('\'') && rest.ends_with('\'') && rest.len() >= 2)
        || (rest.starts_with('"') && rest.ends_with('"') && rest.len() >= 2)
    {
        &rest[1..rest.len() - 1]
    } else {
        rest
    };
    let clean = unquoted.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

pub(super) struct SqlStreamItem {
    pub(super) stmt: String,
    pub(super) bytes_read: u64,
    pub(super) file_name: String,
    pub(super) file_index: usize,
}

fn pre_scan_sql_sources_inner(
    file_path: &Path,
    root_canonical_parent: &Path,
    depth: usize,
    active_stack: &mut HashSet<PathBuf>,
    total_bytes: &mut u64,
    total_files: &mut usize,
) -> Result<(), AppError> {
    if depth > MAX_SOURCE_DEPTH {
        return Ok(());
    }
    let canon = std::fs::canonicalize(file_path).unwrap_or_else(|_| file_path.to_path_buf());
    if !active_stack.insert(canon.clone()) {
        return Ok(());
    }

    let file_str = file_path.to_string_lossy();
    let stream_reader =
        open_decompressed_reader_with_counter(&file_str, Arc::new(AtomicU64::new(0))).inspect_err(
            |_| {
                active_stack.remove(&canon);
            },
        )?;
    *total_bytes =
        total_bytes.saturating_add(std::fs::metadata(file_path).map(|m| m.len()).unwrap_or(0));
    *total_files += 1;

    let reader = BufReader::with_capacity(256 * 1024, stream_reader);
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim_start();
        if trimmed.len() < 3 {
            continue;
        }
        let lower_prefix = trimmed.get(..7).map(|s| s.to_ascii_lowercase());
        let is_potential_source = matches!(lower_prefix.as_deref(), Some(p) if p.starts_with("source ") || p.starts_with("source\t"))
            || trimmed.starts_with("\\. ")
            || trimmed.starts_with("\\.\t");
        if !is_potential_source {
            continue;
        }
        if let Some(target_rel) = parse_source_directive(trimmed) {
            if let Ok(safe_target) =
                resolve_jailed_source_path(file_path, &target_rel, root_canonical_parent)
            {
                let _ = pre_scan_sql_sources_inner(
                    &safe_target,
                    root_canonical_parent,
                    depth + 1,
                    active_stack,
                    total_bytes,
                    total_files,
                );
            }
        }
    }

    active_stack.remove(&canon);
    Ok(())
}

/// Pre-scans the root SQL script and any `source` / `\.` directives to compute total bytes and file count.
pub fn pre_scan_sql_sources(root_path: &Path) -> Result<(u64, usize), AppError> {
    let root_canonical_parent = canonical_root_parent(root_path).map_err(AppError::Other)?;
    let mut active_stack = HashSet::new();
    let mut total_bytes = 0u64;
    let mut total_files = 0usize;
    pre_scan_sql_sources_inner(
        root_path,
        &root_canonical_parent,
        0,
        &mut active_stack,
        &mut total_bytes,
        &mut total_files,
    )?;
    Ok((total_bytes.max(1), total_files.max(1)))
}

pub(super) struct SqlStreamContext<'a> {
    pub(super) dialect: Option<SqlDialect>,
    pub(super) active_stack: &'a mut HashSet<PathBuf>,
    pub(super) bytes_read: &'a mut u64,
    pub(super) file_counter: &'a mut usize,
    pub(super) job_id: Option<&'a str>,
    pub(super) stmt_tx: &'a tokio::sync::mpsc::Sender<Result<SqlStreamItem, AppError>>,
}

pub(super) fn stream_sql_file_statements(
    file_path: &Path,
    depth: usize,
    ctx: &mut SqlStreamContext<'_>,
) -> bool {
    let root_canonical_parent = match canonical_root_parent(file_path) {
        Ok(p) => p,
        Err(e) => {
            let _ = ctx.stmt_tx.blocking_send(Err(AppError::Other(e)));
            return false;
        }
    };
    stream_sql_file_statements_inner(file_path, &root_canonical_parent, depth, ctx)
}

fn stream_sql_file_statements_inner(
    file_path: &Path,
    root_canonical_parent: &Path,
    depth: usize,
    ctx: &mut SqlStreamContext<'_>,
) -> bool {
    if depth > MAX_SOURCE_DEPTH {
        let _ = ctx.stmt_tx.blocking_send(Err(AppError::Other(format!(
            "Maximum SQL source include depth ({}) exceeded at '{}'",
            MAX_SOURCE_DEPTH,
            file_path.display()
        ))));
        return false;
    }

    let canon = std::fs::canonicalize(file_path).unwrap_or_else(|_| file_path.to_path_buf());
    if !ctx.active_stack.insert(canon.clone()) {
        let _ = ctx.stmt_tx.blocking_send(Err(AppError::Other(format!(
            "Cyclic SQL source directive detected for '{}'",
            file_path.display()
        ))));
        return false;
    }

    *ctx.file_counter += 1;
    let current_file_index = *ctx.file_counter;
    let current_file_name = file_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| file_path.display().to_string());

    let file_bytes_counter = Arc::new(AtomicU64::new(0));
    let file_str = file_path.to_string_lossy();
    let stream_reader =
        match open_decompressed_reader_with_counter(&file_str, Arc::clone(&file_bytes_counter)) {
            Ok(r) => r,
            Err(e) => {
                ctx.active_stack.remove(&canon);
                let _ = ctx.stmt_tx.blocking_send(Err(e));
                return false;
            }
        };

    let reader = BufReader::with_capacity(256 * 1024, stream_reader);
    let mut splitter = SqlScriptSplitterState::new(ctx.dialect);
    let base_bytes_read = *ctx.bytes_read;

    for line_res in reader.lines() {
        if let Some(jid) = ctx.job_id {
            if is_transfer_cancelled(jid) {
                ctx.active_stack.remove(&canon);
                let _ = ctx.stmt_tx.blocking_send(Err(AppError::Cancelled(
                    "SQL import cancelled by user".to_string(),
                )));
                return false;
            }
        }
        let line = match line_res {
            Ok(l) => l,
            Err(e) => {
                ctx.active_stack.remove(&canon);
                let _ = ctx.stmt_tx.blocking_send(Err(AppError::Other(format!(
                    "Failed to read SQL script line: {}",
                    e
                ))));
                return false;
            }
        };
        *ctx.bytes_read =
            base_bytes_read.saturating_add(file_bytes_counter.load(Ordering::Relaxed));
        for stmt in splitter.feed_line(&line) {
            if !dispatch_streamed_statement(
                file_path,
                root_canonical_parent,
                depth,
                stmt,
                &current_file_name,
                current_file_index,
                ctx,
            ) {
                ctx.active_stack.remove(&canon);
                return false;
            }
        }
    }

    if let Some(trailing) = splitter.finish() {
        if !dispatch_streamed_statement(
            file_path,
            root_canonical_parent,
            depth,
            trailing,
            &current_file_name,
            current_file_index,
            ctx,
        ) {
            ctx.active_stack.remove(&canon);
            return false;
        }
    }

    ctx.active_stack.remove(&canon);
    true
}

fn dispatch_streamed_statement(
    file_path: &Path,
    root_canonical_parent: &Path,
    depth: usize,
    stmt: String,
    current_file_name: &str,
    current_file_index: usize,
    ctx: &mut SqlStreamContext<'_>,
) -> bool {
    if stmt.len() > MAX_SQL_STMT_BYTES {
        let _ = ctx
            .stmt_tx
            .blocking_send(Err(AppError::InvalidInput(format!(
                "SQL statement in '{}' exceeds {} MiB limit",
                current_file_name,
                MAX_SQL_STMT_BYTES / (1024 * 1024)
            ))));
        return false;
    }
    if let Some(target_rel) = parse_source_directive(&stmt) {
        let safe_target =
            match resolve_jailed_source_path(file_path, &target_rel, root_canonical_parent) {
                Ok(p) => p,
                Err(e) => {
                    let _ = ctx.stmt_tx.blocking_send(Err(AppError::Other(format!(
                        "Invalid source directive '{}': {}",
                        target_rel, e
                    ))));
                    return false;
                }
            };
        return stream_sql_file_statements_inner(
            &safe_target,
            root_canonical_parent,
            depth + 1,
            ctx,
        );
    }
    ctx.stmt_tx
        .blocking_send(Ok(SqlStreamItem {
            stmt,
            bytes_read: *ctx.bytes_read,
            file_name: current_file_name.to_string(),
            file_index: current_file_index,
        }))
        .is_ok()
}

#[cfg(test)]
mod source_stream_tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_resolve_jailed_source_path_enforces_root_parent_jail() {
        let parent = tempdir().unwrap();
        let root_dir = parent.path().join("root");
        let sub_dir = root_dir.join("sub");
        let outside_dir = parent.path().join("outside");
        std::fs::create_dir_all(&sub_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let root_sql = root_dir.join("main.sql");
        let child_sql = sub_dir.join("child.sql");
        let outside_sql = outside_dir.join("outside.sql");
        std::fs::write(&root_sql, "SELECT 1;\n").unwrap();
        std::fs::write(&child_sql, "SELECT 2;\n").unwrap();
        std::fs::write(&outside_sql, "SELECT 3;\n").unwrap();

        let root_parent = canonical_root_parent(&root_sql).unwrap();

        let resolved = resolve_jailed_source_path(&root_sql, "sub/child.sql", &root_parent)
            .expect("in-jail relative include must succeed");
        assert_eq!(resolved, std::fs::canonicalize(&child_sql).unwrap());

        let err_trav =
            resolve_jailed_source_path(&root_sql, "../outside/outside.sql", &root_parent)
                .expect_err(".. traversal must be rejected");
        assert!(err_trav.contains("Directory traversal"));

        let err_abs =
            resolve_jailed_source_path(&root_sql, &outside_sql.to_string_lossy(), &root_parent)
                .expect_err("absolute path outside root must be rejected");
        assert!(err_abs.contains("escapes the root SQL import directory"));

        #[cfg(unix)]
        {
            let link = root_dir.join("escape.sql");
            std::os::unix::fs::symlink(&outside_sql, &link).unwrap();
            let err_sym = resolve_jailed_source_path(&root_sql, "escape.sql", &root_parent)
                .expect_err("symlink outside root must be rejected");
            assert!(err_sym.contains("escapes the root SQL import directory"));
        }
    }
}
