use datacore_lib::drivers::mssql::MssqlConnection;
use datacore_lib::drivers::mysql::MySqlConnection;
use datacore_lib::drivers::postgres::PostgresConnection;
use datacore_lib::drivers::traits::{Chunk, DatabaseConnection, SchemaNodeType};
use datacore_lib::models::connection::{ConnectionConfig, DatabaseDriver};
use datacore_lib::models::query::CellValue;

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

fn resolve_required_env(
    var: &str,
    test_name: &str,
    val: Option<String>,
    require_real_db: bool,
) -> Result<Option<String>, String> {
    match val {
        Some(v) if !v.trim().is_empty() => Ok(Some(v)),
        _ if require_real_db => Err(format!(
            "Required env var {} is not set for {} (DATACORE_REQUIRE_REAL_DB is set)",
            var, test_name
        )),
        _ => Ok(None),
    }
}

fn require_env_or_skip(var: &str, test_name: &str) -> Option<String> {
    let require_real_db = std::env::var("DATACORE_REQUIRE_REAL_DB").is_ok();
    match resolve_required_env(var, test_name, std::env::var(var).ok(), require_real_db) {
        Ok(Some(val)) => Some(val),
        Ok(None) => {
            eprintln!("Skipping {} ({} not set)", test_name, var);
            None
        }
        Err(msg) => panic!("{}", msg),
    }
}

#[test]
fn resolve_required_env_gates_only_on_require_real_db() {
    assert_eq!(
        resolve_required_env("DATACORE_TEST_PG_HOST", "pg", None, false),
        Ok(None)
    );
    assert_eq!(
        resolve_required_env("DATACORE_TEST_PG_HOST", "pg", Some("   ".into()), false),
        Ok(None)
    );
    assert!(resolve_required_env("DATACORE_TEST_PG_HOST", "pg", None, true).is_err());
    assert!(resolve_required_env("DATACORE_TEST_PG_HOST", "pg", Some(" ".into()), true).is_err());
    assert_eq!(
        resolve_required_env(
            "DATACORE_TEST_PG_HOST",
            "pg",
            Some("127.0.0.1".into()),
            true
        ),
        Ok(Some("127.0.0.1".into()))
    );
    assert_eq!(
        resolve_required_env(
            "DATACORE_TEST_PG_HOST",
            "pg",
            Some("127.0.0.1".into()),
            false
        ),
        Ok(Some("127.0.0.1".into()))
    );
}

#[tokio::test]
async fn real_postgres_crud_transactions_schema_and_readonly() {
    let Some(host) = require_env_or_skip("DATACORE_TEST_PG_HOST", "real_postgres test") else {
        return;
    };
    let port: u16 = env_or("DATACORE_TEST_PG_PORT", "5432")
        .parse()
        .unwrap_or(5432);
    let database = env_or("DATACORE_TEST_PG_DB", "datacore_test");
    let user = env_or("DATACORE_TEST_PG_USER", "postgres");
    let password = env_or("DATACORE_TEST_PG_PASSWORD", "postgres");

    let config = ConnectionConfig {
        id: "ci-pg".into(),
        name: "CI Postgres".into(),
        driver: DatabaseDriver::Postgres,
        host: Some(host.clone()),
        port: Some(port),
        database: database.clone(),
        user: Some(user.clone()),
        ssl_mode: Some("disable".into()),
        read_only: Some(false),
        ..Default::default()
    };

    let conn = PostgresConnection::connect(&config, Some(&password))
        .await
        .expect("connect to real PostgreSQL");
    assert!(conn.test_connection().await.is_ok());

    conn.execute_query("DROP TABLE IF EXISTS ci_pg_items;")
        .await
        .expect("drop if exists");
    conn.execute_query(
        "CREATE TABLE ci_pg_items (id SERIAL PRIMARY KEY, title TEXT NOT NULL, note TEXT);",
    )
    .await
    .expect("create table");

    conn.execute_query(
        "INSERT INTO ci_pg_items (title, note) VALUES ('สวัสดี PG 🚀', NULL), ('row2', 'ok');",
    )
    .await
    .expect("insert rows");

    let page = conn
        .fetch_table_data(
            Some("public"),
            "ci_pg_items",
            1,
            0,
            None,
            Some("id"),
            Some("ASC"),
        )
        .await
        .expect("fetch_table_data");
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0][1], CellValue::Text("สวัสดี PG 🚀".into()));
    assert_eq!(page.rows[0][2], CellValue::Null);

    // Transaction rollback
    conn.set_autocommit(false).await.expect("autocommit off");
    conn.execute_query("INSERT INTO ci_pg_items (title, note) VALUES ('rolled_back', NULL);")
        .await
        .expect("insert in tx");
    conn.rollback().await.expect("rollback");
    conn.set_autocommit(true).await.expect("autocommit on");

    let count_res = conn
        .execute_query("SELECT COUNT(*) FROM ci_pg_items;")
        .await
        .expect("count");
    assert_eq!(count_res.rows[0][0], CellValue::Integer(2));

    // Schema tree
    let tree = conn.fetch_schema_tree().await.expect("schema tree");
    assert!(!tree.is_empty());

    // Stream query
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(2);
    let (outcome, streamed_rows) = tokio::join!(
        conn.stream_query("SELECT id, title FROM ci_pg_items ORDER BY id;", 1, tx),
        async move {
            let mut total = 0;
            while let Some(c) = rx.recv().await {
                total += c.rows.len();
            }
            total
        }
    );
    assert_eq!(outcome.expect("stream").rows_sent, 2);
    assert_eq!(streamed_rows, 2);

    // Read-only mode
    let ro_cfg = ConnectionConfig {
        query_timeout_seconds: None,
        read_only: Some(true),
        ..config
    };
    let ro_conn = PostgresConnection::connect(&ro_cfg, Some(&password))
        .await
        .expect("connect ro pg");
    assert!(ro_conn
        .execute_query("DELETE FROM ci_pg_items;")
        .await
        .is_err());

    conn.execute_query("DROP TABLE IF EXISTS ci_pg_items;")
        .await
        .ok();
}

#[tokio::test]
async fn real_mysql_crud_transactions_schema_and_readonly() {
    let Some(host) = require_env_or_skip("DATACORE_TEST_MYSQL_HOST", "real_mysql test") else {
        return;
    };
    let port: u16 = env_or("DATACORE_TEST_MYSQL_PORT", "3306")
        .parse()
        .unwrap_or(3306);
    let database = env_or("DATACORE_TEST_MYSQL_DB", "datacore_test");
    let user = env_or("DATACORE_TEST_MYSQL_USER", "root");
    let password = env_or("DATACORE_TEST_MYSQL_PASSWORD", "mysql");

    let config = ConnectionConfig {
        id: "ci-mysql".into(),
        name: "CI MySQL".into(),
        driver: DatabaseDriver::Mysql,
        host: Some(host.clone()),
        port: Some(port),
        database: database.clone(),
        user: Some(user.clone()),
        ssl_mode: Some("disable".into()),
        read_only: Some(false),
        ..Default::default()
    };

    let conn = MySqlConnection::connect(&config, Some(&password))
        .await
        .expect("connect to real MySQL");
    assert!(conn.test_connection().await.is_ok());

    conn.execute_query("DROP TABLE IF EXISTS ci_mysql_items;")
        .await
        .expect("drop if exists");
    conn.execute_query(
        "CREATE TABLE ci_mysql_items (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(255) NOT NULL, note TEXT);",
    )
    .await
    .expect("create table");

    conn.execute_query(
        "INSERT INTO ci_mysql_items (title, note) VALUES ('สวัสดี MySQL 🚀', NULL), ('row2', 'ok');",
    )
    .await
    .expect("insert rows");

    let page = conn
        .fetch_table_data(None, "ci_mysql_items", 1, 0, None, Some("id"), Some("ASC"))
        .await
        .expect("fetch_table_data");
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0][1], CellValue::Text("สวัสดี MySQL 🚀".into()));
    assert_eq!(page.rows[0][2], CellValue::Null);

    // Transaction rollback
    conn.set_autocommit(false).await.expect("autocommit off");
    conn.execute_query("INSERT INTO ci_mysql_items (title, note) VALUES ('rolled_back', NULL);")
        .await
        .expect("insert in tx");
    conn.rollback().await.expect("rollback");
    conn.set_autocommit(true).await.expect("autocommit on");

    let count_res = conn
        .execute_query("SELECT COUNT(*) FROM ci_mysql_items;")
        .await
        .expect("count");
    assert_eq!(count_res.rows[0][0], CellValue::Integer(2));

    let tree = conn.fetch_schema_tree().await.expect("schema tree");
    assert!(!tree.is_empty());

    let ro_cfg = ConnectionConfig {
        query_timeout_seconds: None,
        read_only: Some(true),
        ..config
    };
    let ro_conn = MySqlConnection::connect(&ro_cfg, Some(&password))
        .await
        .expect("connect ro mysql");
    assert!(ro_conn
        .execute_query("DELETE FROM ci_mysql_items;")
        .await
        .is_err());

    conn.execute_query("DROP TABLE IF EXISTS ci_mysql_items;")
        .await
        .ok();
}

#[tokio::test]
async fn real_mysql_stored_procedure_and_multi_result() {
    let Some(host) = require_env_or_skip("DATACORE_TEST_MYSQL_HOST", "real_mysql_sp test") else {
        return;
    };
    let port: u16 = env_or("DATACORE_TEST_MYSQL_PORT", "3306")
        .parse()
        .unwrap_or(3306);
    let database = env_or("DATACORE_TEST_MYSQL_DB", "datacore_test");
    let user = env_or("DATACORE_TEST_MYSQL_USER", "root");
    let password = env_or("DATACORE_TEST_MYSQL_PASSWORD", "datacore_test");

    let config = ConnectionConfig {
        id: "ci-mysql-sp".into(),
        name: "CI MySQL SP".into(),
        driver: DatabaseDriver::Mysql,
        host: Some(host),
        port: Some(port),
        database: database.clone(),
        user: Some(user),
        ssl_mode: Some("disabled".into()),
        read_only: Some(false),
        ..Default::default()
    };

    let conn = MySqlConnection::connect(&config, Some(&password))
        .await
        .expect("connect to real MySQL");

    conn.execute_query("DROP PROCEDURE IF EXISTS dc_test_sp_multi_result;")
        .await
        .expect("drop old test sp");

    conn.execute_query(
        "CREATE PROCEDURE dc_test_sp_multi_result(IN p_val INT, OUT p_doubled INT) \
         BEGIN \
           SET p_doubled = p_val * 2; \
           SELECT p_val AS input_val; \
           SELECT p_doubled AS doubled_val, 'ok' AS status; \
         END",
    )
    .await
    .expect("create test sp");

    let params = conn
        .get_routine_parameters(
            Some(&database),
            "dc_test_sp_multi_result",
            "procedure",
            None,
        )
        .await
        .expect("get_routine_parameters");
    assert_eq!(params.len(), 2);
    assert_eq!(params[0].name, "p_val");
    assert_eq!(params[0].mode, "IN");
    assert_eq!(params[1].name, "p_doubled");
    assert_eq!(params[1].mode, "OUT");

    let ddl = conn
        .get_object_ddl(Some(&database), "dc_test_sp_multi_result", "procedure")
        .await
        .expect("get_object_ddl for procedure");
    assert!(ddl.contains("dc_test_sp_multi_result"));

    let call_res = conn
        .execute_query("SET @out_v = NULL; CALL dc_test_sp_multi_result(21, @out_v); SELECT @out_v AS out_val;")
        .await
        .expect("call multi-result sp");
    assert_eq!(call_res.columns[0].name, "input_val");
    assert_eq!(call_res.rows[0][0], CellValue::Integer(21));
    let extra = call_res.extra_results.expect("extra result sets");
    assert_eq!(extra.len(), 2);
    assert_eq!(extra[0].columns[0].name, "doubled_val");
    assert_eq!(extra[0].rows[0][0], CellValue::Integer(42));
    assert_eq!(extra[1].columns[0].name, "out_val");
    assert_eq!(extra[1].rows[0][0], CellValue::Integer(42));

    conn.execute_query("DROP PROCEDURE IF EXISTS dc_test_sp_multi_result;")
        .await
        .expect("cleanup test sp");
}

#[tokio::test]
async fn real_mssql_crud_transactions_schema_and_readonly() {
    let Some(host) = require_env_or_skip("DATACORE_TEST_MSSQL_HOST", "real_mssql test") else {
        return;
    };
    let port: u16 = env_or("DATACORE_TEST_MSSQL_PORT", "1433")
        .parse()
        .unwrap_or(1433);
    let database = env_or("DATACORE_TEST_MSSQL_DB", "master");
    let user = env_or("DATACORE_TEST_MSSQL_USER", "sa");
    let password = env_or("DATACORE_TEST_MSSQL_PASSWORD", "DataCore_CI_Pass1!");

    let config = ConnectionConfig {
        id: "ci-mssql".into(),
        name: "CI MSSQL".into(),
        driver: DatabaseDriver::Mssql,
        host: Some(host.clone()),
        port: Some(port),
        database: database.clone(),
        user: Some(user.clone()),
        ssl_mode: Some("disable".into()),
        read_only: Some(false),
        ..Default::default()
    };

    let conn = MssqlConnection::connect(&config, Some(&password))
        .await
        .expect("connect to real MSSQL");
    assert!(conn.test_connection().await.is_ok());

    conn.execute_query(
        "IF OBJECT_ID('dbo.ci_mssql_items', 'U') IS NOT NULL DROP TABLE dbo.ci_mssql_items;",
    )
    .await
    .expect("drop if exists");
    conn.execute_query(
        "CREATE TABLE dbo.ci_mssql_items (id INT IDENTITY(1,1) PRIMARY KEY, title NVARCHAR(255) NOT NULL, note NVARCHAR(255) NULL);",
    )
    .await
    .expect("create table");

    conn.execute_query(
        "INSERT INTO dbo.ci_mssql_items (title, note) VALUES (N'สวัสดี MSSQL 🚀', NULL), (N'row2', N'ok');",
    )
    .await
    .expect("insert rows");

    let page = conn
        .fetch_table_data(
            Some("dbo"),
            "ci_mssql_items",
            1,
            0,
            None,
            Some("id"),
            Some("ASC"),
        )
        .await
        .expect("fetch_table_data");
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0][1], CellValue::Text("สวัสดี MSSQL 🚀".into()));
    assert_eq!(page.rows[0][2], CellValue::Null);

    // Schema tree includes dbo schema & ci_mssql_items table
    let tree = conn.fetch_schema_tree().await.expect("schema tree");
    assert!(!tree.is_empty());
    let has_table = tree[0].children.iter().any(|s| {
        s.children
            .iter()
            .any(|o| o.name == "ci_mssql_items" && o.node_type == SchemaNodeType::Table)
    });
    assert!(has_table, "Expected ci_mssql_items in MSSQL schema tree");

    // Read-only mode
    let ro_cfg = ConnectionConfig {
        query_timeout_seconds: None,
        read_only: Some(true),
        ..config
    };
    let ro_conn = MssqlConnection::connect(&ro_cfg, Some(&password))
        .await
        .expect("connect ro mssql");
    assert!(ro_conn
        .execute_query("DELETE FROM dbo.ci_mssql_items;")
        .await
        .is_err());

    conn.execute_query(
        "IF OBJECT_ID('dbo.ci_mssql_items', 'U') IS NOT NULL DROP TABLE dbo.ci_mssql_items;",
    )
    .await
    .ok();
}

#[tokio::test]
async fn real_db_legacy_mysql_compat_opt_in() {
    let Ok(host) = std::env::var("DATACORE_TEST_LEGACY_MYSQL_HOST") else {
        eprintln!(
            "Skipping real_db_legacy_mysql_compat_opt_in (DATACORE_TEST_LEGACY_MYSQL_HOST unset)"
        );
        return;
    };
    let port: u16 = std::env::var("DATACORE_TEST_LEGACY_MYSQL_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3306);
    let user = std::env::var("DATACORE_TEST_LEGACY_MYSQL_USER").unwrap_or_else(|_| "root".into());
    let password = std::env::var("DATACORE_TEST_LEGACY_MYSQL_PASS").ok();
    let database = std::env::var("DATACORE_TEST_LEGACY_MYSQL_DB").unwrap_or_default();

    let cfg = ConnectionConfig {
        id: "real-legacy-mysql".to_string(),
        name: "Real Legacy MySQL".to_string(),
        driver: DatabaseDriver::Mysql,
        host: Some(host),
        port: Some(port),
        database,
        user: Some(user),
        ssl_mode: Some("disable".to_string()),
        ..Default::default()
    };

    let conn = MySqlConnection::connect(&cfg, password.as_deref())
        .await
        .expect("connect legacy mysql");
    assert!(conn.server_profile().is_some());
    let tree = conn.fetch_schema_tree().await.expect("fetch schema tree");
    assert!(!tree.is_empty());
}

#[tokio::test]
async fn real_db_legacy_pg_compat_opt_in() {
    let Ok(host) = std::env::var("DATACORE_TEST_LEGACY_PG_HOST") else {
        eprintln!("Skipping real_db_legacy_pg_compat_opt_in (DATACORE_TEST_LEGACY_PG_HOST unset)");
        return;
    };
    let port: u16 = std::env::var("DATACORE_TEST_LEGACY_PG_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(5432);
    let user = std::env::var("DATACORE_TEST_LEGACY_PG_USER").unwrap_or_else(|_| "postgres".into());
    let password = std::env::var("DATACORE_TEST_LEGACY_PG_PASS").ok();
    let database =
        std::env::var("DATACORE_TEST_LEGACY_PG_DB").unwrap_or_else(|_| "postgres".into());

    let cfg = ConnectionConfig {
        id: "real-legacy-pg".to_string(),
        name: "Real Legacy PG".to_string(),
        driver: DatabaseDriver::Postgres,
        host: Some(host),
        port: Some(port),
        database,
        user: Some(user),
        ssl_mode: Some("disable".to_string()),
        ..Default::default()
    };

    let conn = PostgresConnection::connect(&cfg, password.as_deref())
        .await
        .expect("connect legacy pg");
    let profile = conn.server_profile().expect("pg server profile");
    assert!(!profile.version.probe_failed);
    let tree = conn.fetch_schema_tree().await.expect("fetch schema tree");
    assert!(!tree.is_empty());
}
