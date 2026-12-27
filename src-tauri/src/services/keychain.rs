use crate::error::AppError;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm,
};
use rand::RngExt;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use zeroize::{Zeroize, Zeroizing};

pub const NONCE_LEN: usize = 12;
pub const KEY_LEN: usize = 32;
pub const KEY_HEADER_V1: &[u8; 4] = b"DCV1";

#[cfg(unix)]
pub(crate) fn set_secure_permissions(path: &Path) -> Result<(), AppError> {
    use std::os::unix::fs::PermissionsExt;
    let metadata = fs::metadata(path)?;
    let mut perms = metadata.permissions();
    perms.set_mode(0o600);
    fs::set_permissions(path, perms)?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn set_secure_permissions(_path: &Path) -> Result<(), AppError> {
    Ok(())
}

#[cfg(unix)]
pub(crate) fn set_secure_dir_permissions(path: &Path) -> Result<(), AppError> {
    use std::os::unix::fs::PermissionsExt;
    let metadata = fs::metadata(path)?;
    let mut perms = metadata.permissions();
    perms.set_mode(0o700);
    fs::set_permissions(path, perms)?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn set_secure_dir_permissions(_path: &Path) -> Result<(), AppError> {
    Ok(())
}

const MACOS_IOREG_BIN: &str = "/usr/sbin/ioreg";

fn get_machine_identifier() -> String {
    #[cfg(test)]
    if let Ok(id) = std::env::var("DATACORE_MACHINE_ID") {
        if !id.is_empty() {
            return id;
        }
    }

    static CACHED_MACHINE_ID: OnceLock<String> = OnceLock::new();
    CACHED_MACHINE_ID
        .get_or_init(|| {
            #[cfg(target_os = "macos")]
            {
                if let Ok(output) = std::process::Command::new(MACOS_IOREG_BIN)
                    .args(["-rd1", "-c", "IOPlatformExpertDevice"])
                    .output()
                {
                    if output.status.success() {
                        let text = String::from_utf8_lossy(&output.stdout);
                        for line in text.lines() {
                            if line.contains("IOPlatformUUID") {
                                if let Some(uuid) = line.split('=').nth(1) {
                                    let clean = uuid.trim().trim_matches('"').trim();
                                    if !clean.is_empty() {
                                        return clean.to_string();
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let user = std::env::var("USER").unwrap_or_else(|_| "datacore_user".to_string());
            let host = std::env::var("HOSTNAME").unwrap_or_else(|_| "localhost".to_string());
            format!("{}:{}:datacore-vault-salt", user, host)
        })
        .clone()
}

pub type VaultCache = Arc<RwLock<Option<HashMap<String, Zeroizing<String>>>>>;

#[derive(Debug, Clone)]
pub struct Vault {
    vault_dir: PathBuf,
    machine_id: Option<String>,
    cache: VaultCache,
}

impl Vault {
    pub fn default_dir() -> PathBuf {
        std::env::var("DATACORE_VAULT_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                std::env::var("HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| PathBuf::from("."))
                    .join(".datacore-community")
            })
    }

    pub fn new<P: AsRef<Path>>(dir: P) -> Self {
        Self {
            vault_dir: dir.as_ref().to_path_buf(),
            machine_id: None,
            cache: Arc::new(RwLock::new(None)),
        }
    }

    #[cfg(test)]
    pub fn with_machine_id<P: AsRef<Path>>(dir: P, machine_id: String) -> Self {
        Self {
            vault_dir: dir.as_ref().to_path_buf(),
            machine_id: Some(machine_id),
            cache: Arc::new(RwLock::new(None)),
        }
    }

    pub fn clear_cache(&self) {
        if let Ok(mut guard) = self.cache.write() {
            if let Some(mut map) = guard.take() {
                for (_, mut v) in map.drain() {
                    v.zeroize();
                }
            }
        }
    }

    /// Permanently wipe all saved secrets in the vault (vault.enc, .vault.key).
    pub fn wipe_all_secrets(&self) -> Result<(), AppError> {
        self.clear_cache();
        for file_name in ["vault.enc", "vault.enc.tmp", ".vault.key", ".vault.key.tmp"] {
            let path = self.vault_dir.join(file_name);
            if path.exists() {
                fs::remove_file(&path)?;
            }
        }
        if let Ok(entries) = fs::read_dir(&self.vault_dir) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    if (name.starts_with(".vault.key.") || name.starts_with("vault.enc."))
                        && name.ends_with(".tmp")
                    {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
        }
        Ok(())
    }

    fn derive_machine_key(&self) -> Zeroizing<[u8; KEY_LEN]> {
        use sha2::{Digest, Sha256};
        let machine_id = self
            .machine_id
            .clone()
            .unwrap_or_else(get_machine_identifier);
        let mut hasher = Sha256::new();
        hasher.update(b"datacore-machine-secret-v1:");
        hasher.update(machine_id.as_bytes());
        let result = hasher.finalize();
        let mut key = Zeroizing::new([0u8; KEY_LEN]);
        key.copy_from_slice(&result);
        key
    }

    fn get_or_create_key(&self) -> Result<Zeroizing<[u8; KEY_LEN]>, AppError> {
        if !self.vault_dir.exists() {
            fs::create_dir_all(&self.vault_dir)?;
            set_secure_dir_permissions(&self.vault_dir)?;
        }

        let key_file = self.vault_dir.join(".vault.key");
        if key_file.exists() {
            let key_bytes = fs::read(&key_file)?;

            // Version 1 Format: 4-byte Magic "DCV1" + 32-byte obfuscated key = 36 bytes
            if key_bytes.len() == 4 + KEY_LEN && &key_bytes[..4] == KEY_HEADER_V1 {
                let mdk = self.derive_machine_key();
                let mut key = Zeroizing::new([0u8; KEY_LEN]);
                for i in 0..KEY_LEN {
                    key[i] = key_bytes[4 + i] ^ mdk[i];
                }
                return Ok(key);
            }

            // Legacy Format: 32-byte raw AES key without magic header (Auto-migrate to DCV1)
            if key_bytes.len() == KEY_LEN {
                let mut legacy_key = Zeroizing::new([0u8; KEY_LEN]);
                legacy_key.copy_from_slice(&key_bytes);

                let mdk = self.derive_machine_key();
                let mut payload = Vec::with_capacity(4 + KEY_LEN);
                payload.extend_from_slice(KEY_HEADER_V1);
                for i in 0..KEY_LEN {
                    payload.push(legacy_key[i] ^ mdk[i]);
                }

                let _ = crate::services::write_atomic_0600(&key_file, &payload);

                return Ok(legacy_key);
            }

            // Fail closed on corrupted .vault.key: NEVER silently generate & overwrite the key
            return Err(AppError::Other(
                "Corrupted vault key file (.vault.key). Refusing to overwrite existing key."
                    .to_string(),
            ));
        }

        // Generate fresh cryptographically secure 256-bit key
        let mut key_bytes = Zeroizing::new([0u8; KEY_LEN]);
        rand::rng().fill(key_bytes.as_mut());

        // Obfuscate with machine-derived secret and write with DCV1 header
        let mdk = self.derive_machine_key();
        let mut payload = Vec::with_capacity(4 + KEY_LEN);
        payload.extend_from_slice(KEY_HEADER_V1);
        for i in 0..KEY_LEN {
            payload.push(key_bytes[i] ^ mdk[i]);
        }

        crate::services::write_atomic_0600(&key_file, &payload)?;

        Ok(key_bytes)
    }

    fn load_vault_from_disk(&self) -> Result<HashMap<String, Zeroizing<String>>, AppError> {
        let vault_file = self.vault_dir.join("vault.enc");

        if !vault_file.exists() {
            return Ok(HashMap::new());
        }

        let key = self.get_or_create_key()?;
        let cipher = Aes256Gcm::new_from_slice(key.as_ref())
            .map_err(|e| AppError::Other(format!("Failed to initialize cipher: {}", e)))?;

        let file_data = fs::read(&vault_file)?;
        // Minimum valid AES-256-GCM vault file is 12-byte nonce + 16-byte auth tag.
        // Fail closed on truncated/corrupted vault.enc instead of returning an empty map and overwriting it.
        if file_data.len() < NONCE_LEN + 16 {
            return Err(AppError::Other(
                "Corrupted vault file (vault.enc): truncated data. Refusing to overwrite."
                    .to_string(),
            ));
        }

        let nonce = (&file_data[..NONCE_LEN])
            .try_into()
            .map_err(|e| AppError::Other(format!("Invalid nonce: {}", e)))?;
        let ciphertext = &file_data[NONCE_LEN..];

        let plaintext = Zeroizing::new(
            cipher
                .decrypt(nonce, ciphertext)
                .map_err(|e| AppError::Other(format!("Failed to decrypt vault: {}", e)))?,
        );

        let raw_map: HashMap<String, String> = serde_json::from_slice(&plaintext).map_err(|e| {
            AppError::Other(format!(
                "Corrupted vault file (vault.enc): invalid JSON payload ({}). Refusing to overwrite.",
                e
            ))
        })?;

        let map: HashMap<String, Zeroizing<String>> = raw_map
            .into_iter()
            .map(|(k, v)| (k, Zeroizing::new(v)))
            .collect();

        Ok(map)
    }

    fn save_vault_to_disk(&self, map: &HashMap<String, Zeroizing<String>>) -> Result<(), AppError> {
        if !self.vault_dir.exists() {
            fs::create_dir_all(&self.vault_dir)?;
            set_secure_dir_permissions(&self.vault_dir)?;
        }

        let key = self.get_or_create_key()?;
        let cipher = Aes256Gcm::new_from_slice(key.as_ref())
            .map_err(|e| AppError::Other(format!("Failed to initialize cipher: {}", e)))?;

        let plain_map: HashMap<&str, &str> =
            map.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        let plaintext = Zeroizing::new(serde_json::to_vec(&plain_map)?);
        let mut nonce_bytes = [0u8; NONCE_LEN];
        rand::rng().fill(&mut nonce_bytes);
        let nonce = (&nonce_bytes[..])
            .try_into()
            .map_err(|e| AppError::Other(format!("Invalid nonce: {}", e)))?;

        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_ref())
            .map_err(|e| AppError::Other(format!("Failed to encrypt vault: {}", e)))?;

        let mut output = Vec::with_capacity(NONCE_LEN + ciphertext.len());
        output.extend_from_slice(&nonce_bytes);
        output.extend_from_slice(&ciphertext);

        let vault_file = self.vault_dir.join("vault.enc");
        crate::services::write_atomic_0600(&vault_file, &output)?;

        Ok(())
    }

    pub fn save_password(&self, connection_id: &str, password: &str) -> Result<(), AppError> {
        let mut guard = self
            .cache
            .write()
            .map_err(|e| AppError::Other(format!("Vault lock error: {}", e)))?;

        if guard.is_none() {
            *guard = Some(self.load_vault_from_disk()?);
        }

        if let Some(ref map) = *guard {
            // Prepare candidate map and persist to disk FIRST so a write error never poisons the cache.
            let mut candidate = map.clone();
            candidate.insert(
                connection_id.to_string(),
                Zeroizing::new(password.to_string()),
            );
            self.save_vault_to_disk(&candidate)?;
            *guard = Some(candidate);
        }

        Ok(())
    }

    pub fn get_password(&self, connection_id: &str) -> Result<Option<String>, AppError> {
        {
            let guard = self
                .cache
                .read()
                .map_err(|e| AppError::Other(format!("Vault lock error: {}", e)))?;
            if let Some(ref map) = *guard {
                return Ok(map.get(connection_id).map(|s| s.as_str().to_string()));
            }
        }

        // Cache miss / not loaded yet: load from disk
        let mut guard = self
            .cache
            .write()
            .map_err(|e| AppError::Other(format!("Vault lock error: {}", e)))?;
        if guard.is_none() {
            *guard = Some(self.load_vault_from_disk()?);
        }

        Ok(guard
            .as_ref()
            .and_then(|map| map.get(connection_id).map(|s| s.as_str().to_string())))
    }

    pub fn delete_password(&self, connection_id: &str) -> Result<(), AppError> {
        let mut guard = self
            .cache
            .write()
            .map_err(|e| AppError::Other(format!("Vault lock error: {}", e)))?;

        if guard.is_none() {
            *guard = Some(self.load_vault_from_disk()?);
        }

        if let Some(ref map) = *guard {
            if map.contains_key(connection_id) {
                let mut candidate = map.clone();
                if let Some(mut removed) = candidate.remove(connection_id) {
                    removed.zeroize();
                }
                self.save_vault_to_disk(&candidate)?;
                *guard = Some(candidate);
            }
        }

        Ok(())
    }

    /// Atomically applies multiple secret mutations (Some(secret) => insert/update, None => delete)
    /// with a single encryption and disk write (`P-05`).
    pub fn save_secrets_batch(&self, entries: &[(&str, Option<&str>)]) -> Result<(), AppError> {
        if entries.is_empty() {
            return Ok(());
        }

        let mut guard = self
            .cache
            .write()
            .map_err(|e| AppError::Other(format!("Vault lock error: {}", e)))?;

        if guard.is_none() {
            *guard = Some(self.load_vault_from_disk()?);
        }

        if let Some(ref map) = *guard {
            let mut candidate = map.clone();
            let mut changed = false;
            for &(key, val_opt) in entries {
                match val_opt {
                    Some(secret) => {
                        candidate.insert(key.to_string(), Zeroizing::new(secret.to_string()));
                        changed = true;
                    }
                    None => {
                        if let Some(mut removed) = candidate.remove(key) {
                            removed.zeroize();
                            changed = true;
                        }
                    }
                }
            }
            if changed {
                self.save_vault_to_disk(&candidate)?;
                *guard = Some(candidate);
            }
        }

        Ok(())
    }
}

#[cfg(test)]
static DEFAULT_VAULT: OnceLock<Vault> = OnceLock::new();

#[cfg(test)]
fn default_vault() -> &'static Vault {
    DEFAULT_VAULT.get_or_init(|| Vault::new(Vault::default_dir()))
}

/// Compatibility flag (always in local encrypted vault, no OS keychain access)
#[cfg(test)]
pub fn set_mock_mode(_enabled: bool) {}

/// Clear cache in memory of the default vault
#[cfg(test)]
pub fn clear_mock_store() {
    default_vault().clear_cache();
}

/// Save password securely in persistent Local Encrypted Vault (AES-256-GCM).
#[cfg(test)]
pub fn save_password(connection_id: &str, password: &str) -> Result<(), AppError> {
    default_vault().save_password(connection_id, password)
}

/// Retrieve password from persistent Local Encrypted Vault. Returns Ok(None) if not found.
#[cfg(test)]
pub fn get_password(connection_id: &str) -> Result<Option<String>, AppError> {
    default_vault().get_password(connection_id)
}

/// Delete password from persistent Local Encrypted Vault. Idempotent.
#[cfg(test)]
pub fn delete_password(connection_id: &str) -> Result<(), AppError> {
    default_vault().delete_password(connection_id)
}
