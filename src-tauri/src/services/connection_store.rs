use crate::error::AppError;
use crate::models::ConnectionConfig;
use crate::services::keychain::{set_secure_dir_permissions, Vault};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

pub const MAX_CONNECTION_ID_LEN: usize = 128;

/// Validates a connection ID to prevent Vault key namespace collisions (e.g. `<victim>:ssh`)
/// and path/whitespace injection.
pub fn validate_connection_id(id: &str) -> Result<(), AppError> {
    if id.is_empty() {
        return Err(AppError::InvalidInput(
            "Connection ID cannot be empty".to_string(),
        ));
    }
    if id.chars().count() > MAX_CONNECTION_ID_LEN {
        return Err(AppError::InvalidInput(format!(
            "Connection ID exceeds maximum length of {} characters",
            MAX_CONNECTION_ID_LEN
        )));
    }
    if id.contains(':')
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(AppError::InvalidInput(
            "Connection ID contains invalid characters (':', whitespace, control chars, or path separators are not allowed)"
                .to_string(),
        ));
    }
    Ok(())
}

fn storage_write_lock_for(path: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let map_mutex = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = map_mutex.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(
        map.entry(path.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(()))),
    )
}

fn annotate_rollback_err(
    primary: AppError,
    rollback_res: Result<(), AppError>,
    op: &str,
) -> AppError {
    match rollback_res {
        Ok(()) => primary,
        Err(rb_err) => {
            eprintln!("[connection_store] vault rollback failed during {op}: {rb_err}");
            AppError::Other(format!(
                "{primary} (vault rollback failed during {op}: {rb_err})"
            ))
        }
    }
}

fn restore_vault_entry(vault: &Vault, key: &str, prev: Option<&str>) -> Result<(), AppError> {
    match prev {
        Some(old) => vault.save_password(key, old),
        None => vault.delete_password(key),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    modified: Option<std::time::SystemTime>,
    len: u64,
}

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    Some(FileStamp {
        modified: meta.modified().ok(),
        len: meta.len(),
    })
}

type ConnectionCache = Arc<std::sync::RwLock<Option<(FileStamp, Vec<ConnectionConfig>)>>>;

#[derive(Debug, Clone)]
pub struct ConnectionStore {
    storage_path: PathBuf,
    vault: Vault,
    cache: ConnectionCache,
}

impl Default for ConnectionStore {
    fn default() -> Self {
        Self::new(Self::default_path())
    }
}

impl ConnectionStore {
    pub fn default_path() -> PathBuf {
        Vault::default_dir().join("connections.json")
    }

    pub fn new<P: AsRef<Path>>(path: P) -> Self {
        let storage_path = path.as_ref().to_path_buf();
        let vault_dir = storage_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(Vault::default_dir);
        Self {
            storage_path,
            vault: Vault::new(vault_dir),
            cache: Arc::new(std::sync::RwLock::new(None)),
        }
    }

    pub fn storage_path(&self) -> &Path {
        &self.storage_path
    }

    pub fn vault(&self) -> &Vault {
        &self.vault
    }

    /// Clear the in-memory connection cache so the next read reloads from disk.
    pub fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.write() {
            *guard = None;
        }
    }

    /// List all stored connection configurations (with mtime-validated in-memory cache)
    pub fn list(&self) -> Result<Vec<ConnectionConfig>, AppError> {
        let Some(current_stamp) = file_stamp(&self.storage_path) else {
            self.invalidate_cache();
            return Ok(Vec::new());
        };

        if let Ok(guard) = self.cache.read() {
            if let Some((ref cached_stamp, ref cached)) = *guard {
                if *cached_stamp == current_stamp {
                    return Ok(cached.clone());
                }
            }
        }

        let content = fs::read_to_string(&self.storage_path)?;
        if content.trim().is_empty() {
            if let Ok(mut guard) = self.cache.write() {
                *guard = Some((current_stamp, Vec::new()));
            }
            return Ok(Vec::new());
        }

        let connections: Vec<ConnectionConfig> = serde_json::from_str(&content)?;
        let fresh_stamp = file_stamp(&self.storage_path).unwrap_or(current_stamp);
        if let Ok(mut guard) = self.cache.write() {
            *guard = Some((fresh_stamp, connections.clone()));
        }
        Ok(connections)
    }

    /// Get a single connection configuration by id
    pub fn get(&self, id: &str) -> Result<Option<ConnectionConfig>, AppError> {
        let connections = self.list()?;
        Ok(connections.into_iter().find(|c| c.id == id))
    }

    /// Save or update a connection configuration, writing Vault credentials BEFORE
    /// persisting `connections.json` so a locked/failing vault never leaves metadata out of sync.
    pub fn save_connection(
        &self,
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<(), AppError> {
        self.save_connection_internal(config, password, false)
    }

    /// Overwrites an existing connection configuration AND replaces its Vault credentials,
    /// explicitly clearing any stale saved DB password or SSH passphrase not present in the new record.
    /// Writes/clears Vault BEFORE persisting `connections.json`.
    #[cfg(test)]
    pub fn save_connection_replacing_credentials(
        &self,
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<(), AppError> {
        self.save_connection_internal(config, password, true)
    }

    fn save_connection_internal(
        &self,
        config: &ConnectionConfig,
        password: Option<&str>,
        clear_missing_credentials: bool,
    ) -> Result<(), AppError> {
        validate_connection_id(&config.id)?;

        let lock = storage_write_lock_for(&self.storage_path);
        let _guard = lock
            .lock()
            .map_err(|e| AppError::Other(format!("Connection store lock error: {}", e)))?;

        let mut connections = self.list()?;

        if let Some(pos) = connections.iter().position(|c| c.id == config.id) {
            connections[pos] = config.clone();
        } else {
            connections.push(config.clone());
        }

        // Snapshot previous Vault credentials before mutating so we can roll back if connections.json write fails.
        let need_pwd_mutation = password.is_some() || clear_missing_credentials;

        let prev_pwd = if need_pwd_mutation {
            self.vault
                .get_password(&config.id)?
                .map(zeroize::Zeroizing::new)
        } else {
            None
        };

        // 1. Update Vault FIRST (fails before touching connections.json if Vault is locked or corrupted)
        if let Some(pwd) = password {
            self.vault.save_password(&config.id, pwd)?;
        } else if clear_missing_credentials {
            self.vault.delete_password(&config.id)?;
        }

        // 2. Persist connections.json atomically; roll back Vault mutations if file write fails.
        if let Err(mut err) = self.persist_connections(&connections) {
            if need_pwd_mutation {
                let rb = restore_vault_entry(
                    &self.vault,
                    &config.id,
                    prev_pwd.as_deref().map(String::as_str),
                );
                err = annotate_rollback_err(err, rb, "save_connection_pwd");
            }
            return Err(err);
        }

        Ok(())
    }

    /// Atomically saves a batch of connections and their Vault credentials with a single
    /// Vault encryption/rewrite and a single `connections.json` rewrite (`P-05`).
    pub fn save_connections_batch(
        &self,
        entries: &[(ConnectionConfig, Option<String>, bool)],
    ) -> Result<(), AppError> {
        if entries.is_empty() {
            return Ok(());
        }
        for (config, _, _) in entries {
            validate_connection_id(&config.id)?;
        }

        let lock = storage_write_lock_for(&self.storage_path);
        let _guard = lock
            .lock()
            .map_err(|e| AppError::Other(format!("Connection store lock error: {}", e)))?;

        let mut connections = self.list()?;
        let mut vault_mutations: Vec<(String, Option<zeroize::Zeroizing<String>>)> = Vec::new();
        let mut rollback_snapshots: Vec<(String, Option<zeroize::Zeroizing<String>>)> = Vec::new();
        let mut seen_keys = std::collections::HashSet::new();

        for (config, password, clear_missing_credentials) in entries {
            if let Some(pos) = connections.iter().position(|c| c.id == config.id) {
                connections[pos] = config.clone();
            } else {
                connections.push(config.clone());
            }

            let need_pwd_mutation = password.is_some() || *clear_missing_credentials;

            if need_pwd_mutation {
                if seen_keys.insert(config.id.clone()) {
                    let prev = self
                        .vault
                        .get_password(&config.id)?
                        .map(zeroize::Zeroizing::new);
                    rollback_snapshots.push((config.id.clone(), prev));
                }
                vault_mutations.push((
                    config.id.clone(),
                    password.clone().map(zeroize::Zeroizing::new),
                ));
            }
        }

        let mutation_refs: Vec<(&str, Option<&str>)> = vault_mutations
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_deref().map(String::as_str)))
            .collect();
        self.vault.save_secrets_batch(&mutation_refs)?;

        if let Err(err) = self.persist_connections(&connections) {
            let rollback_refs: Vec<(&str, Option<&str>)> = rollback_snapshots
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_deref().map(String::as_str)))
                .collect();
            let rb = self.vault.save_secrets_batch(&rollback_refs);
            return Err(annotate_rollback_err(err, rb, "save_connections_batch"));
        }

        Ok(())
    }

    /// Delete a connection configuration and its associated password from the vault
    pub fn delete_connection(&self, id: &str) -> Result<(), AppError> {
        validate_connection_id(id)?;

        let lock = storage_write_lock_for(&self.storage_path);
        let _guard = lock
            .lock()
            .map_err(|e| AppError::Other(format!("Connection store lock error: {}", e)))?;

        let mut connections = self.list()?;
        connections.retain(|c| c.id != id);

        let prev_pwd = self.vault.get_password(id)?.map(zeroize::Zeroizing::new);
        self.vault.delete_password(id)?;

        if let Err(err) = self.persist_connections(&connections) {
            if prev_pwd.is_some() {
                let rb =
                    restore_vault_entry(&self.vault, id, prev_pwd.as_deref().map(String::as_str));
                return Err(annotate_rollback_err(err, rb, "delete_connection"));
            }
            return Err(err);
        }

        Ok(())
    }

    /// Retrieve password for a given connection id from the vault
    pub fn get_password(&self, id: &str) -> Result<Option<String>, AppError> {
        validate_connection_id(id)?;
        self.vault.get_password(id)
    }

    /// Delete password for a given connection id from the vault
    pub fn delete_password(&self, id: &str) -> Result<(), AppError> {
        validate_connection_id(id)?;
        self.vault.delete_password(id)
    }

    /// Save password directly into the vault
    pub fn save_password(&self, id: &str, password: &str) -> Result<(), AppError> {
        validate_connection_id(id)?;
        self.vault.save_password(id, password)
    }

    /// Helper to write connection list to disk atomically with directory creation
    fn persist_connections(&self, connections: &[ConnectionConfig]) -> Result<(), AppError> {
        if let Some(parent) = self.storage_path.parent() {
            if !parent.exists() {
                fs::create_dir_all(parent)?;
            }
            set_secure_dir_permissions(parent)?;
        }

        let json = serde_json::to_string_pretty(connections)?;
        crate::services::write_atomic_0600(&self.storage_path, json.as_bytes())?;
        if let Ok(mut guard) = self.cache.write() {
            if let Some(stamp) = file_stamp(&self.storage_path) {
                *guard = Some((stamp, connections.to_vec()));
            } else {
                *guard = None;
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::DatabaseDriver;

    fn sample_config(id: &str, name: &str) -> ConnectionConfig {
        ConnectionConfig {
            id: id.to_string(),
            name: name.to_string(),
            driver: DatabaseDriver::Sqlite,
            database: ":memory:".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn test_connection_store_reloads_on_external_file_modification() {
        let dir = std::env::temp_dir().join(format!(
            "datacore_conn_store_mtime_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("connections.json");
        let store = ConnectionStore::new(&path);

        let c1 = sample_config("c1", "First");
        store.save_connection(&c1, None).unwrap();
        assert_eq!(store.list().unwrap().len(), 1);

        // Simulate external modification to connections.json
        let c2 = sample_config("c2", "ExternalAdded");
        let updated = vec![c1.clone(), c2.clone()];
        fs::write(&path, serde_json::to_string_pretty(&updated).unwrap()).unwrap();

        let reloaded = store.list().unwrap();
        assert_eq!(reloaded.len(), 2);
        assert!(reloaded.iter().any(|c| c.id == "c2"));

        // External deletion should also invalidate cache
        fs::remove_file(&path).unwrap();
        assert!(store.list().unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_annotate_rollback_err_surfaces_vault_rollback_failure() {
        let primary = AppError::Other("disk full".to_string());
        let annotated = annotate_rollback_err(
            primary,
            Err(AppError::Other("vault locked".to_string())),
            "save_connection_pwd",
        );
        let msg = annotated.to_string();
        assert!(msg.contains("disk full"));
        assert!(msg.contains("vault rollback failed during save_connection_pwd: vault locked"));
    }
}
