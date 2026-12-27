use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

/// Dangerous system directories that should never be read from or written to by transfers.
const DANGEROUS_SYSTEM_DIRS: &[&str] = &[
    "/etc",
    "/private/etc",
    "/System",
    "/usr",
    "/bin",
    "/private/bin",
    "/sbin",
    "/private/sbin",
    "/dev",
    "/proc",
    "/sys",
    "/var/root",
    "/private/var/root",
];

const CASE_INSENSITIVE_FS: bool = cfg!(any(target_os = "macos", target_os = "windows"));

fn os_str_eq(a: &OsStr, b: &OsStr) -> bool {
    if CASE_INSENSITIVE_FS {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

fn path_eq_or_starts_with(path: &Path, prefix: &Path) -> bool {
    let mut path_comps = path.components();
    for pref_comp in prefix.components() {
        match path_comps.next() {
            Some(p_comp) => {
                if !os_str_eq(p_comp.as_os_str(), pref_comp.as_os_str()) {
                    return false;
                }
            }
            None => return false,
        }
    }
    true
}

fn path_has_component(path: &Path, target: &str) -> bool {
    let target_os = OsStr::new(target);
    path.components()
        .any(|c| os_str_eq(c.as_os_str(), target_os))
}

/// Returns the user's home directory from HOME or USERPROFILE environment variables.
pub fn get_home_dir() -> Option<PathBuf> {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()
        .map(PathBuf::from)
}

/// On macOS, /System/Volumes/Data is the writable APFS data volume that holds /Users, /private, etc.
/// Stripping this prefix allows canonicalized paths under /Users or /tmp to be evaluated properly
/// without triggering a false positive against /System.
fn strip_macos_system_data_prefix(path: &Path) -> PathBuf {
    let macos_prefix = Path::new("/System/Volumes/Data");
    if path_eq_or_starts_with(path, macos_prefix) {
        let prefix_len = macos_prefix.components().count();
        let mut rebuilt = PathBuf::from("/");
        for comp in path.components().skip(prefix_len) {
            rebuilt.push(comp.as_os_str());
        }
        rebuilt
    } else {
        path.to_path_buf()
    }
}

/// Checks whether a normalized or canonicalized path points to a forbidden location.
fn check_blocked_locations(path: &Path, home: Option<&Path>) -> Result<(), String> {
    let normalized = strip_macos_system_data_prefix(path);

    // 1. Check dangerous system locations
    for &prefix in DANGEROUS_SYSTEM_DIRS {
        let prefix_path = Path::new(prefix);
        if path_eq_or_starts_with(&normalized, prefix_path) {
            return Err(format!(
                "Access to dangerous system location '{}' is denied",
                prefix
            ));
        }
    }

    // 2. Sensitive user directories: ~/.ssh, ~/.gnupg
    if path_has_component(&normalized, ".ssh") {
        return Err("Access to sensitive directory ~/.ssh is denied".to_string());
    }
    if path_has_component(&normalized, ".gnupg") {
        return Err("Access to sensitive directory ~/.gnupg is denied".to_string());
    }

    if let Some(home_path) = home {
        let home_norm = strip_macos_system_data_prefix(home_path);
        if path_eq_or_starts_with(&normalized, &home_norm.join(".ssh")) {
            return Err("Access to sensitive directory ~/.ssh is denied".to_string());
        }
        if path_eq_or_starts_with(&normalized, &home_norm.join(".gnupg")) {
            return Err("Access to sensitive directory ~/.gnupg is denied".to_string());
        }
        if let Ok(canon_home) = std::fs::canonicalize(home_path) {
            let canon_home_norm = strip_macos_system_data_prefix(&canon_home);
            if path_eq_or_starts_with(&normalized, &canon_home_norm.join(".ssh")) {
                return Err("Access to sensitive directory ~/.ssh is denied".to_string());
            }
            if path_eq_or_starts_with(&normalized, &canon_home_norm.join(".gnupg")) {
                return Err("Access to sensitive directory ~/.gnupg is denied".to_string());
            }
        }
    }

    // 3. Sensitive DataCore application data directory (~/.datacore, ~/.datacore-community, ~/.datacore_audit_keys, and DATACORE_* env paths)
    if path_has_component(&normalized, ".datacore")
        || path_has_component(&normalized, ".datacore-community")
        || path_has_component(&normalized, ".datacore_audit_keys")
    {
        return Err("Access to sensitive DataCore application directory is denied".to_string());
    }
    for env_key in [
        "DATACORE_VAULT_DIR",
        "DATACORE_LOG_DIR",
        "DATACORE_DIR",
        "DATACORE_AUDIT_KEY_PATH",
        "DATACORE_AUDIT_ANCHOR_PATH",
    ] {
        if let Ok(env_val) = std::env::var(env_key) {
            let trimmed = env_val.trim();
            if !trimmed.is_empty() {
                let raw_env = Path::new(trimmed);
                let env_path = strip_macos_system_data_prefix(raw_env);
                if path_eq_or_starts_with(&normalized, &env_path) {
                    return Err(
                        "Access to sensitive DataCore application directory is denied".to_string(),
                    );
                }
                if let Ok(canon_env) = std::fs::canonicalize(raw_env) {
                    let canon_env_norm = strip_macos_system_data_prefix(&canon_env);
                    if path_eq_or_starts_with(&normalized, &canon_env_norm) {
                        return Err(
                            "Access to sensitive DataCore application directory is denied"
                                .to_string(),
                        );
                    }
                }
            }
        }
    }

    Ok(())
}

fn validate_extension(path: &Path, allowed_exts: &[&str]) -> Result<(), String> {
    if allowed_exts.is_empty() {
        return Ok(());
    }
    let ext = path.extension().and_then(|e| e.to_str()).ok_or_else(|| {
        format!(
            "File path has no extension. Allowed extensions: {}",
            allowed_exts.join(", ")
        )
    })?;

    let ext_lower = ext.to_lowercase();
    let is_allowed = allowed_exts.iter().any(|allowed| {
        let clean = allowed.trim_start_matches('.').to_lowercase();
        clean == ext_lower
    });

    if !is_allowed {
        return Err(format!(
            "File extension '.{}' is not allowed. Allowed extensions: {}",
            ext,
            allowed_exts.join(", ")
        ));
    }
    Ok(())
}

fn normalize_and_check_base_path(raw_path: &str) -> Result<(PathBuf, Option<PathBuf>), String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("File path cannot be empty".to_string());
    }

    if raw_path.contains('\0') {
        return Err("File path contains invalid null characters".to_string());
    }

    // Reject Windows UNC and network paths early (e.g. \\server\share or //server/share)
    if trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        return Err("Network and UNC paths are not allowed".to_string());
    }

    // Reject directory traversal attempts early
    if raw_path.split(['/', '\\']).any(|part| part == "..")
        || raw_path.contains("%2e%2e")
        || raw_path.contains("%2E%2E")
        || Path::new(raw_path)
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("Directory traversal (..) is not allowed".to_string());
    }

    let home = get_home_dir();

    // Expand ~ if present
    let expanded: PathBuf = if trimmed == "~" {
        home.clone()
            .ok_or_else(|| "Could not determine user home directory for '~'".to_string())?
    } else if trimmed.starts_with("~/") || trimmed.starts_with("~\\") {
        let h = home
            .clone()
            .ok_or_else(|| "Could not determine user home directory for '~'".to_string())?;
        h.join(&trimmed[2..])
    } else if trimmed.starts_with('~') {
        return Err("Tilde expansion only supported for current user (~/)".to_string());
    } else {
        PathBuf::from(trimmed)
    };

    // Resolve dots (CurDir) and verify no ParentDir remained
    let mut normalized = PathBuf::new();
    for comp in expanded.components() {
        match comp {
            Component::Prefix(p) => {
                #[cfg(windows)]
                {
                    use std::path::Prefix;
                    match p.kind() {
                        Prefix::UNC(..) | Prefix::VerbatimUNC(..) => {
                            return Err("Network and UNC paths are not allowed".to_string());
                        }
                        _ => {}
                    }
                }
                normalized.push(p.as_os_str());
            }
            Component::RootDir => normalized.push(Component::RootDir.as_os_str()),
            Component::CurDir => { /* Skip . */ }
            Component::ParentDir => {
                return Err("Directory traversal (..) is not allowed".to_string());
            }
            Component::Normal(c) => normalized.push(c),
        }
    }

    // Make absolute if relative
    let absolute_path = if normalized.is_absolute() {
        normalized
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(&normalized),
            Err(_) => normalized,
        }
    };

    // Check blocked locations on the resolved path
    check_blocked_locations(&absolute_path, home.as_deref())?;

    Ok((absolute_path, home))
}

/// Validates that `dir_path` is an existing, safe directory for folder-based import scanning.
pub fn validate_safe_directory_path(dir_path: &str) -> Result<PathBuf, String> {
    let (absolute_path, home) = normalize_and_check_base_path(dir_path)?;
    let meta = std::fs::symlink_metadata(&absolute_path).map_err(|e| {
        format!(
            "Failed to inspect directory '{}': {}",
            absolute_path.display(),
            e
        )
    })?;
    let canon = std::fs::canonicalize(&absolute_path).map_err(|e| {
        if meta.file_type().is_symlink() {
            format!(
                "Dangling or unresolvable symlink '{}' is not allowed: {}",
                absolute_path.display(),
                e
            )
        } else {
            format!(
                "Failed to canonicalize directory '{}': {}",
                absolute_path.display(),
                e
            )
        }
    })?;
    check_blocked_locations(&canon, home.as_deref())?;
    if !canon.is_dir() {
        return Err(format!("Path '{}' is not a directory", canon.display()));
    }
    Ok(canon)
}

/// Validates that `file_path` is safe for data transfer operations (export / import / preview).
///
/// Ensures:
/// 1. Path is not empty and does not contain null characters.
/// 2. Expands `~` to the current user's home directory.
/// 3. Rejects path traversal (`..` components or encoded dots).
/// 4. Resolves single dot (`.`) references.
/// 5. Validates file extension against `allowed_exts` (case-insensitive).
/// 6. Blocks access to dangerous system locations (`/etc`, `/System`, `/usr`, `/bin`, etc.).
/// 7. Blocks access to sensitive user directories (`~/.ssh`, `~/.gnupg`, `~/.datacore/vault.enc`, etc.).
/// 8. Checks canonicalized path of existing files or existing parent directories to prevent symlink bypasses.
pub fn validate_safe_transfer_path(
    file_path: &str,
    allowed_exts: &[&str],
) -> Result<PathBuf, String> {
    let (absolute_path, home) = normalize_and_check_base_path(file_path)?;

    // Extension validation on requested path
    validate_extension(&absolute_path, allowed_exts)?;

    // Resolve and validate canonical path (fail closed on dangling symlinks and canonicalize errors)
    let canonical_result: PathBuf = match std::fs::symlink_metadata(&absolute_path) {
        Ok(meta) => {
            let canon = std::fs::canonicalize(&absolute_path).map_err(|e| {
                if meta.file_type().is_symlink() {
                    format!(
                        "Dangling or unresolvable symlink '{}' is not allowed: {}",
                        absolute_path.display(),
                        e
                    )
                } else {
                    format!(
                        "Failed to canonicalize path '{}': {}",
                        absolute_path.display(),
                        e
                    )
                }
            })?;
            check_blocked_locations(&canon, home.as_deref())?;
            validate_extension(&canon, allowed_exts)?;
            canon
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let mut tail: Vec<std::ffi::OsString> = Vec::new();
            let mut curr: &Path = &absolute_path;
            let mut resolved_base: Option<PathBuf> = None;

            while let (Some(parent), Some(name)) = (curr.parent(), curr.file_name()) {
                tail.push(name.to_os_string());
                match std::fs::symlink_metadata(parent) {
                    Ok(parent_meta) => {
                        let canon_parent = std::fs::canonicalize(parent).map_err(|e| {
                            if parent_meta.file_type().is_symlink() {
                                format!(
                                    "Dangling or unresolvable symlink ancestor '{}' is not allowed: {}",
                                    parent.display(),
                                    e
                                )
                            } else {
                                format!(
                                    "Failed to canonicalize parent directory '{}': {}",
                                    parent.display(),
                                    e
                                )
                            }
                        })?;
                        resolved_base = Some(canon_parent);
                        break;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        curr = parent;
                    }
                    Err(e) => {
                        return Err(format!(
                            "Failed to inspect ancestor path '{}': {}",
                            parent.display(),
                            e
                        ));
                    }
                }
            }

            let mut canon_target = resolved_base.ok_or_else(|| {
                format!(
                    "Failed to resolve existing ancestor for path '{}'",
                    absolute_path.display()
                )
            })?;
            for comp in tail.into_iter().rev() {
                canon_target.push(comp);
            }
            check_blocked_locations(&canon_target, home.as_deref())?;
            validate_extension(&canon_target, allowed_exts)?;
            canon_target
        }
        Err(err) => {
            return Err(format!(
                "Failed to inspect path '{}': {}",
                absolute_path.display(),
                err
            ));
        }
    };

    Ok(canonical_result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_valid_safe_path() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("export.csv");
        let path_str = file_path.to_str().unwrap();

        let res = validate_safe_transfer_path(path_str, &["csv", "json"]);
        assert!(res.is_ok());
        let expected = dir.path().canonicalize().unwrap().join("export.csv");
        assert_eq!(res.unwrap(), expected);
    }

    #[test]
    fn test_rejects_empty_and_null_bytes() {
        assert!(validate_safe_transfer_path("", &["csv"]).is_err());
        assert!(validate_safe_transfer_path("   ", &["csv"]).is_err());
        assert!(validate_safe_transfer_path("/tmp/test\0.csv", &["csv"]).is_err());
    }

    #[test]
    fn test_rejects_directory_traversal() {
        let cases = [
            "../../../etc/passwd",
            "/tmp/../../etc/passwd.csv",
            "folder/sub/../../../etc/shadow.csv",
            "test/..\\secret.csv",
            "%2e%2e/data.json",
        ];
        for c in cases {
            let res = validate_safe_transfer_path(c, &["csv", "json", "txt"]);
            assert!(res.is_err(), "Expected rejection for {}", c);
            let err = res.err().unwrap();
            assert!(
                err.contains("Directory traversal") || err.contains("dangerous system location"),
                "Unexpected err: {} for {}",
                err,
                c
            );
        }
    }

    #[test]
    fn test_rejects_dangerous_system_directories() {
        let system_paths = [
            "/etc/passwd.csv",
            "/private/etc/hosts.sql",
            "/System/Library/CoreServices/SystemVersion.plist.txt",
            "/usr/bin/python.csv",
            "/bin/sh.json",
            "/sbin/ping.txt",
            "/dev/null.csv",
            "/proc/cpuinfo.txt",
            "/sys/kernel.csv",
            "/var/root/secret.sql",
        ];
        for path in system_paths {
            let res = validate_safe_transfer_path(path, &["csv", "sql", "json", "txt"]);
            assert!(res.is_err(), "Expected rejection for {}", path);
            let err = res.err().unwrap();
            assert!(
                err.contains("dangerous system location"),
                "Expected system location error, got: {} for {}",
                err,
                path
            );
        }
    }

    #[test]
    fn test_rejects_sensitive_user_folders_and_vault() {
        let sensitive = [
            "~/.ssh/id_rsa.csv",
            "~/.ssh/authorized_keys.txt",
            "~/.gnupg/secring.gpg.sql",
            "~/.datacore/vault.enc",
            "~/.datacore/.vault.key",
            "~/.datacore/connections.json",
            "~/.datacore/audit.jsonl",
            "~/.datacore_audit_keys/.datacore.hmac.anchor.json",
            "~/.datacore_audit_keys/.datacore.hmac.key",
            "/tmp/fake/.ssh/key.csv",
            "/tmp/fake/.gnupg/key.sql",
            "/tmp/fake/.datacore/config.json",
            "/tmp/fake/.datacore_audit_keys/anchor.json",
        ];
        for path in sensitive {
            let res = validate_safe_transfer_path(
                path,
                &["csv", "sql", "enc", "key", "txt", "json", "jsonl"],
            );
            assert!(res.is_err(), "Expected rejection for {}", path);
            let err = res.err().unwrap();
            assert!(
                err.contains("sensitive") || err.contains("denied"),
                "Expected sensitive rejection, got: {} for {}",
                err,
                path
            );
        }
    }

    #[test]
    fn test_rejects_unc_and_network_paths() {
        let unc_paths = [
            r"\\192.168.1.100\share\data.csv",
            r"\\smbserver\public\backup.json",
            "//192.168.1.100/share/data.csv",
            "//smbserver/public/export.sql",
        ];
        for path in unc_paths {
            let res = validate_safe_transfer_path(path, &["csv", "json", "sql"]);
            assert!(res.is_err(), "Expected rejection for UNC path {}", path);
            let err = res.err().unwrap();
            assert!(
                err.contains("Network and UNC paths are not allowed"),
                "Expected UNC error, got: {} for {}",
                err,
                path
            );
        }
    }

    #[test]
    fn test_extension_validation() {
        let dir = tempdir().unwrap();
        let good_csv = dir.path().join("data.CSV");
        let good_json = dir.path().join("data.ndjson");
        let bad_ext = dir.path().join("data.exe");
        let no_ext = dir.path().join("data");

        assert!(validate_safe_transfer_path(good_csv.to_str().unwrap(), &["csv", "json"]).is_ok());
        assert!(
            validate_safe_transfer_path(good_json.to_str().unwrap(), &["csv", "ndjson"]).is_ok()
        );

        let res_bad = validate_safe_transfer_path(bad_ext.to_str().unwrap(), &["csv", "json"]);
        assert!(res_bad.is_err());
        assert!(res_bad.err().unwrap().contains("not allowed"));

        let res_no_ext = validate_safe_transfer_path(no_ext.to_str().unwrap(), &["csv", "json"]);
        assert!(res_no_ext.is_err());
        assert!(res_no_ext.err().unwrap().contains("no extension"));
    }

    #[test]
    fn test_tilde_expansion_for_user() {
        if let Some(home) = get_home_dir() {
            let res = validate_safe_transfer_path("~/test_export.csv", &["csv"]);
            assert!(res.is_ok());
            let expected_home = home.canonicalize().unwrap_or(home);
            assert_eq!(res.unwrap(), expected_home.join("test_export.csv"));

            // Other user's tilde is rejected
            let res_other = validate_safe_transfer_path("~otheruser/test.csv", &["csv"]);
            assert!(res_other.is_err());
        }
    }

    #[test]
    fn test_dot_resolution() {
        let dir = tempdir().unwrap();
        let nested = dir.path().join("foo").join(".").join("bar.csv");
        let res = validate_safe_transfer_path(nested.to_str().unwrap(), &["csv"]);
        assert!(res.is_ok());
        let expected = dir
            .path()
            .canonicalize()
            .unwrap()
            .join("foo")
            .join("bar.csv");
        assert_eq!(res.unwrap(), expected);
    }

    #[cfg(unix)]
    #[test]
    fn test_rejects_dangling_symlinks_and_blocked_symlinks() {
        use std::os::unix::fs::symlink;

        let dir = tempdir().unwrap();

        // 1. Dangling leaf symlink pointing to non-existent file in /etc
        let dangling_leaf = dir.path().join("dangling.csv");
        symlink("/etc/nonexistent_datacore_target.csv", &dangling_leaf).unwrap();
        let err = validate_safe_transfer_path(dangling_leaf.to_str().unwrap(), &["csv"])
            .expect_err("dangling leaf symlink must be rejected");
        assert!(
            err.to_lowercase().contains("symlink") || err.to_lowercase().contains("canonicalize"),
            "Unexpected error for dangling leaf symlink: {}",
            err
        );

        // 2. Dangling ancestor directory symlink
        let dangling_dir = dir.path().join("dangling_dir");
        symlink("/etc/nonexistent_datacore_dir", &dangling_dir).unwrap();
        let child_under_dangling = dangling_dir.join("out.csv");
        let err2 = validate_safe_transfer_path(child_under_dangling.to_str().unwrap(), &["csv"])
            .expect_err("dangling ancestor symlink must be rejected");
        assert!(
            err2.to_lowercase().contains("symlink") || err2.to_lowercase().contains("canonicalize"),
            "Unexpected error for dangling ancestor symlink: {}",
            err2
        );

        // 3. Symlink pointing to an existing blocked system directory (/etc)
        let etc_link = dir.path().join("etc_link");
        symlink("/etc", &etc_link).unwrap();
        let target_via_link = etc_link.join("hosts.csv");
        let err3 = validate_safe_transfer_path(target_via_link.to_str().unwrap(), &["csv"])
            .expect_err("symlink pointing to /etc must be rejected");
        assert!(
            err3.contains("dangerous system location"),
            "Unexpected error for symlink to /etc: {}",
            err3
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn test_case_insensitive_blocked_paths_on_macos_and_windows() {
        let bypass_attempts = [
            "/ETC/passwd.csv",
            "/Private/ETC/hosts.sql",
            "/SYSTEM/Library/test.txt",
            "/USR/bin/sh.csv",
            "/tmp/fake/.SSH/id_rsa.csv",
            "/tmp/fake/.GNUPG/secring.sql",
            "/tmp/fake/.DATACORE/vault.enc",
            "/tmp/fake/.DATACORE-COMMUNITY/vault.enc",
            "/tmp/fake/.DataCore_Audit_Keys/anchor.json",
        ];
        for path in bypass_attempts {
            let res = validate_safe_transfer_path(path, &["csv", "sql", "txt", "enc", "json"]);
            assert!(
                res.is_err(),
                "Case-variant blocked path '{}' MUST be rejected",
                path
            );
        }
    }

    #[test]
    fn test_rejects_and_checkpoint_enforce_path_guard_and_0600_permissions() {
        use crate::services::transfer_checkpoint::{
            checkpoint_file_path, load_checkpoint, remove_checkpoint, save_checkpoint,
            ImportCheckpoint, RejectsWriter,
        };

        // Blocked location must be rejected for both rejects writer and checkpoint
        let mut bad_rejects = RejectsWriter::new("/etc/evil.csv", vec!["a".to_string()]);
        assert!(bad_rejects
            .write_reject(1, "bad", &["1".to_string()])
            .is_err());

        let bad_cp = ImportCheckpoint {
            file_path: "/etc/evil.csv".to_string(),
            table: "users".to_string(),
            committed_rows: 10,
            imported_rows: 10,
            skipped_rows: 0,
            file_size: 0,
            mtime_epoch: 0,
        };
        assert!(save_checkpoint("/etc/evil.csv", &bad_cp).is_err());

        // Safe location writes files with 0600 permissions
        let dir = tempdir().unwrap();
        let import_path = dir.path().join("data.csv");
        let import_str = import_path.to_str().unwrap();

        let mut rejects = RejectsWriter::new(import_str, vec!["col".to_string()]);
        rejects
            .write_reject(1, "invalid", &["x".to_string()])
            .expect("write reject");
        let rejects_out = rejects.finish().expect("finish rejects").expect("path");

        let cp = ImportCheckpoint {
            file_path: import_str.to_string(),
            table: "users".to_string(),
            committed_rows: 5,
            imported_rows: 5,
            skipped_rows: 0,
            file_size: 0,
            mtime_epoch: 0,
        };
        save_checkpoint(import_str, &cp).expect("save checkpoint");
        assert_eq!(load_checkpoint(import_str, "users"), Some(cp));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let rejects_mode = std::fs::metadata(&rejects_out)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(
                rejects_mode, 0o600,
                ".rejects.csv must have 0600 permissions"
            );
            let cp_mode = std::fs::metadata(checkpoint_file_path(import_str))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(
                cp_mode, 0o600,
                ".checkpoint.json must have 0600 permissions"
            );
        }

        remove_checkpoint(import_str);
        assert!(load_checkpoint(import_str, "users").is_none());
    }

    #[test]
    fn test_macos_tmp_and_temp_dir_ancestor_symlinks_resolve_safely() {
        // std::env::temp_dir() on macOS is under /var/folders/... (/var -> /private/var)
        let temp_file = std::env::temp_dir().join("datacore_temp_dir_test.csv");
        let resolved_temp =
            validate_safe_transfer_path(temp_file.to_str().unwrap(), &["csv"]).unwrap();
        let expected_temp = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join("datacore_temp_dir_test.csv");
        assert_eq!(resolved_temp, expected_temp);

        // /tmp on macOS is a symlink to /private/tmp; both direct and nested nonexistent subdirs must succeed
        #[cfg(unix)]
        if Path::new("/tmp").exists() {
            let tmp_canon = Path::new("/tmp").canonicalize().unwrap();
            let direct = validate_safe_transfer_path("/tmp/datacore_tmp_test.csv", &["csv"])
                .expect("/tmp export path must be allowed");
            assert_eq!(direct, tmp_canon.join("datacore_tmp_test.csv"));

            let nested = validate_safe_transfer_path(
                "/tmp/datacore_nonexistent_nested_dir/export.csv",
                &["csv"],
            )
            .expect("nested nonexistent path under /tmp must be allowed");
            assert_eq!(
                nested,
                tmp_canon
                    .join("datacore_nonexistent_nested_dir")
                    .join("export.csv")
            );
        }
    }

    #[test]
    fn test_validate_safe_directory_path() {
        let dir = tempdir().unwrap();
        let dir_str = dir.path().to_str().unwrap();
        let resolved = validate_safe_directory_path(dir_str).unwrap();
        assert_eq!(resolved, dir.path().canonicalize().unwrap());

        // Rejects file path (not a directory)
        let file_path = dir.path().join("data.csv");
        std::fs::write(&file_path, "a,b\n1,2\n").unwrap();
        assert!(validate_safe_directory_path(file_path.to_str().unwrap()).is_err());

        // Rejects traversal and dangerous system directories
        assert!(validate_safe_directory_path("../etc").is_err());
        assert!(validate_safe_directory_path("/etc").is_err());
    }

    #[test]
    fn test_datacore_community_vault_path_is_blocked() {
        let home = get_home_dir().unwrap_or_else(|| PathBuf::from("/tmp"));
        let vault_path = home.join(".datacore-community").join("vault.enc");
        let res = validate_safe_transfer_path(vault_path.to_str().unwrap(), &["enc"]);
        assert!(
            res.is_err(),
            "~/.datacore-community/vault.enc must be blocked by path_guard"
        );
    }
}
