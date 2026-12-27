use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, RwLock};
use zeroize::{Zeroize, Zeroizing};

const MAX_METADATA_SESSIONS: usize = 32;

#[derive(Default)]
struct MetadataSessionCache {
    map: HashMap<String, Arc<dyn DatabaseConnection>>,
    lru: VecDeque<String>,
}

impl MetadataSessionCache {
    fn touch_key(&mut self, key: &str) {
        if let Some(pos) = self.lru.iter().position(|k| k == key) {
            self.lru.remove(pos);
        }
        self.lru.push_back(key.to_string());
    }

    fn get(&mut self, key: &str) -> Option<Arc<dyn DatabaseConnection>> {
        let conn = self.map.get(key).cloned()?;
        self.touch_key(key);
        Some(conn)
    }

    fn insert(&mut self, key: String, conn: Arc<dyn DatabaseConnection>) {
        self.touch_key(&key);
        self.map.insert(key, conn);
        while self.map.len() > MAX_METADATA_SESSIONS {
            if let Some(oldest) = self.lru.pop_front() {
                self.map.remove(&oldest);
            } else {
                break;
            }
        }
    }

    fn evict_connection(&mut self, connection_id: &str) {
        let prefix = format!("{}\0", connection_id);
        self.map
            .retain(|k, _| k != connection_id && !k.starts_with(&prefix));
        self.lru
            .retain(|k| k != connection_id && !k.starts_with(&prefix));
    }

    fn clear(&mut self) {
        self.map.clear();
        self.lru.clear();
    }
}

use crate::drivers::duckdb::DuckdbConnection;
use crate::drivers::mssql::MssqlConnection;
use crate::drivers::mysql::MySqlConnection;
use crate::drivers::postgres::PostgresConnection;
use crate::drivers::sqlite::SqliteConnection;
use crate::drivers::traits::DatabaseConnection;
use crate::error::AppError;
use crate::models::connection::{ConnectionConfig, DatabaseDriver};

#[derive(Clone)]
pub struct SessionEntry {
    pub tab_id: String,
    pub connection_id: String,
    pub connection: Arc<dyn DatabaseConnection>,
    pub connection_name: Option<String>,
    pub user: Option<String>,
    pub database: Option<String>,
    pub query_timeout_seconds: Option<u32>,
}

pub fn current_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// RAII guard that marks an active in-flight database operation (e.g. query, stream, import/export).
/// While any guard is alive, idle auto-disconnect will NOT fire. On drop, activity timestamp is
/// refreshed so the idle countdown restarts after the operation completes.
pub struct SessionOpGuard {
    in_flight_ops: Arc<AtomicUsize>,
    last_activity_epoch_secs: Arc<AtomicU64>,
}

impl Drop for SessionOpGuard {
    fn drop(&mut self) {
        self.last_activity_epoch_secs
            .store(current_epoch_secs(), Ordering::SeqCst);
        self.in_flight_ops.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone)]
pub struct SessionManager {
    sessions: Arc<RwLock<HashMap<String, SessionEntry>>>,
    metadata_sessions: Arc<RwLock<MetadataSessionCache>>,
    tab_connect_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    session_passwords: Arc<RwLock<HashMap<String, Zeroizing<String>>>>,
    last_activity_epoch_secs: Arc<AtomicU64>,
    in_flight_ops: Arc<AtomicUsize>,
}

impl Default for SessionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            metadata_sessions: Arc::new(RwLock::new(MetadataSessionCache::default())),
            tab_connect_locks: Arc::new(Mutex::new(HashMap::new())),
            session_passwords: Arc::new(RwLock::new(HashMap::new())),
            last_activity_epoch_secs: Arc::new(AtomicU64::new(current_epoch_secs())),
            in_flight_ops: Arc::new(AtomicUsize::new(0)),
        }
    }

    /// Acquire a per-tab mutex to serialize concurrent `open_session` calls for the same tab.
    pub async fn tab_connect_lock(&self, tab_id: &str) -> Arc<Mutex<()>> {
        let mut locks = self.tab_connect_locks.lock().await;
        locks
            .entry(tab_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    /// Refresh the last-activity timestamp to now.
    pub fn touch_activity(&self) {
        self.last_activity_epoch_secs
            .store(current_epoch_secs(), Ordering::SeqCst);
    }

    /// Set a specific activity timestamp (primarily for deterministic unit testing).
    #[cfg(test)]
    pub(crate) fn set_last_activity_epoch_secs_for_test(&self, epoch_secs: u64) {
        self.last_activity_epoch_secs
            .store(epoch_secs, Ordering::SeqCst);
    }

    /// Acquire an RAII guard for a long-running operation (query, streaming, import/export, backup/restore).
    pub fn begin_activity_guard(&self) -> SessionOpGuard {
        self.in_flight_ops.fetch_add(1, Ordering::SeqCst);
        self.touch_activity();
        SessionOpGuard {
            in_flight_ops: Arc::clone(&self.in_flight_ops),
            last_activity_epoch_secs: Arc::clone(&self.last_activity_epoch_secs),
        }
    }

    /// Returns true if no operations are currently in-flight AND idle duration >= `timeout_minutes`.
    pub fn is_idle_for(&self, timeout_minutes: u32, now_secs: u64) -> bool {
        if timeout_minutes == 0 {
            return false;
        }
        if self.in_flight_ops.load(Ordering::SeqCst) > 0 {
            return false;
        }
        let last = self.last_activity_epoch_secs.load(Ordering::SeqCst);
        let threshold_secs = u64::from(timeout_minutes).saturating_mul(60);
        now_secs.saturating_sub(last) >= threshold_secs
    }

    /// Collect all unique connection_ids that currently have open sessions or metadata sessions.
    pub async fn active_connection_ids(&self) -> Vec<String> {
        let mut ids = HashSet::new();
        {
            let map = self.sessions.read().await;
            for entry in map.values() {
                ids.insert(entry.connection_id.clone());
            }
        }
        {
            let meta_map = self.metadata_sessions.read().await;
            for key in meta_map.map.keys() {
                let conn_id = key.split('\0').next().unwrap_or(key);
                if !conn_id.is_empty() {
                    ids.insert(conn_id.to_string());
                }
            }
        }
        ids.into_iter().collect()
    }

    /// Stores password temporarily in RAM for the lifetime of this session/connection wrapped in Zeroizing
    pub async fn set_session_password(
        &self,
        connection_id: impl Into<String>,
        password: impl Into<String>,
    ) {
        let mut map = self.session_passwords.write().await;
        map.insert(connection_id.into(), Zeroizing::new(password.into()));
    }

    /// Retrieves in-memory RAM password for a connection
    pub async fn get_session_password(&self, connection_id: &str) -> Option<Zeroizing<String>> {
        let map = self.session_passwords.read().await;
        map.get(connection_id).cloned()
    }

    /// Clears and zeroizes in-memory RAM password for a connection
    pub async fn clear_session_password(&self, connection_id: &str) {
        let mut map = self.session_passwords.write().await;
        if let Some(mut pwd) = map.remove(connection_id) {
            pwd.zeroize();
        }
    }

    /// Factory method to create a database connection based on config and optional password
    pub async fn create_connection(
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<Arc<dyn DatabaseConnection>, AppError> {
        match config.driver {
            DatabaseDriver::Sqlite => {
                let cfg = config.clone();
                let conn = tokio::task::spawn_blocking(move || SqliteConnection::from_config(&cfg))
                    .await
                    .map_err(|e| AppError::Other(format!("SQLite connect task failed: {}", e)))??;
                Ok(Arc::new(conn))
            }
            DatabaseDriver::Postgres => {
                let conn = PostgresConnection::connect(config, password).await?;
                Ok(Arc::new(conn))
            }
            DatabaseDriver::Mysql | DatabaseDriver::Mariadb => {
                let conn = MySqlConnection::connect(config, password).await?;
                Ok(Arc::new(conn))
            }
            DatabaseDriver::Duckdb => {
                let cfg = config.clone();
                let conn = tokio::task::spawn_blocking(move || DuckdbConnection::from_config(&cfg))
                    .await
                    .map_err(|e| AppError::Other(format!("DuckDB connect task failed: {}", e)))??;
                Ok(Arc::new(conn))
            }
            DatabaseDriver::Mssql => {
                let conn = MssqlConnection::connect(config, password).await?;
                Ok(Arc::new(conn))
            }
        }
    }

    /// Open or register a session for a given tab_id, rolling back and closing any
    /// previously registered session on the same tab_id before replacing it.
    pub async fn register_session(
        &self,
        tab_id: impl Into<String>,
        connection_id: impl Into<String>,
        connection: Arc<dyn DatabaseConnection>,
    ) {
        self.register_session_with_meta(tab_id, connection_id, connection, None, None, None)
            .await;
    }

    /// Open or register a session with connection metadata (for accurate Audit Logs).
    pub async fn register_session_with_meta(
        &self,
        tab_id: impl Into<String>,
        connection_id: impl Into<String>,
        connection: Arc<dyn DatabaseConnection>,
        connection_name: Option<String>,
        user: Option<String>,
        database: Option<String>,
    ) {
        self.register_session_with_options(
            tab_id,
            connection_id,
            connection,
            connection_name,
            user,
            database,
            None,
        )
        .await;
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn register_session_with_options(
        &self,
        tab_id: impl Into<String>,
        connection_id: impl Into<String>,
        connection: Arc<dyn DatabaseConnection>,
        connection_name: Option<String>,
        user: Option<String>,
        database: Option<String>,
        query_timeout_seconds: Option<u32>,
    ) {
        let tab_id = tab_id.into();
        let connection_id = connection_id.into();
        let replaced = {
            let mut map = self.sessions.write().await;
            map.insert(
                tab_id.clone(),
                SessionEntry {
                    tab_id,
                    connection_id,
                    connection,
                    connection_name,
                    user,
                    database,
                    query_timeout_seconds,
                },
            )
        };
        if let Some(old_entry) = replaced {
            if let Err(err) = old_entry.connection.rollback().await {
                eprintln!(
                    "[session] rollback failed for tab {}: {}",
                    old_entry.tab_id, err
                );
            }
        }
    }

    /// Open a session by creating a new dedicated connection
    pub async fn open_session(
        &self,
        tab_id: impl Into<String>,
        connection_id: impl Into<String>,
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<Arc<dyn DatabaseConnection>, AppError> {
        let conn = Self::create_connection(config, password).await?;
        let tab_id = tab_id.into();
        let connection_id = connection_id.into();
        let user = config
            .user
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(|u| u.to_string())
            .or_else(|| Some("local".to_string()));
        let database = Some(config.database.trim())
            .filter(|d| !d.is_empty())
            .map(|d| d.to_string());
        self.register_session_with_options(
            tab_id.clone(),
            connection_id,
            conn.clone(),
            Some(config.name.clone()),
            user,
            database,
            config.query_timeout_seconds,
        )
        .await;
        self.touch_activity();
        Ok(conn)
    }

    /// Retrieve active connection for a tab_id
    pub async fn get_session(&self, tab_id: &str) -> Result<Arc<dyn DatabaseConnection>, AppError> {
        self.touch_activity();
        let map = self.sessions.read().await;
        map.get(tab_id)
            .map(|entry| entry.connection.clone())
            .ok_or_else(|| AppError::NotFound(format!("Session for tab '{}' not found", tab_id)))
    }

    /// Retrieve session entry (including connection_id) for a tab_id
    pub async fn get_session_entry(&self, tab_id: &str) -> Result<SessionEntry, AppError> {
        self.touch_activity();
        let map = self.sessions.read().await;
        map.get(tab_id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("Session for tab '{}' not found", tab_id)))
    }

    /// Retrieve a connection handle for `connection_id`, preferring the dedicated
    /// read-only metadata session over active tab sessions so schema/autocomplete
    /// queries do not block behind long-running tab queries or abort open transactions.
    pub async fn get_connection_session(
        &self,
        connection_id: &str,
    ) -> Option<Arc<dyn DatabaseConnection>> {
        self.touch_activity();
        {
            let mut meta_map = self.metadata_sessions.write().await;
            if let Some(conn) = meta_map.get(connection_id) {
                return Some(conn);
            }
        }
        let map = self.sessions.read().await;
        map.values()
            .find(|entry| entry.connection_id == connection_id)
            .map(|entry| entry.connection.clone())
    }

    /// Cache a reusable read-only metadata connection for a connection_id
    pub async fn cache_metadata_session(
        &self,
        connection_id: impl Into<String>,
        connection: Arc<dyn DatabaseConnection>,
    ) {
        self.touch_activity();
        let mut meta_map = self.metadata_sessions.write().await;
        meta_map.insert(connection_id.into(), connection);
    }

    /// Retrieve a cached read-only metadata connection for `connection_id` without falling back to tab sessions.
    pub async fn get_cached_metadata_session(
        &self,
        connection_id: &str,
    ) -> Option<Arc<dyn DatabaseConnection>> {
        self.touch_activity();
        let mut meta_map = self.metadata_sessions.write().await;
        meta_map.get(connection_id)
    }

    /// Retrieve a cached per-database metadata connection for `(connection_id, database)`.
    pub async fn get_db_metadata_session(
        &self,
        connection_id: &str,
        database: &str,
    ) -> Option<Arc<dyn DatabaseConnection>> {
        self.touch_activity();
        let key = format!("{}\0{}", connection_id, database);
        let mut meta_map = self.metadata_sessions.write().await;
        meta_map.get(&key)
    }

    /// Cache a reusable per-database metadata connection for `(connection_id, database)`.
    pub async fn cache_db_metadata_session(
        &self,
        connection_id: &str,
        database: &str,
        connection: Arc<dyn DatabaseConnection>,
    ) {
        self.touch_activity();
        let key = format!("{}\0{}", connection_id, database);
        let mut meta_map = self.metadata_sessions.write().await;
        meta_map.insert(key, connection);
    }

    /// Evict a cached metadata connection (and any per-database metadata connections) for a connection_id.
    pub async fn evict_metadata_session(&self, connection_id: &str) {
        let mut meta_map = self.metadata_sessions.write().await;
        meta_map.evict_connection(connection_id);
    }

    /// Close and remove a session for a tab_id, rolling back any uncommitted transaction
    pub async fn close_session(&self, tab_id: &str) -> Result<(), AppError> {
        let entry = {
            let mut map = self.sessions.write().await;
            map.remove(tab_id)
        };
        {
            let mut locks = self.tab_connect_locks.lock().await;
            locks.remove(tab_id);
        }

        if let Some(entry) = entry {
            if let Err(err) = entry.connection.rollback().await {
                eprintln!(
                    "[session] rollback failed for tab {}: {}",
                    entry.tab_id, err
                );
            }
        }

        Ok(())
    }

    /// Close and remove all sessions associated with a connection_id, rolling back any transactions.
    pub async fn close_sessions_for_connection(
        &self,
        connection_id: &str,
    ) -> Result<usize, AppError> {
        let (entries_to_close, removed_tab_ids): (Vec<SessionEntry>, Vec<String>) = {
            let mut map = self.sessions.write().await;
            let tab_ids_to_remove: Vec<String> = map
                .values()
                .filter(|entry| entry.connection_id == connection_id)
                .map(|entry| entry.tab_id.clone())
                .collect();

            let mut removed = Vec::with_capacity(tab_ids_to_remove.len());
            for tid in &tab_ids_to_remove {
                if let Some(entry) = map.remove(tid) {
                    removed.push(entry);
                }
            }
            (removed, tab_ids_to_remove)
        };
        {
            let mut locks = self.tab_connect_locks.lock().await;
            for tid in &removed_tab_ids {
                locks.remove(tid);
            }
        }

        self.clear_session_password(connection_id).await;
        self.evict_metadata_session(connection_id).await;
        let count = entries_to_close.len();
        for entry in entries_to_close {
            if let Err(err) = entry.connection.rollback().await {
                eprintln!(
                    "[session] rollback failed for tab {}: {}",
                    entry.tab_id, err
                );
            }
        }

        Ok(count)
    }

    /// Close and remove ALL active DB sessions and zeroize/drop ALL cached RAM
    /// database passwords and SSH passphrases. Used during Forgot-PIN reset so
    /// no live sessions or in-memory credentials survive a vault wipe.
    pub async fn close_all_sessions_and_clear_secrets(&self) -> Result<usize, AppError> {
        let entries_to_close: Vec<SessionEntry> = {
            let mut map = self.sessions.write().await;
            map.drain().map(|(_, entry)| entry).collect()
        };

        {
            let mut pwds = self.session_passwords.write().await;
            for (_, mut pwd) in pwds.drain() {
                pwd.zeroize();
            }
        }

        {
            let mut meta_map = self.metadata_sessions.write().await;
            meta_map.clear();
        }
        {
            let mut locks = self.tab_connect_locks.lock().await;
            locks.clear();
        }

        let count = entries_to_close.len();
        for entry in entries_to_close {
            if let Err(err) = entry.connection.rollback().await {
                eprintln!(
                    "[session] rollback failed for tab {}: {}",
                    entry.tab_id, err
                );
            }
        }

        Ok(count)
    }

    /// Zeroize and drop all cached RAM database passwords
    /// without closing active sessions/tabs.
    pub async fn clear_all_session_credentials(&self) {
        let mut pwds = self.session_passwords.write().await;
        for (_, mut pwd) in pwds.drain() {
            pwd.zeroize();
        }
    }

    /// Check if tab has an active session
    pub async fn has_session(&self, tab_id: &str) -> bool {
        let map = self.sessions.read().await;
        map.contains_key(tab_id)
    }

    /// Total count of active sessions
    pub async fn active_session_count(&self) -> usize {
        let map = self.sessions.read().await;
        map.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct MockConn {
        rollback_count: Arc<AtomicUsize>,
    }

    #[async_trait]
    impl DatabaseConnection for MockConn {
        async fn test_connection(&self) -> Result<u64, AppError> {
            Ok(1)
        }
        async fn execute_query(&self, _sql: &str) -> Result<crate::models::QueryResult, AppError> {
            Ok(crate::models::QueryResult::new(vec![], vec![], 0, Some(0)))
        }
        async fn fetch_table_data(
            &self,
            _schema: Option<&str>,
            _table: &str,
            _limit: u32,
            _offset: u32,
            _filter: Option<&str>,
            _sort_col: Option<&str>,
            _sort_dir: Option<&str>,
        ) -> Result<crate::models::QueryResult, AppError> {
            Ok(crate::models::QueryResult::new(vec![], vec![], 0, Some(0)))
        }
        async fn fetch_schema_tree(
            &self,
        ) -> Result<Vec<crate::drivers::traits::SchemaNode>, AppError> {
            Ok(vec![])
        }
        async fn cancel(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn commit(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), AppError> {
            self.rollback_count.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    #[tokio::test]
    async fn test_register_session_rolls_back_and_replaces_existing_tab_session() {
        let mgr = SessionManager::new();
        let rb1 = Arc::new(AtomicUsize::new(0));
        let rb2 = Arc::new(AtomicUsize::new(0));

        mgr.register_session(
            "tab-1",
            "conn-1",
            Arc::new(MockConn {
                rollback_count: rb1.clone(),
            }),
        )
        .await;
        assert_eq!(rb1.load(Ordering::SeqCst), 0);

        mgr.register_session(
            "tab-1",
            "conn-2",
            Arc::new(MockConn {
                rollback_count: rb2.clone(),
            }),
        )
        .await;

        assert_eq!(rb1.load(Ordering::SeqCst), 1);
        assert_eq!(rb2.load(Ordering::SeqCst), 0);
        assert_eq!(mgr.active_session_count().await, 1);
        assert_eq!(
            mgr.get_session_entry("tab-1").await.unwrap().connection_id,
            "conn-2"
        );
    }

    #[tokio::test]
    async fn test_idle_detection_respects_timeout_and_in_flight_guard() {
        let mgr = SessionManager::new();
        mgr.set_last_activity_epoch_secs_for_test(1_000);

        // Disabled (0 minutes) never reports idle
        assert!(!mgr.is_idle_for(0, 10_000));

        // Before threshold (15m = 900s) -> not idle
        assert!(!mgr.is_idle_for(15, 1_899));

        // At/after threshold -> idle
        assert!(mgr.is_idle_for(15, 1_900));

        // While an in-flight guard is held, NEVER idle even if timestamp is old
        let guard = mgr.begin_activity_guard();
        mgr.set_last_activity_epoch_secs_for_test(1_000);
        assert!(!mgr.is_idle_for(15, 5_000));

        // Dropping guard refreshes last_activity to current time -> not idle right after finish
        drop(guard);
        assert!(!mgr.is_idle_for(15, current_epoch_secs()));
    }

    #[tokio::test]
    async fn test_active_connection_ids_deduplicates_sessions_and_metadata() {
        let mgr = SessionManager::new();
        let rb = Arc::new(AtomicUsize::new(0));
        let conn: Arc<dyn DatabaseConnection> = Arc::new(MockConn { rollback_count: rb });

        mgr.register_session("tab-1", "conn-a", conn.clone()).await;
        mgr.register_session("tab-2", "conn-a", conn.clone()).await;
        mgr.cache_metadata_session("conn-b", conn.clone()).await;
        mgr.cache_db_metadata_session("conn-b", "db1", conn).await;

        let mut ids = mgr.active_connection_ids().await;
        ids.sort();
        assert_eq!(ids, vec!["conn-a".to_string(), "conn-b".to_string()]);
    }

    #[tokio::test]
    async fn test_get_connection_session_prefers_metadata_session_over_tab_session() {
        let mgr = SessionManager::new();
        let tab_conn: Arc<dyn DatabaseConnection> = Arc::new(MockConn {
            rollback_count: Arc::new(AtomicUsize::new(0)),
        });
        let meta_conn: Arc<dyn DatabaseConnection> = Arc::new(MockConn {
            rollback_count: Arc::new(AtomicUsize::new(0)),
        });

        mgr.register_session("tab-1", "conn-1", tab_conn.clone())
            .await;
        mgr.cache_metadata_session("conn-1", meta_conn.clone())
            .await;

        let chosen = mgr
            .get_connection_session("conn-1")
            .await
            .expect("connection session should be found");
        assert!(
            Arc::ptr_eq(&chosen, &meta_conn),
            "get_connection_session must prefer metadata_sessions over tab sessions"
        );
        assert!(!Arc::ptr_eq(&chosen, &tab_conn));

        // After evicting metadata session, gracefully fall back to the active tab session
        mgr.evict_metadata_session("conn-1").await;
        let fallback = mgr
            .get_connection_session("conn-1")
            .await
            .expect("should fall back to tab session when metadata session is absent");
        assert!(Arc::ptr_eq(&fallback, &tab_conn));
    }

    #[tokio::test]
    async fn test_tab_connect_locks_pruned_on_close_and_clear() {
        let mgr = SessionManager::new();
        let conn: Arc<dyn DatabaseConnection> = Arc::new(MockConn {
            rollback_count: Arc::new(AtomicUsize::new(0)),
        });

        let _ = mgr.tab_connect_lock("tab-1").await;
        let _ = mgr.tab_connect_lock("tab-2").await;
        let _ = mgr.tab_connect_lock("tab-3").await;
        mgr.register_session("tab-1", "conn-a", conn.clone()).await;
        mgr.register_session("tab-2", "conn-b", conn.clone()).await;
        mgr.register_session("tab-3", "conn-c", conn).await;
        assert_eq!(mgr.tab_connect_locks.lock().await.len(), 3);

        mgr.close_session("tab-1").await.unwrap();
        assert!(!mgr.tab_connect_locks.lock().await.contains_key("tab-1"));
        assert_eq!(mgr.tab_connect_locks.lock().await.len(), 2);

        mgr.close_sessions_for_connection("conn-b").await.unwrap();
        assert!(!mgr.tab_connect_locks.lock().await.contains_key("tab-2"));
        assert_eq!(mgr.tab_connect_locks.lock().await.len(), 1);

        mgr.close_all_sessions_and_clear_secrets().await.unwrap();
        assert!(mgr.tab_connect_locks.lock().await.is_empty());
    }
}
