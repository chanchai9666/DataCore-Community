use crate::error::AppError;
use crate::services::keychain::{set_secure_dir_permissions, Vault};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

pub const MAX_IDLE_DISCONNECT_MINUTES: u32 = 1440;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferences {
    /// Global idle auto-disconnect timeout in minutes (0 = disabled).
    #[serde(default)]
    pub idle_disconnect_minutes: u32,
}

#[derive(Debug, Clone)]
pub struct AppPreferencesService {
    storage_path: PathBuf,
    cached: Arc<RwLock<AppPreferences>>,
}

impl Default for AppPreferencesService {
    fn default() -> Self {
        Self::new(Self::default_path())
    }
}

impl AppPreferencesService {
    pub fn default_path() -> PathBuf {
        Vault::default_dir().join("preferences.json")
    }

    pub fn new<P: AsRef<Path>>(path: P) -> Self {
        let storage_path = path.as_ref().to_path_buf();
        let initial = Self::read_from_disk(&storage_path).unwrap_or_default();
        Self {
            storage_path,
            cached: Arc::new(RwLock::new(initial)),
        }
    }

    fn read_from_disk(path: &Path) -> Result<AppPreferences, AppError> {
        if !path.exists() {
            return Ok(AppPreferences::default());
        }
        let content = fs::read_to_string(path)?;
        if content.trim().is_empty() {
            return Ok(AppPreferences::default());
        }
        let prefs: AppPreferences = serde_json::from_str(&content)?;
        Ok(prefs)
    }

    fn write_to_disk(&self, prefs: &AppPreferences) -> Result<(), AppError> {
        if let Some(parent) = self.storage_path.parent() {
            fs::create_dir_all(parent)?;
            set_secure_dir_permissions(parent)?;
        }
        let json = serde_json::to_string_pretty(prefs)?;
        crate::services::write_atomic_0600(&self.storage_path, json.as_bytes())
    }

    /// Returns the configured global idle disconnect timeout in minutes (0 = disabled).
    pub fn get_idle_disconnect_minutes(&self) -> u32 {
        self.cached
            .read()
            .map(|g| g.idle_disconnect_minutes)
            .unwrap_or(0)
    }

    /// Updates and persists the global idle disconnect timeout in minutes (0 = disabled).
    pub fn set_idle_disconnect_minutes(&self, minutes: u32) -> Result<u32, AppError> {
        if minutes > MAX_IDLE_DISCONNECT_MINUTES {
            return Err(AppError::InvalidInput(format!(
                "Idle disconnect timeout must be between 0 and {} minutes",
                MAX_IDLE_DISCONNECT_MINUTES
            )));
        }
        let mut guard = self
            .cached
            .write()
            .map_err(|e| AppError::Other(format!("Preferences lock poisoned: {e}")))?;
        let mut next = guard.clone();
        next.idle_disconnect_minutes = minutes;
        self.write_to_disk(&next)?;
        *guard = next;
        Ok(minutes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_preferences_default_and_persistence() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("preferences.json");

        let svc = AppPreferencesService::new(&path);
        assert_eq!(svc.get_idle_disconnect_minutes(), 0);

        let updated = svc.set_idle_disconnect_minutes(15).expect("set 15m");
        assert_eq!(updated, 15);
        assert_eq!(svc.get_idle_disconnect_minutes(), 15);

        // Reload from disk in a fresh instance
        let reloaded = AppPreferencesService::new(&path);
        assert_eq!(reloaded.get_idle_disconnect_minutes(), 15);

        // Disable again with 0
        reloaded.set_idle_disconnect_minutes(0).expect("set 0");
        assert_eq!(reloaded.get_idle_disconnect_minutes(), 0);
    }

    #[test]
    fn test_preferences_rejects_excessive_timeout() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("preferences.json");
        let svc = AppPreferencesService::new(&path);

        let err = svc
            .set_idle_disconnect_minutes(MAX_IDLE_DISCONNECT_MINUTES + 1)
            .expect_err("must reject > 1440");
        assert!(err.to_string().contains("1440"));
        assert_eq!(svc.get_idle_disconnect_minutes(), 0);
    }
}
