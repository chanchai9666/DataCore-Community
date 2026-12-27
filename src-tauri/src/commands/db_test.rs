use crate::commands::db::*;
use crate::models::{CellValue, ConnectionConfig, DatabaseDriver};
use crate::services::connection_store::ConnectionStore;
use crate::session::SessionManager;
use tempfile::tempdir;

#[tokio::test]
async fn test_session_lifecycle() {
    let dir = tempdir().expect("create temp dir");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    // 1. Prepare SQLite in-memory connection
    let config = ConnectionConfig {
        id: "conn-sqlite-mem".to_string(),
        name: "Test In-Memory SQLite".to_string(),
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
    save_connection_impl(&store, &config, None).expect("save connection config");

    // Verify get_connections
    let connections = get_connections_impl(&store).expect("get connections");
    assert_eq!(connections.len(), 1);
    assert_eq!(connections[0].id, "conn-sqlite-mem");

    // 2. Test latency check (test_connection)
    let latency = test_connection_impl(&store, &config, None)
        .await
        .expect("test connection");
    assert!(latency < 1000);

    // 3. Open dedicated sessions for two tabs: tab-1 and tab-2
    open_session_impl(&store, &session_mgr, "conn-sqlite-mem", "tab-1", None)
        .await
        .expect("open session tab-1");
    open_session_impl(&store, &session_mgr, "conn-sqlite-mem", "tab-2", None)
        .await
        .expect("open session tab-2");

    assert_eq!(session_mgr.active_session_count().await, 2);
    assert!(session_mgr.has_session("tab-1").await);
    assert!(session_mgr.has_session("tab-2").await);

    // 4. Verify tab-1 and tab-2 are dedicated handles (isolated in-memory SQLite instances)
    execute_query_impl(
        &session_mgr,
        "tab-1",
        "CREATE TABLE tab1_table (id INTEGER PRIMARY KEY, note TEXT);",
    )
    .await
    .expect("create table in tab-1");

    execute_query_impl(
        &session_mgr,
        "tab-1",
        "INSERT INTO tab1_table (id, note) VALUES (1, 'created in tab 1');",
    )
    .await
    .expect("insert in tab-1");

    let tab1_res = execute_query_impl(&session_mgr, "tab-1", "SELECT id, note FROM tab1_table;")
        .await
        .expect("select tab1_table in tab-1");
    assert_eq!(tab1_res.rows.len(), 1);
    assert_eq!(
        tab1_res.rows[0][1],
        CellValue::Text("created in tab 1".to_string())
    );

    // In tab-2, tab1_table must not exist because tab-2 has its own dedicated handle
    let tab2_check = execute_query_impl(&session_mgr, "tab-2", "SELECT * FROM tab1_table;").await;
    assert!(
        tab2_check.is_err(),
        "tab-2 must have an isolated connection handle, not sharing in-memory SQLite of tab-1"
    );

    // 5. Test pagination (fetch_table_data) on tab-1
    let paged = fetch_table_data_impl(
        &session_mgr,
        "tab-1",
        TableDataQueryParams {
            schema: None,
            table: "tab1_table",
            limit: 10,
            offset: 0,
            filter: None,
            sort_col: None,
            sort_dir: None,
        },
    )
    .await
    .expect("fetch table data");
    assert_eq!(paged.rows.len(), 1);
    assert_eq!(paged.rows_affected, Some(1));

    // 5b. Test fetch_table_data with filter
    let filtered_empty = fetch_table_data_impl(
        &session_mgr,
        "tab-1",
        TableDataQueryParams {
            schema: None,
            table: "tab1_table",
            limit: 10,
            offset: 0,
            filter: Some("note = 'non-existent'"),
            sort_col: None,
            sort_dir: None,
        },
    )
    .await
    .expect("fetch filtered data");
    assert_eq!(filtered_empty.rows.len(), 0);
    assert_eq!(filtered_empty.rows_affected, Some(0));

    let filtered_match = fetch_table_data_impl(
        &session_mgr,
        "tab-1",
        TableDataQueryParams {
            schema: None,
            table: "tab1_table",
            limit: 10,
            offset: 0,
            filter: Some("note LIKE '%created%'"),
            sort_col: None,
            sort_dir: None,
        },
    )
    .await
    .expect("fetch filtered match");
    assert_eq!(filtered_match.rows.len(), 1);
    assert_eq!(filtered_match.rows_affected, Some(1));

    // 5c. Test fetch_table_data with sort
    let sorted_desc = fetch_table_data_impl(
        &session_mgr,
        "tab-1",
        TableDataQueryParams {
            schema: None,
            table: "tab1_table",
            limit: 10,
            offset: 0,
            filter: None,
            sort_col: Some("id"),
            sort_dir: Some("DESC"),
        },
    )
    .await
    .expect("fetch sorted data");
    assert_eq!(sorted_desc.rows.len(), 1);

    // 6. Test transaction management (set_autocommit, rollback, commit) on tab-1
    set_autocommit_impl(&session_mgr, "tab-1", false)
        .await
        .expect("disable autocommit");

    execute_query_impl(
        &session_mgr,
        "tab-1",
        "INSERT INTO tab1_table (id, note) VALUES (2, 'to be rolled back');",
    )
    .await
    .expect("insert before rollback");

    rollback_transaction_impl(&session_mgr, "tab-1")
        .await
        .expect("rollback");

    let after_rollback = execute_query_impl(
        &session_mgr,
        "tab-1",
        "SELECT id FROM tab1_table WHERE id = 2;",
    )
    .await
    .expect("query after rollback");
    assert_eq!(
        after_rollback.rows.len(),
        0,
        "Rolled back row must not exist"
    );

    execute_query_impl(
        &session_mgr,
        "tab-1",
        "INSERT INTO tab1_table (id, note) VALUES (3, 'to be committed');",
    )
    .await
    .expect("insert before commit");

    commit_transaction_impl(&session_mgr, "tab-1")
        .await
        .expect("commit");

    let after_commit = execute_query_impl(
        &session_mgr,
        "tab-1",
        "SELECT id, note FROM tab1_table WHERE id = 3;",
    )
    .await
    .expect("query after commit");
    assert_eq!(after_commit.rows.len(), 1, "Committed row must exist");

    // 7. Test schema tree retrieval
    let schema_tree = get_schema_tree_impl(&store, &session_mgr, "conn-sqlite-mem")
        .await
        .expect("get schema tree");
    assert!(!schema_tree.is_empty());

    // 8. Test close session and resource release
    close_session_impl(&session_mgr, "tab-1")
        .await
        .expect("close session tab-1");

    assert!(!session_mgr.has_session("tab-1").await);
    assert_eq!(session_mgr.active_session_count().await, 1);

    // Executing query on closed tab-1 should fail
    let closed_err = execute_query_impl(&session_mgr, "tab-1", "SELECT 1;").await;
    assert!(closed_err.is_err(), "Query on closed tab must fail");

    // tab-2 should still be open
    assert!(session_mgr.has_session("tab-2").await);
    close_session_impl(&session_mgr, "tab-2")
        .await
        .expect("close session tab-2");
    assert_eq!(session_mgr.active_session_count().await, 0);

    // 9. Test delete_connection
    delete_connection_impl(&store, "conn-sqlite-mem").expect("delete connection");
    let after_delete = get_connections_impl(&store).expect("get connections");
    assert_eq!(after_delete.len(), 0);
}

#[tokio::test]
async fn test_command_error_handling_and_cancellation() {
    let dir = tempdir().expect("create temp dir");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    // Opening non-existent connection should error
    let open_err = open_session_impl(&store, &session_mgr, "non-existent-id", "tab-x", None).await;
    assert!(open_err.is_err());

    // Executing query on non-existent tab should error
    let exec_err = execute_query_impl(&session_mgr, "tab-non-existent", "SELECT 1;").await;
    assert!(exec_err.is_err());

    // Cancel on non-existent tab should error
    let cancel_err = cancel_query_impl(&session_mgr, "tab-non-existent").await;
    assert!(cancel_err.is_err());

    // Schema tree on non-existent connection should error
    let schema_err = get_schema_tree_impl(&store, &session_mgr, "non-existent-id").await;
    assert!(schema_err.is_err());

    // Test test_connection_impl wrapper with store
    let config = ConnectionConfig {
        id: "mem-test".to_string(),
        name: "Mem Test".to_string(),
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
    let latency_res = test_connection_impl(&store, &config, None).await;
    assert!(latency_res.is_ok());

    // Cancel on valid tab session succeeds
    store
        .save_connection(
            &ConnectionConfig {
                id: "mem-test".to_string(),
                name: "Mem Test".to_string(),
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
            },
            None,
        )
        .unwrap();
    open_session_impl(&store, &session_mgr, "mem-test", "tab-cancel", None)
        .await
        .unwrap();
    let cancel_ok = cancel_query_impl(&session_mgr, "tab-cancel").await;
    assert!(cancel_ok.is_ok());
}

#[tokio::test]
async fn test_close_session_performs_explicit_rollback() {
    let dir = tempdir().expect("create temp dir");
    let db_path = dir.path().join("test_rollback_on_close.db");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    let config = ConnectionConfig {
        id: "file-db-1".to_string(),
        name: "File SQLite".to_string(),
        driver: DatabaseDriver::Sqlite,
        host: None,
        port: None,
        database: db_path.to_str().unwrap().to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };
    store.save_connection(&config, None).unwrap();

    // 1. Initial setup: create table and insert initial committed row
    open_session_impl(&store, &session_mgr, "file-db-1", "tab-init", None)
        .await
        .unwrap();
    execute_query_impl(
        &session_mgr,
        "tab-init",
        "CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance REAL);",
    )
    .await
    .unwrap();
    execute_query_impl(
        &session_mgr,
        "tab-init",
        "INSERT INTO accounts (id, balance) VALUES (1, 100.0);",
    )
    .await
    .unwrap();
    close_session_impl(&session_mgr, "tab-init").await.unwrap();

    // 2. Open tab-work, turn off autocommit (start manual transaction), insert uncommitted row
    open_session_impl(&store, &session_mgr, "file-db-1", "tab-work", None)
        .await
        .unwrap();
    set_autocommit_impl(&session_mgr, "tab-work", false)
        .await
        .unwrap();
    execute_query_impl(
        &session_mgr,
        "tab-work",
        "INSERT INTO accounts (id, balance) VALUES (2, 999.0);",
    )
    .await
    .unwrap();

    // 3. User closes tab-work without explicit commit
    close_session_impl(&session_mgr, "tab-work").await.unwrap();

    // 4. Open tab-verify to check accounts: row 2 must NOT exist because it was rolled back on close
    open_session_impl(&store, &session_mgr, "file-db-1", "tab-verify", None)
        .await
        .unwrap();
    let res = execute_query_impl(
        &session_mgr,
        "tab-verify",
        "SELECT id, balance FROM accounts WHERE id = 2;",
    )
    .await
    .unwrap();
    assert_eq!(
        res.rows.len(),
        0,
        "Uncommitted data in tab-work must be automatically rolled back when closing the tab"
    );
    close_session_impl(&session_mgr, "tab-verify")
        .await
        .unwrap();
}

#[tokio::test]
async fn test_schema_tree_uses_dedicated_connection_independent_of_tab_transactions() {
    let dir = tempdir().expect("create temp dir");
    let db_path = dir.path().join("test_schema_isolated.db");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    let config = ConnectionConfig {
        id: "file-db-schema".to_string(),
        name: "Schema File SQLite".to_string(),
        driver: DatabaseDriver::Sqlite,
        host: None,
        port: None,
        database: db_path.to_str().unwrap().to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };
    store.save_connection(&config, None).unwrap();

    // Tab 1 creates table and enters manual transaction
    open_session_impl(&store, &session_mgr, "file-db-schema", "tab-tx", None)
        .await
        .unwrap();
    execute_query_impl(
        &session_mgr,
        "tab-tx",
        "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);",
    )
    .await
    .unwrap();

    set_autocommit_impl(&session_mgr, "tab-tx", false)
        .await
        .unwrap();
    execute_query_impl(
        &session_mgr,
        "tab-tx",
        "INSERT INTO customers (id, name) VALUES (1, 'Uncommitted Bob');",
    )
    .await
    .unwrap();

    // Fetching schema tree must succeed on a dedicated metadata connection and not borrow or interfere with tab-tx
    let tree = get_schema_tree_impl(&store, &session_mgr, "file-db-schema")
        .await
        .unwrap();
    assert!(!tree.is_empty());
    let db_node = &tree[0];
    assert!(db_node.children.iter().any(|c| c.name == "customers"));

    // Test get_object_ddl_impl
    let ddl = get_object_ddl_impl(
        &store,
        &session_mgr,
        "file-db-schema",
        None,
        "customers",
        "table",
    )
    .await
    .unwrap();
    assert!(ddl.contains("CREATE TABLE customers"));

    // tab-tx can still rollback cleanly
    rollback_transaction_impl(&session_mgr, "tab-tx")
        .await
        .unwrap();
    close_session_impl(&session_mgr, "tab-tx").await.unwrap();
}

#[tokio::test]
async fn test_schema_tree_caches_dedicated_metadata_session_instead_of_reusing_tab_session() {
    let dir = tempdir().expect("create temp dir");
    let primary_db_path = dir.path().join("primary_saved.db");
    let other_tab_db_path = dir.path().join("other_tab.db");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    // Seed primary DB with `primary_users` and a second DB file with `tab_only_table`.
    {
        let primary_cfg = ConnectionConfig {
            id: "seed-primary".to_string(),
            name: "Primary".to_string(),
            driver: DatabaseDriver::Sqlite,
            database: primary_db_path.to_str().unwrap().to_string(),
            ..Default::default()
        };
        let conn = SessionManager::create_connection(&primary_cfg, None)
            .await
            .unwrap();
        conn.execute_query("CREATE TABLE primary_users (id INTEGER PRIMARY KEY);")
            .await
            .unwrap();
    }

    let other_cfg = ConnectionConfig {
        id: "conn-tree-isolation".to_string(),
        name: "Other Tab".to_string(),
        driver: DatabaseDriver::Sqlite,
        database: other_tab_db_path.to_str().unwrap().to_string(),
        ..Default::default()
    };
    let tab_conn = SessionManager::create_connection(&other_cfg, None)
        .await
        .unwrap();
    tab_conn
        .execute_query("CREATE TABLE tab_only_table (id INTEGER PRIMARY KEY);")
        .await
        .unwrap();

    // Save the connection pointing at primary_db_path, but open a tab session pointing at other_tab_db_path.
    let saved_cfg = ConnectionConfig {
        id: "conn-tree-isolation".to_string(),
        name: "Saved Tree Connection".to_string(),
        driver: DatabaseDriver::Sqlite,
        database: primary_db_path.to_str().unwrap().to_string(),
        ..Default::default()
    };
    store.save_connection(&saved_cfg, None).unwrap();
    session_mgr
        .open_session("tab-other-db", "conn-tree-isolation", &other_cfg, None)
        .await
        .unwrap();

    assert!(session_mgr
        .get_cached_metadata_session("conn-tree-isolation")
        .await
        .is_none());

    let tree = get_schema_tree_impl(&store, &session_mgr, "conn-tree-isolation")
        .await
        .unwrap();
    assert!(!tree.is_empty());
    let db_node = &tree[0];
    assert!(
        db_node.children.iter().any(|c| c.name == "primary_users"),
        "schema tree must come from saved connection config, not tab session"
    );
    assert!(
        !db_node.children.iter().any(|c| c.name == "tab_only_table"),
        "schema tree must not borrow DB-bound tab session"
    );
    assert!(
        session_mgr
            .get_cached_metadata_session("conn-tree-isolation")
            .await
            .is_some(),
        "get_schema_tree_impl must cache the dedicated metadata session"
    );

    close_session_impl(&session_mgr, "tab-other-db")
        .await
        .unwrap();
}

#[tokio::test]
async fn test_connection_impl_uses_stored_keychain_password_when_none_provided() {
    let dir = tempdir().expect("create temp dir");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);

    let config = ConnectionConfig {
        id: "conn-keychain-lookup-test".to_string(),
        name: "Keychain Lookup Test DB".to_string(),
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

    // Store connection with password in keychain
    store
        .save_connection(&config, Some("secret_keychain_pwd"))
        .expect("save connection with password");
    assert_eq!(
        store
            .get_password(&config.id)
            .expect("retrieve password")
            .as_deref(),
        Some("secret_keychain_pwd")
    );

    // Call test_connection_impl with password: None -> should retrieve stored password from keychain and succeed
    let latency = test_connection_impl(&store, &config, None)
        .await
        .expect("test connection with password: None");
    assert!(latency < 1000);

    // Also verify with password: Some("") (empty string)
    let latency_empty = test_connection_impl(&store, &config, Some(""))
        .await
        .expect("test connection with empty password");
    assert!(latency_empty < 1000);

    // Clean up
    let _ = store.delete_connection(&config.id);
}

#[tokio::test]
async fn test_disconnect_connection_teardown_all_sessions() {
    let dir = tempdir().expect("create temp dir");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    let config1 = ConnectionConfig {
        id: "conn-1".to_string(),
        name: "Conn 1".to_string(),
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
    let config2 = ConnectionConfig {
        id: "conn-2".to_string(),
        name: "Conn 2".to_string(),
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

    store.save_connection(&config1, None).expect("save conn 1");
    store.save_connection(&config2, None).expect("save conn 2");

    // Open two sessions under conn-1 and one session under conn-2
    open_session_impl(&store, &session_mgr, "conn-1", "tab-1a", None)
        .await
        .expect("open 1a");
    open_session_impl(&store, &session_mgr, "conn-1", "tab-1b", None)
        .await
        .expect("open 1b");
    open_session_impl(&store, &session_mgr, "conn-2", "tab-2a", None)
        .await
        .expect("open 2a");

    assert_eq!(session_mgr.active_session_count().await, 3);
    assert!(session_mgr.has_session("tab-1a").await);
    assert!(session_mgr.has_session("tab-1b").await);
    assert!(session_mgr.has_session("tab-2a").await);

    // Disconnect conn-1
    let closed_count = disconnect_connection_impl(&store, &session_mgr, "conn-1")
        .await
        .expect("disconnect conn-1");
    assert_eq!(closed_count, 2);

    // Verify conn-1 sessions are gone, conn-2 session remains
    assert!(!session_mgr.has_session("tab-1a").await);
    assert!(!session_mgr.has_session("tab-1b").await);
    assert!(session_mgr.has_session("tab-2a").await);
    assert_eq!(session_mgr.active_session_count().await, 1);
}

#[tokio::test]
async fn test_session_password_in_memory_lifecycle_without_vault() {
    let dir = tempdir().expect("create temp dir");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    let config = ConnectionConfig {
        id: "conn-no-vault".to_string(),
        name: "No Vault Conn".to_string(),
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

    // 1. User saves connection WITHOUT remember password (stored password is None)
    store
        .save_connection(&config, None)
        .expect("save connection without vault password");
    assert_eq!(store.get_password("conn-no-vault").unwrap(), None);

    // 2. User provides password for the in-memory session (RAM only)
    session_mgr
        .set_session_password("conn-no-vault", "temporary_session_secret")
        .await;

    assert_eq!(
        session_mgr
            .get_session_password("conn-no-vault")
            .await
            .as_deref()
            .map(String::as_str),
        Some("temporary_session_secret")
    );
    // Vault on disk remains completely empty
    assert_eq!(store.get_password("conn-no-vault").unwrap(), None);

    // 3. Opening session uses the in-memory RAM password
    open_session_impl(&store, &session_mgr, "conn-no-vault", "tab-ram-1", None)
        .await
        .expect("open session with RAM password");

    assert!(session_mgr.has_session("tab-ram-1").await);

    // 4. Disconnecting clears the in-memory RAM password
    disconnect_connection_impl(&store, &session_mgr, "conn-no-vault")
        .await
        .expect("disconnect");

    assert_eq!(
        session_mgr.get_session_password("conn-no-vault").await,
        None,
        "RAM session password must be cleared on disconnect"
    );
}

#[tokio::test]
async fn test_open_session_idempotent() {
    let dir = tempdir().expect("create temp dir");
    let store_file = dir.path().join("connections.json");
    let store = ConnectionStore::new(&store_file);
    let session_mgr = SessionManager::new();

    let config = ConnectionConfig {
        id: "conn-idem".to_string(),
        name: "Idempotent SQLite".to_string(),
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
    save_connection_impl(&store, &config, None).expect("save connection config");

    // First call opens session
    open_session_impl(&store, &session_mgr, "conn-idem", "tab-idem", None)
        .await
        .expect("open session tab-idem first time");
    assert!(session_mgr.has_session("tab-idem").await);
    assert_eq!(session_mgr.active_session_count().await, 1);

    // Second call should return Ok(()) immediately without error
    open_session_impl(&store, &session_mgr, "conn-idem", "tab-idem", None)
        .await
        .expect("open session tab-idem second time (idempotent)");
    assert_eq!(session_mgr.active_session_count().await, 1);
}

#[tokio::test]
async fn test_execute_query_with_row_and_byte_cap_triggers_cancel() {
    use crate::drivers::{Chunk, DatabaseConnection, SchemaNode, StreamOutcome};
    use crate::models::{ColumnMeta, QueryResult};
    use async_trait::async_trait;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    struct MockStreamConn {
        cancel_called: Arc<AtomicBool>,
        payload_size: usize,
        total_rows: usize,
    }

    #[async_trait]
    impl DatabaseConnection for MockStreamConn {
        async fn test_connection(&self) -> Result<u64, crate::error::AppError> {
            Ok(1)
        }
        async fn execute_query(&self, _sql: &str) -> Result<QueryResult, crate::error::AppError> {
            Ok(QueryResult::empty())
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
        ) -> Result<QueryResult, crate::error::AppError> {
            Ok(QueryResult::empty())
        }
        async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, crate::error::AppError> {
            Ok(vec![])
        }
        async fn commit(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn cancel(&self) -> Result<(), crate::error::AppError> {
            self.cancel_called.store(true, Ordering::SeqCst);
            Ok(())
        }
        async fn stream_query(
            &self,
            _sql: &str,
            _chunk_rows: usize,
            tx: tokio::sync::mpsc::Sender<Chunk>,
        ) -> Result<StreamOutcome, crate::error::AppError> {
            let cols = Arc::new(vec![
                ColumnMeta::new("id", "INTEGER", false),
                ColumnMeta::new("data", "TEXT", false),
            ]);
            let mut sent = 0u64;
            for chunk_start in (0..self.total_rows).step_by(50) {
                let chunk_end = (chunk_start + 50).min(self.total_rows);
                let rows = (chunk_start..chunk_end)
                    .map(|i| {
                        vec![
                            CellValue::Integer(i as i64),
                            CellValue::Text("x".repeat(self.payload_size)),
                        ]
                    })
                    .collect::<Vec<_>>();
                let count = rows.len() as u64;
                if tx
                    .send(Chunk {
                        columns: cols.clone(),
                        rows,
                    })
                    .await
                    .is_err()
                {
                    return Ok(StreamOutcome {
                        rows_sent: sent,
                        stopped_early: true,
                    });
                }
                sent += count;
            }
            Ok(StreamOutcome {
                rows_sent: sent,
                stopped_early: false,
            })
        }
    }

    // 1. Row cap test
    let cancel_row = Arc::new(AtomicBool::new(false));
    let conn_row = MockStreamConn {
        cancel_called: cancel_row.clone(),
        payload_size: 10,
        total_rows: 1000,
    };
    let res_row =
        execute_query_with_cap(&conn_row, "SELECT * FROM big_table", 120, 64 * 1024 * 1024)
            .await
            .expect("row cap query");
    assert_eq!(res_row.rows.len(), 120);
    assert_eq!(res_row.truncated, Some(true));
    assert_eq!(
        res_row.truncation_reason,
        Some(crate::models::TruncationReason::RowCapReached)
    );
    assert!(
        cancel_row.load(Ordering::SeqCst),
        "cancel() must be called when stream stopped early on receiver drop"
    );

    // 2. Byte cap test
    let cancel_byte = Arc::new(AtomicBool::new(false));
    let conn_byte = MockStreamConn {
        cancel_called: cancel_byte.clone(),
        payload_size: 1024,
        total_rows: 100,
    };
    let res_byte = execute_query_with_cap(&conn_byte, "SELECT * FROM blob_table", 10_000, 3000)
        .await
        .expect("byte cap query");
    assert_eq!(res_byte.truncated, Some(true));
    assert_eq!(
        res_byte.truncation_reason,
        Some(crate::models::TruncationReason::ByteCapReached)
    );
    assert!(res_byte.rows.len() <= 3);
    assert!(
        !cancel_byte.load(Ordering::SeqCst),
        "cancel() should not be called when stream exits cleanly on receiver drop"
    );
}

#[tokio::test]
async fn test_keyset_pagination_and_exact_count_sqlite() {
    let dir = tempdir().expect("tempdir");
    let db_path = dir.path().join("keyset_test.db");
    let store = ConnectionStore::new(dir.path().join("connections.json"));
    let session_mgr = SessionManager::new();

    let config = ConnectionConfig {
        id: "conn-ks".to_string(),
        name: "Keyset SQLite".to_string(),
        driver: DatabaseDriver::Sqlite,
        host: None,
        port: None,
        database: db_path.to_string_lossy().to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };
    save_connection_impl(&store, &config, None).expect("save config");
    open_session_impl(&store, &session_mgr, "conn-ks", "tab-ks", None)
        .await
        .expect("open session");

    execute_query_impl(
        &session_mgr,
        "tab-ks",
        "CREATE TABLE items (grp TEXT, id INTEGER, label TEXT, PRIMARY KEY (grp, id));",
    )
    .await
    .expect("create table");

    for i in 1..=12 {
        let grp = if i <= 6 { "A" } else { "B" };
        execute_query_impl(
            &session_mgr,
            "tab-ks",
            &format!(
                "INSERT INTO items (grp, id, label) VALUES ('{}', {}, 'item-{}');",
                grp, i, i
            ),
        )
        .await
        .expect("insert");
    }

    // 1. Exact count
    let exact = count_table_rows_impl(&session_mgr, "tab-ks", None, "items", None, Some("sqlite"))
        .await
        .expect("count_table_rows");
    assert_eq!(exact, 12);

    // 2. Keyset page 1 (limit 5)
    let key_cols = vec!["grp".to_string(), "id".to_string()];
    let p1 = fetch_table_data_keyset_impl(
        &session_mgr,
        "tab-ks",
        KeysetTableQueryParams {
            schema: None,
            table: "items",
            limit: 5,
            filter: None,
            key_columns: key_cols.clone(),
            cursor_values: None,
            direction: Some("next"),
            sort_dir: Some("ASC"),
            driver: Some("sqlite"),
        },
    )
    .await
    .expect("page 1");
    assert_eq!(p1.rows.len(), 5);
    assert_eq!(p1.has_more, Some(true));
    assert_eq!(p1.columns[0].is_primary_key, Some(true));
    assert_eq!(p1.columns[1].is_primary_key, Some(true));
    assert_ne!(p1.columns[2].is_primary_key, Some(true));
    assert_eq!(p1.rows[0][1], CellValue::Integer(1));
    assert_eq!(p1.rows[4][1], CellValue::Integer(5));

    // 3. Keyset page 2 (next)
    let p2 = fetch_table_data_keyset_impl(
        &session_mgr,
        "tab-ks",
        KeysetTableQueryParams {
            schema: None,
            table: "items",
            limit: 5,
            filter: None,
            key_columns: key_cols.clone(),
            cursor_values: p1.next_cursor.clone(),
            direction: Some("next"),
            sort_dir: Some("ASC"),
            driver: Some("sqlite"),
        },
    )
    .await
    .expect("page 2");
    assert_eq!(p2.rows.len(), 5);
    assert_eq!(p2.has_more, Some(true));
    assert_eq!(p2.rows[0][1], CellValue::Integer(6));
    assert_eq!(p2.rows[4][1], CellValue::Integer(10));

    // 4. Keyset prev from page 2's first row -> should return rows 1..5 in ASC order
    let p2_first_cursor = vec![p2.rows[0][0].clone(), p2.rows[0][1].clone()];
    let p1_back = fetch_table_data_keyset_impl(
        &session_mgr,
        "tab-ks",
        KeysetTableQueryParams {
            schema: None,
            table: "items",
            limit: 5,
            filter: None,
            key_columns: key_cols,
            cursor_values: Some(p2_first_cursor),
            direction: Some("prev"),
            sort_dir: Some("ASC"),
            driver: Some("sqlite"),
        },
    )
    .await
    .expect("prev to page 1");
    assert_eq!(p1_back.rows.len(), 5);
    assert_eq!(p1_back.has_more, Some(true));
    assert_eq!(p1_back.columns[0].is_primary_key, Some(true));
    assert_eq!(p1_back.columns[1].is_primary_key, Some(true));
    assert_eq!(p1_back.rows[0][1], CellValue::Integer(1));
    assert_eq!(p1_back.rows[4][1], CellValue::Integer(5));

    // 5. Fallback when key_columns is empty
    let fallback = fetch_table_data_keyset_impl(
        &session_mgr,
        "tab-ks",
        KeysetTableQueryParams {
            schema: None,
            table: "items",
            limit: 4,
            filter: None,
            key_columns: vec![],
            cursor_values: None,
            direction: None,
            sort_dir: None,
            driver: Some("sqlite"),
        },
    )
    .await
    .expect("fallback");
    assert_eq!(fallback.rows.len(), 4);
}

#[test]
fn test_is_streaming_read_query_blocks_cte_writes_and_multistatements() {
    use crate::drivers::SqlDialect;

    // Safe single-statement read queries (including nested comments)
    assert!(is_streaming_read_query(
        "SELECT * FROM users;",
        Some(SqlDialect::Postgres)
    ));
    assert!(is_streaming_read_query(
        "/* outer /* inner */ */ WITH cte AS (SELECT 1) SELECT * FROM cte;",
        Some(SqlDialect::Postgres)
    ));

    // Unsafe / state-mutating queries MUST NOT use streaming read fast-path
    assert!(!is_streaming_read_query(
        "WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d;",
        Some(SqlDialect::Postgres)
    ));
    assert!(!is_streaming_read_query(
        "SELECT 1; BEGIN;",
        Some(SqlDialect::Postgres)
    ));
    assert!(!is_streaming_read_query(
        "SELECT 1; USE other_db;",
        Some(SqlDialect::Mysql)
    ));
    assert!(!is_streaming_read_query(
        "SELECT * INTO backup_users FROM users;",
        Some(SqlDialect::Postgres)
    ));
}

#[tokio::test]
async fn test_duplicate_connection_clones_config_and_vault_credentials() {
    let temp = tempfile::tempdir().unwrap();
    let store = ConnectionStore::new(temp.path().join("connections.json"));
    let session_mgr = SessionManager::new();

    let source = ConnectionConfig {
        id: "conn-src".to_string(),
        name: "POS V2".to_string(),
        driver: DatabaseDriver::Postgres,
        host: Some("db.example.com".to_string()),
        port: Some(5432),
        database: "postgres".to_string(),
        user: Some("postgres".to_string()),
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: None,
        ..Default::default()
    };

    store
        .save_connection(&source, Some("db-secret"))
        .expect("save source");

    let dup = duplicate_connection_impl(&store, &session_mgr, "conn-src", None)
        .await
        .expect("duplicate connection");
    assert_ne!(dup.id, "conn-src");
    assert_eq!(dup.name, "POS V2 (Copy)");
    assert_eq!(dup.database, "postgres");
    assert_eq!(
        store.get_password(&dup.id).unwrap().as_deref(),
        Some("db-secret")
    );

    let custom =
        duplicate_connection_impl(&store, &session_mgr, "conn-src", Some("POS V2 (employees)"))
            .await
            .expect("duplicate with custom name");
    assert_eq!(custom.name, "POS V2 (employees)");
}

#[tokio::test]
async fn test_session_manager_db_metadata_sessions_cached_and_evicted_per_connection() {
    use crate::drivers::SqliteConnection;
    use std::sync::Arc;

    let session_mgr = SessionManager::new();
    let conn1 = Arc::new(SqliteConnection::open_in_memory().unwrap());
    let conn2 = Arc::new(SqliteConnection::open_in_memory().unwrap());

    session_mgr
        .cache_db_metadata_session("pg-1", "postgres", conn1)
        .await;
    session_mgr
        .cache_db_metadata_session("pg-1", "employees", conn2)
        .await;

    assert!(session_mgr
        .get_db_metadata_session("pg-1", "postgres")
        .await
        .is_some());
    assert!(session_mgr
        .get_db_metadata_session("pg-1", "employees")
        .await
        .is_some());

    session_mgr.evict_metadata_session("pg-1").await;
    assert!(session_mgr
        .get_db_metadata_session("pg-1", "postgres")
        .await
        .is_none());
    assert!(session_mgr
        .get_db_metadata_session("pg-1", "employees")
        .await
        .is_none());
}

#[test]
fn test_enforce_query_result_cap_row_and_byte_limits() {
    use crate::models::{CellValue, ColumnMeta, QueryResult, TruncationReason};

    let cols = vec![ColumnMeta {
        name: "val".to_string(),
        data_type: "TEXT".to_string(),
        is_primary_key: Some(false),
        nullable: true,
        is_auto_increment: Some(false),
    }];

    // Row cap enforcement
    let rows: Vec<Vec<CellValue>> = (0..10)
        .map(|i| vec![CellValue::Text(format!("row-{}", i))])
        .collect();
    let mut qr = QueryResult::new(cols.clone(), rows, 5, None);
    enforce_query_result_cap(&mut qr, 4, 1024 * 1024);
    assert_eq!(qr.rows.len(), 4);
    assert_eq!(qr.truncated, Some(true));
    assert_eq!(qr.truncation_reason, Some(TruncationReason::RowCapReached));

    // Byte cap enforcement (always preserves at least 1 row)
    let big_rows = vec![
        vec![CellValue::Text("a".repeat(500))],
        vec![CellValue::Text("b".repeat(500))],
        vec![CellValue::Text("c".repeat(500))],
    ];
    let mut qr_bytes = QueryResult::new(cols, big_rows, 5, None);
    enforce_query_result_cap(&mut qr_bytes, 100, 600);
    assert_eq!(qr_bytes.rows.len(), 1);
    assert_eq!(qr_bytes.truncated, Some(true));
    assert_eq!(
        qr_bytes.truncation_reason,
        Some(TruncationReason::ByteCapReached)
    );
}

#[tokio::test]
async fn test_execute_query_with_max_rows_caps_streaming_and_non_streaming() {
    let dir = tempdir().expect("tempdir");
    let db_path = dir.path().join("max_rows_test.db");
    let store = ConnectionStore::new(dir.path().join("connections.json"));
    let session_mgr = SessionManager::new();

    let config = ConnectionConfig {
        id: "conn-cap".to_string(),
        name: "Cap Test".to_string(),
        driver: DatabaseDriver::Sqlite,
        host: None,
        port: None,
        database: db_path.to_string_lossy().to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: Some(false),
        ..Default::default()
    };
    store.save_connection(&config, None).expect("save");
    open_session_impl(&store, &session_mgr, "conn-cap", "tab-cap", None)
        .await
        .expect("open session");

    execute_query_impl(
        &session_mgr,
        "tab-cap",
        "CREATE TABLE nums (n INTEGER PRIMARY KEY);",
    )
    .await
    .expect("create table");
    execute_query_impl(
        &session_mgr,
        "tab-cap",
        "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 20) INSERT INTO nums SELECT x FROM cnt;",
    )
    .await
    .expect("insert 20 rows");

    // Streaming read with max_rows = Some(5)
    let res = execute_query_with_options(
        &session_mgr,
        "tab-cap",
        "SELECT n FROM nums ORDER BY n;",
        Some(5),
    )
    .await
    .expect("streaming capped query");
    assert_eq!(res.rows.len(), 5);
    assert_eq!(res.truncated, Some(true));

    // Non-streaming path (multi-statement) with max_rows = Some(3)
    let multi_res = execute_query_with_options(
        &session_mgr,
        "tab-cap",
        "SELECT 1; SELECT n FROM nums ORDER BY n;",
        Some(3),
    )
    .await
    .expect("non-streaming capped query");
    assert!(multi_res.rows.len() <= 3);
}

#[tokio::test]
async fn test_count_table_rows_prefers_cached_metadata_session() {
    use crate::{DatabaseConnection, QueryResult, SchemaNode};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    struct CountingConn {
        count_calls: Arc<AtomicUsize>,
        fixed_count: i64,
    }

    #[async_trait::async_trait]
    impl DatabaseConnection for CountingConn {
        fn driver_type(&self) -> Option<DatabaseDriver> {
            Some(DatabaseDriver::Sqlite)
        }
        async fn execute_query(&self, _sql: &str) -> Result<QueryResult, crate::error::AppError> {
            self.count_calls.fetch_add(1, Ordering::SeqCst);
            Ok(QueryResult::new(
                vec![],
                vec![vec![crate::models::CellValue::Integer(self.fixed_count)]],
                1,
                None,
            ))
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
        ) -> Result<QueryResult, crate::error::AppError> {
            unreachable!()
        }
        async fn test_connection(&self) -> Result<u64, crate::error::AppError> {
            Ok(0)
        }
        async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, crate::error::AppError> {
            unreachable!()
        }
        async fn get_object_ddl(
            &self,
            _schema: Option<&str>,
            _object_type: &str,
            _object_name: &str,
        ) -> Result<String, crate::error::AppError> {
            unreachable!()
        }
        async fn cancel(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn set_autocommit(&self, _enabled: bool) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn commit(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
    }

    let session_mgr = SessionManager::new();
    let tab_calls = Arc::new(AtomicUsize::new(0));
    let meta_calls = Arc::new(AtomicUsize::new(0));

    let tab_conn: Arc<dyn DatabaseConnection> = Arc::new(CountingConn {
        count_calls: tab_calls.clone(),
        fixed_count: 10,
    });
    let meta_conn: Arc<dyn DatabaseConnection> = Arc::new(CountingConn {
        count_calls: meta_calls.clone(),
        fixed_count: 42,
    });

    session_mgr
        .register_session(
            "tab-meta-cnt".to_string(),
            "conn-meta-cnt".to_string(),
            tab_conn,
        )
        .await;
    session_mgr
        .cache_metadata_session("conn-meta-cnt", meta_conn)
        .await;

    let count = count_table_rows_impl(
        &session_mgr,
        "tab-meta-cnt",
        None,
        "items",
        None,
        Some("sqlite"),
    )
    .await
    .expect("count_table_rows");
    assert_eq!(count, 42);
    assert_eq!(meta_calls.load(Ordering::SeqCst), 1);
    assert_eq!(tab_calls.load(Ordering::SeqCst), 0);
}
