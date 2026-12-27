use crate::models::{ConnectionConfig, DatabaseDriver};
use crate::services::connection_store::ConnectionStore;
use std::fs;
use tempfile::tempdir;

#[test]
fn test_connection_storage_and_keychain_isolation() {
    let dir = tempdir().expect("create temp dir");
    let config_file = dir.path().join("connections.json");

    let store = ConnectionStore::new(&config_file);

    let conn1 = ConnectionConfig {
        id: "conn-pg-1".to_string(),
        name: "Production Postgres".to_string(),
        driver: DatabaseDriver::Postgres,
        host: Some("127.0.0.1".to_string()),
        port: Some(5432),
        database: "mydb".to_string(),
        user: Some("postgres".to_string()),
        folder: Some("Production".to_string()),
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };

    let secret_password = "super_secret_pw_123";

    // 1. Save connection with password
    store
        .save_connection(&conn1, Some(secret_password))
        .expect("save connection config");

    // 2. Verify JSON file does not contain password
    let json_content = fs::read_to_string(&config_file).expect("read connections json");
    assert!(
        !json_content.contains(secret_password),
        "Password must not be stored in plain text in JSON"
    );
    assert!(
        !json_content.contains("\"password\""),
        "JSON structure must not contain a password field"
    );
    assert!(json_content.contains("Production Postgres"));
    assert!(json_content.contains("conn-pg-1"));

    // 3. Verify Vault returns password via store helper and vault directly
    let retrieved_password = store.vault().get_password(&conn1.id).expect("get password");
    assert_eq!(retrieved_password.as_deref(), Some(secret_password));

    // Also via store helper
    let store_pwd = store.get_password(&conn1.id).expect("store get password");
    assert_eq!(store_pwd.as_deref(), Some(secret_password));

    // 4. Verify list returns saved connection
    let connections = store.list().expect("list connections");
    assert_eq!(connections.len(), 1);
    assert_eq!(connections[0], conn1);

    // 5. Test SQLite connection without password
    let conn2 = ConnectionConfig {
        id: "conn-sqlite-1".to_string(),
        name: "Local SQLite DB".to_string(),
        driver: DatabaseDriver::Sqlite,
        host: None,
        port: None,
        database: "/tmp/test.db".to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };
    store
        .save_connection(&conn2, None)
        .expect("save sqlite connection");

    let connections = store.list().expect("list connections after adding sqlite");
    assert_eq!(connections.len(), 2);
    let sqlite_pwd = store.get_password(&conn2.id).expect("get sqlite password");
    assert_eq!(sqlite_pwd, None);

    // 6. Test delete connection removes both JSON entry and vault password
    store
        .delete_connection(&conn1.id)
        .expect("delete connection");
    let connections_after_delete = store.list().expect("list connections after delete");
    assert_eq!(connections_after_delete.len(), 1);
    assert_eq!(connections_after_delete[0].id, conn2.id);

    let deleted_pwd = store.get_password(&conn1.id).expect("get deleted password");
    assert_eq!(
        deleted_pwd, None,
        "Password should be removed from vault upon deletion"
    );
}

#[test]
fn test_connection_storage_update_existing() {
    let dir = tempdir().expect("create temp dir");
    let config_file = dir.path().join("connections.json");

    let store = ConnectionStore::new(&config_file);

    let mut conn = ConnectionConfig {
        id: "conn-update-1".to_string(),
        name: "Old Name".to_string(),
        driver: DatabaseDriver::Mysql,
        host: Some("localhost".to_string()),
        port: Some(3306),
        database: "store_db".to_string(),
        user: Some("root".to_string()),
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };

    store
        .save_connection(&conn, Some("pass1"))
        .expect("initial save");
    assert_eq!(
        store.get_password(&conn.id).expect("pwd").as_deref(),
        Some("pass1")
    );

    // Update name and password
    conn.name = "Updated MySQL Name".to_string();
    store
        .save_connection(&conn, Some("pass2"))
        .expect("update save");

    let loaded = store
        .get(&conn.id)
        .expect("get connection")
        .expect("exists");
    assert_eq!(loaded.name, "Updated MySQL Name");
    assert_eq!(
        store.get_password(&conn.id).expect("pwd").as_deref(),
        Some("pass2")
    );

    let list = store.list().expect("list");
    assert_eq!(list.len(), 1);
}

#[test]
fn test_atomic_persistence_cleans_up_tmp_file() {
    let dir = tempdir().expect("create temp dir");
    let config_file = dir.path().join("connections.json");
    let tmp_file = dir.path().join("connections.json.tmp");

    let store = ConnectionStore::new(&config_file);

    let conn = ConnectionConfig {
        id: "atomic-conn-1".to_string(),
        name: "Atomic Test".to_string(),
        driver: DatabaseDriver::Sqlite,
        host: None,
        port: None,
        database: ":memory:".to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };

    store.save_connection(&conn, None).expect("save connection");

    // The main file should exist and be valid JSON
    assert!(config_file.exists());
    let list = store.list().expect("list");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, "atomic-conn-1");

    // The temporary file should have been atomically renamed and thus should not remain
    assert!(
        !tmp_file.exists(),
        "Temporary file connections.json.tmp should not exist after atomic rename"
    );
}

#[test]
fn test_save_connection_concurrent_writes_preserve_all_connections() {
    let dir = tempdir().expect("create temp dir");
    let config_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&config_file);

    let initial = ConnectionConfig {
        id: "conn-order".to_string(),
        name: "Initial Name".to_string(),
        driver: DatabaseDriver::Postgres,
        host: Some("localhost".to_string()),
        port: Some(5432),
        database: "appdb".to_string(),
        user: Some("postgres".to_string()),
        ..Default::default()
    };
    store
        .save_connection(&initial, Some("initial-pass"))
        .expect("initial save");

    let mut handles = Vec::new();
    for i in 0..8 {
        let store_clone = store.clone();
        handles.push(std::thread::spawn(move || {
            let cfg = ConnectionConfig {
                id: format!("concurrent-{}", i),
                name: format!("Concurrent {}", i),
                driver: DatabaseDriver::Sqlite,
                database: format!("/tmp/db_{}.sqlite", i),
                ..Default::default()
            };
            store_clone.save_connection(&cfg, None)
        }));
    }
    for h in handles {
        h.join().expect("thread join").expect("concurrent save");
    }

    let final_list = store.list().expect("final list");
    assert_eq!(
        final_list.len(),
        9,
        "All 8 concurrent saves + 1 initial connection must be preserved without lost updates"
    );
}

#[test]
fn test_validate_connection_id_blocks_invalid_ids() {
    use crate::services::connection_store::validate_connection_id;

    let dir = tempdir().expect("create temp dir");
    let store = ConnectionStore::new(dir.path().join("connections.json"));

    assert!(validate_connection_id("550e8400-e29b-41d4-a716-446655440000").is_ok());
    assert!(validate_connection_id("conn_prod-1").is_ok());

    let victim = ConnectionConfig {
        id: "victim-1".to_string(),
        name: "Victim Prod".to_string(),
        driver: DatabaseDriver::Postgres,
        host: Some("db.internal".to_string()),
        port: Some(5432),
        database: "prod".to_string(),
        user: Some("admin".to_string()),
        ..Default::default()
    };
    store
        .save_connection(&victim, Some("victim-db-secret"))
        .expect("save victim");

    let long_id = "a".repeat(129);
    let invalid_ids = [
        "",
        "victim-1:ssh",
        "foo:bar",
        "has space",
        "tab\tid",
        "path/sep",
        "win\\sep",
        "../escape",
        long_id.as_str(),
    ];

    for bad_id in invalid_ids {
        assert!(
            validate_connection_id(bad_id).is_err(),
            "Expected invalid ID {:?} to be rejected",
            bad_id
        );
        let mut crafted = victim.clone();
        crafted.id = bad_id.to_string();
        crafted.name = "Crafted".to_string();
        assert!(store.save_connection(&crafted, Some("hijack")).is_err());
        assert!(store
            .save_connections_batch(&[(crafted, Some("hijack".to_string()), false)])
            .is_err());
        assert!(store.delete_connection(bad_id).is_err());
        assert!(store.save_password(bad_id, "hijack").is_err());
        assert!(store.get_password(bad_id).is_err());
        assert!(store.delete_password(bad_id).is_err());
    }

    assert_eq!(
        store.get_password("victim-1").unwrap().as_deref(),
        Some("victim-db-secret")
    );
}
