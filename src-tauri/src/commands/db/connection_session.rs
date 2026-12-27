use crate::error::AppError;
use crate::models::ConnectionConfig;
use crate::services::ConnectionStore;
use crate::session::SessionManager;

fn ssl_mode_rank(mode: Option<&str>) -> u8 {
    match mode.map(|m| m.trim().to_ascii_lowercase()).as_deref() {
        Some("disable" | "disabled" | "off" | "false" | "0") => 0,
        Some("allow") => 1,
        Some("prefer" | "preferred") => 2,
        None | Some("" | "require" | "required") => 3,
        Some(_) => 0,
    }
}

fn can_use_stored_credentials(saved: &ConnectionConfig, candidate: &ConnectionConfig) -> bool {
    saved.driver == candidate.driver
        && saved.host == candidate.host
        && saved.port == candidate.port
        && saved.user == candidate.user
        && ssl_mode_rank(candidate.ssl_mode.as_deref()) >= ssl_mode_rank(saved.ssl_mode.as_deref())
}

pub async fn test_connection_impl(
    store: &ConnectionStore,
    config: &ConnectionConfig,
    password: Option<&str>,
) -> Result<u64, AppError> {
    let needs_password_fallback = !matches!(password, Some(p) if !p.is_empty());

    let allow_vault_fallback = if needs_password_fallback {
        match store.get(&config.id)? {
            Some(saved) => {
                if !can_use_stored_credentials(&saved, config) {
                    return Err(AppError::InvalidInput(
                        "Connection target or TLS security level does not match saved connection; re-enter credentials to test".to_string(),
                    ));
                }
                true
            }
            None => false,
        }
    } else {
        false
    };

    let resolved_password = match password {
        Some(p) if !p.is_empty() => Some(p.to_string()),
        _ if allow_vault_fallback => store.get_password(&config.id)?,
        _ => None,
    };
    let conn = SessionManager::create_connection(config, resolved_password.as_deref()).await?;
    conn.test_connection().await
}

pub fn get_connections_impl(store: &ConnectionStore) -> Result<Vec<ConnectionConfig>, AppError> {
    store.list()
}

pub fn save_connection_impl(
    store: &ConnectionStore,
    config: &ConnectionConfig,
    password: Option<&str>,
) -> Result<(), AppError> {
    store.save_connection(config, password)
}

pub fn delete_connection_impl(
    store: &ConnectionStore,
    connection_id: &str,
) -> Result<(), AppError> {
    store.delete_connection(connection_id)
}

pub async fn duplicate_connection_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    source_connection_id: &str,
    new_name: Option<&str>,
) -> Result<ConnectionConfig, AppError> {
    let source = store.get(source_connection_id)?.ok_or_else(|| {
        AppError::NotFound(format!("Connection '{}' not found", source_connection_id))
    })?;
    let password = match session_mgr.get_session_password(source_connection_id).await {
        Some(p) => Some(p),
        None => store
            .get_password(source_connection_id)?
            .map(zeroize::Zeroizing::new),
    };

    let mut cloned = source.clone();
    let new_id = uuid::Uuid::new_v4().to_string();
    cloned.id = new_id.clone();
    cloned.name = new_name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| n.to_string())
        .unwrap_or_else(|| format!("{} (Copy)", source.name));

    store.save_connection(&cloned, password.as_deref().map(String::as_str))?;
    let created = store
        .get(&new_id)?
        .ok_or_else(|| AppError::Other("Failed to read back duplicated connection".to_string()))?;
    Ok(created)
}

pub async fn open_session_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    tab_id: &str,
    database: Option<&str>,
) -> Result<(), AppError> {
    let tab_lock = session_mgr.tab_connect_lock(tab_id).await;
    let _connect_guard = tab_lock.lock().await;

    let requested_db = database.map(str::trim).filter(|d| !d.is_empty());
    if let Ok(existing) = session_mgr.get_session_entry(tab_id).await {
        let same_conn = existing.connection_id == connection_id;
        let same_db = requested_db
            .map(|db| existing.database.as_deref() == Some(db))
            .unwrap_or(true);
        if same_conn && same_db {
            return Ok(());
        }
    }

    let mut config = store
        .get(connection_id)?
        .ok_or_else(|| AppError::NotFound(format!("Connection '{}' not found", connection_id)))?;
    if !matches!(
        config.driver,
        crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
    ) {
        if let Some(db) = database.map(str::trim).filter(|d| !d.is_empty()) {
            config.database = db.to_string();
        }
    }
    let password = match session_mgr.get_session_password(connection_id).await {
        Some(p) => Some(p),
        None => store
            .get_password(connection_id)?
            .map(zeroize::Zeroizing::new),
    };
    session_mgr
        .open_session(
            tab_id,
            connection_id,
            &config,
            password.as_deref().map(String::as_str),
        )
        .await?;

    Ok(())
}

pub async fn set_session_password_impl(
    session_mgr: &SessionManager,
    connection_id: &str,
    password: &str,
) -> Result<(), AppError> {
    session_mgr
        .set_session_password(connection_id, password)
        .await;
    Ok(())
}

pub async fn resolve_connection_credentials(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
) -> Result<(ConnectionConfig, Option<String>), AppError> {
    let config = store
        .get(connection_id)?
        .ok_or_else(|| AppError::NotFound(format!("Connection '{}' not found", connection_id)))?;

    let mut password = session_mgr
        .get_session_password(connection_id)
        .await
        .map(|z| z.to_string());
    if password.is_none() {
        password = store.get_password(connection_id)?;
    }

    Ok((config, password))
}

pub async fn clear_session_password_impl(
    session_mgr: &SessionManager,
    connection_id: &str,
) -> Result<(), AppError> {
    session_mgr.clear_session_password(connection_id).await;
    Ok(())
}

pub async fn close_session_impl(
    session_mgr: &SessionManager,
    tab_id: &str,
) -> Result<(), AppError> {
    session_mgr.close_session(tab_id).await
}

pub async fn disconnect_connection_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
) -> Result<usize, AppError> {
    let closed = session_mgr
        .close_sessions_for_connection(connection_id)
        .await?;
    store.vault().clear_cache();
    Ok(closed)
}

pub async fn get_server_profile_impl(
    session_mgr: &SessionManager,
    connection_id: &str,
) -> Option<crate::drivers::capabilities::ServerProfile> {
    session_mgr
        .get_connection_session(connection_id)
        .await
        .and_then(|conn| conn.server_profile())
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdleDisconnectedConnection {
    pub connection_id: String,
    pub connection_name: Option<String>,
}

/// Checks if the app has been idle for at least `timeout_minutes` (with no in-flight DB ops)
/// and disconnects all active connections, returning the list of disconnected connections.
pub async fn reap_idle_connections_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    timeout_minutes: u32,
    now_secs: u64,
) -> Vec<IdleDisconnectedConnection> {
    if !session_mgr.is_idle_for(timeout_minutes, now_secs) {
        return Vec::new();
    }
    let active_ids = session_mgr.active_connection_ids().await;
    if active_ids.is_empty() {
        return Vec::new();
    }

    let mut disconnected = Vec::with_capacity(active_ids.len());
    for conn_id in active_ids {
        let conn_name = store.get(&conn_id).ok().flatten().map(|c| c.name);
        if disconnect_connection_impl(store, session_mgr, &conn_id)
            .await
            .is_ok()
        {
            disconnected.push(IdleDisconnectedConnection {
                connection_id: conn_id,
                connection_name: conn_name,
            });
        }
    }
    disconnected
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::DatabaseDriver;
    use tempfile::tempdir;

    fn saved_pg_config(id: &str) -> ConnectionConfig {
        ConnectionConfig {
            id: id.to_string(),
            name: "Saved PG".to_string(),
            driver: DatabaseDriver::Postgres,
            host: Some("db.internal.local".to_string()),
            port: Some(5432),
            database: "prod".to_string(),
            user: Some("svc_user".to_string()),
            folder: None,
            ssl_mode: Some("require".to_string()),
            timeout_seconds: None,
            query_timeout_seconds: None,
            auto_reconnect: None,
            read_only: None,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn sec002_rejects_vault_fallback_on_host_port_user_or_tls_downgrade() {
        let dir = tempdir().unwrap();
        let store = ConnectionStore::new(dir.path().join("connections.json"));
        let base = saved_pg_config("conn-sec002");
        store.save_connection(&base, Some("db-secret")).unwrap();

        let mut cases: Vec<(&str, ConnectionConfig)> = Vec::new();

        let mut bad_host = base.clone();
        bad_host.host = Some("attacker.example.com".to_string());
        cases.push(("host changed", bad_host));

        let mut bad_port = base.clone();
        bad_port.port = Some(15432);
        cases.push(("port changed", bad_port));

        let mut bad_user = base.clone();
        bad_user.user = Some("attacker".to_string());
        cases.push(("user changed", bad_user));

        let mut bad_driver = base.clone();
        bad_driver.driver = DatabaseDriver::Mysql;
        cases.push(("driver changed", bad_driver));

        let mut tls_downgrade = base.clone();
        tls_downgrade.ssl_mode = Some("disable".to_string());
        cases.push(("tls downgraded to disable", tls_downgrade));

        let mut tls_downgrade_prefer = base.clone();
        tls_downgrade_prefer.ssl_mode = Some("prefer".to_string());
        cases.push((
            "tls downgraded from require to prefer",
            tls_downgrade_prefer,
        ));

        for (label, cfg) in cases {
            let err = test_connection_impl(&store, &cfg, None)
                .await
                .expect_err(&format!("must reject {}", label));
            assert!(
                matches!(err, AppError::InvalidInput(_)),
                "expected InvalidInput for {}, got {:?}",
                label,
                err
            );
        }
    }
}
