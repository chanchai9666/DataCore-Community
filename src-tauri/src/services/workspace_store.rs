use crate::error::AppError;
use crate::models::WorkspaceState;
use crate::services::keychain::{set_secure_dir_permissions, Vault};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const MAX_WORKSPACE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct WorkspaceStore {
    storage_path: PathBuf,
    write_lock: Arc<Mutex<()>>,
}

impl Default for WorkspaceStore {
    fn default() -> Self {
        Self::new(Self::default_path())
    }
}

impl WorkspaceStore {
    pub fn default_path() -> PathBuf {
        Vault::default_dir().join("workspace_state.json")
    }

    pub fn new<P: AsRef<Path>>(path: P) -> Self {
        Self {
            storage_path: path.as_ref().to_path_buf(),
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    /// Load saved workspace state from disk
    pub fn load(&self) -> Result<Option<WorkspaceState>, AppError> {
        if !self.storage_path.exists() {
            return Ok(None);
        }

        let meta = fs::metadata(&self.storage_path)?;
        if meta.len() as usize > MAX_WORKSPACE_BYTES {
            return Err(AppError::InvalidInput(format!(
                "Workspace state exceeds {} MiB limit",
                MAX_WORKSPACE_BYTES / (1024 * 1024)
            )));
        }

        let content = fs::read_to_string(&self.storage_path)?;
        if content.trim().is_empty() {
            return Ok(None);
        }

        let state: WorkspaceState = serde_json::from_str(&content)?;
        Ok(Some(state))
    }

    /// Persist workspace state to disk atomically with POSIX 0600 permissions.
    /// Redacts sensitive SQL credentials inside tab `queryContent` before writing.
    pub fn save(&self, state: &WorkspaceState) -> Result<(), AppError> {
        let _guard = self
            .write_lock
            .lock()
            .map_err(|_| AppError::Other("WorkspaceStore lock poisoned".to_string()))?;

        if let Some(parent) = self.storage_path.parent() {
            if !parent.exists() {
                fs::create_dir_all(parent)?;
            }
            set_secure_dir_permissions(parent)?;
        }

        let mut sanitized = state.clone();
        for tab in &mut sanitized.tabs {
            if let Some(obj) = tab.as_object_mut() {
                if let Some(serde_json::Value::String(sql)) = obj.get("queryContent") {
                    let redacted = crate::services::sql_redact::redact_sensitive_sql(sql);
                    obj.insert(
                        "queryContent".to_string(),
                        serde_json::Value::String(redacted),
                    );
                }
            }
        }

        let json = serde_json::to_string_pretty(&sanitized)?;
        if json.len() > MAX_WORKSPACE_BYTES {
            return Err(AppError::InvalidInput(format!(
                "Workspace state exceeds {} MiB limit",
                MAX_WORKSPACE_BYTES / (1024 * 1024)
            )));
        }

        crate::services::write_atomic_0600(&self.storage_path, json.as_bytes())
    }

    /// Delete stored workspace state file
    pub fn clear(&self) -> Result<(), AppError> {
        let _guard = self
            .write_lock
            .lock()
            .map_err(|_| AppError::Other("WorkspaceStore lock poisoned".to_string()))?;

        if self.storage_path.exists() {
            fs::remove_file(&self.storage_path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_workspace_store_lifecycle() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("workspace_state.json");
        let store = WorkspaceStore::new(&path);

        // 1. Initial state is None
        assert_eq!(store.load().unwrap(), None);

        // 2. Save workspace state
        let mut state = WorkspaceState::new();
        state.active_connection_id = Some("conn-postgres-prod".to_string());
        state.active_tab_id = Some("tab-sql-1".to_string());
        state.sidebar_width = Some(280.0);
        state.sidebar_collapsed = Some(false);
        state.sql_editor_ratio = Some(0.45);
        state.tabs = vec![serde_json::json!({
            "id": "tab-sql-1",
            "title": "Query 1",
            "type": "sql",
            "queryContent": "SELECT * FROM users;"
        })];

        store.save(&state).expect("save workspace state");
        assert!(path.exists());

        // 3. Load back and verify equality
        let loaded = store.load().unwrap().expect("loaded workspace state");
        assert_eq!(
            loaded.active_connection_id.as_deref(),
            Some("conn-postgres-prod")
        );
        assert_eq!(loaded.active_tab_id.as_deref(), Some("tab-sql-1"));
        assert_eq!(loaded.sidebar_width, Some(280.0));
        assert_eq!(loaded.sidebar_collapsed, Some(false));
        assert_eq!(loaded.sql_editor_ratio, Some(0.45));
        assert_eq!(loaded.tabs.len(), 1);

        // 4. Clear workspace state
        store.clear().expect("clear workspace state");
        assert!(!path.exists());
        assert_eq!(store.load().unwrap(), None);
    }

    #[test]
    fn test_workspace_store_redacts_sensitive_sql_in_tabs() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("workspace_state.json");
        let store = WorkspaceStore::new(&path);

        let mut state = WorkspaceState::new();
        state.tabs = vec![serde_json::json!({
            "id": "tab-secret",
            "title": "Admin",
            "type": "query",
            "queryContent": "CREATE USER alice IDENTIFIED BY 'SuperSecret#99'; PRAGMA key = 'CipherKey123';"
        })];

        store.save(&state).expect("save workspace state");
        let raw_disk = std::fs::read_to_string(&path).expect("read saved workspace");
        assert!(!raw_disk.contains("SuperSecret#99"));
        assert!(!raw_disk.contains("CipherKey123"));
        assert!(raw_disk.contains("[REDACTED]"));
    }
}
