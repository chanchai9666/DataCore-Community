use super::*;
use crate::drivers::traits::{DatabaseConnection, SchemaNodeType};
use crate::models::connection::{ConnectionConfig, DatabaseDriver};
use crate::models::query::CellValue;

fn create_test_config() -> ConnectionConfig {
    ConnectionConfig {
        id: "test-duckdb".to_string(),
        name: "Test DuckDB".to_string(),
        driver: DatabaseDriver::Duckdb,
        host: None,
        port: None,
        database: ":memory:".to_string(),
        user: None,
        folder: None,
        ssl_mode: None,
        timeout_seconds: None,
        query_timeout_seconds: None,
        auto_reconnect: None,
        read_only: Some(false),
        ..Default::default()
    }
}

#[tokio::test]
async fn test_duckdb_basic_queries() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    // test_connection
    assert!(conn.test_connection().await.is_ok());

    // Create table
    let ddl = "CREATE TABLE items (id INTEGER, name VARCHAR, price DOUBLE);";
    let res = conn
        .execute_query(ddl)
        .await
        .expect("Failed to create table");
    assert_eq!(res.rows_affected, Some(0));

    // Insert records
    let insert = "INSERT INTO items VALUES (1, 'Widget', 19.99), (2, 'Gadget', 49.50);";
    let res = conn.execute_query(insert).await.expect("Failed to insert");
    assert_eq!(res.rows_affected, Some(2));

    // Select query
    let select = "SELECT * FROM items ORDER BY id ASC;";
    let res = conn.execute_query(select).await.expect("Failed to select");
    assert_eq!(res.columns.len(), 3);
    assert_eq!(res.rows.len(), 2);
    assert_eq!(res.rows[0][0], CellValue::Integer(1));
    assert_eq!(res.rows[0][1], CellValue::Text("Widget".to_string()));
    assert_eq!(res.rows[1][0], CellValue::Integer(2));
    assert_eq!(res.rows[1][1], CellValue::Text("Gadget".to_string()));
}

#[tokio::test]
async fn test_duckdb_fetch_table_data_pagination() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    conn.execute_query("CREATE TABLE users (id INT, email VARCHAR);")
        .await
        .unwrap();
    conn.execute_query("INSERT INTO users VALUES (1, 'a@a.com'), (2, 'b@b.com'), (3, 'c@c.com');")
        .await
        .unwrap();

    let page1 = conn
        .fetch_table_data(None, "users", 2, 0, None, Some("id"), Some("ASC"))
        .await
        .unwrap();
    assert_eq!(page1.rows.len(), 2);
    assert_eq!(page1.rows[0][0], CellValue::Integer(1));
    assert_eq!(page1.rows[1][0], CellValue::Integer(2));

    let page2 = conn
        .fetch_table_data(None, "users", 2, 2, None, Some("id"), Some("ASC"))
        .await
        .unwrap();
    assert_eq!(page2.rows.len(), 1);
    assert_eq!(page2.rows[0][0], CellValue::Integer(3));
}

#[tokio::test]
async fn test_duckdb_schema_tree() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    conn.execute_query("CREATE TABLE products (sku VARCHAR, qty INT);")
        .await
        .unwrap();
    conn.execute_query("CREATE VIEW low_stock AS SELECT * FROM products WHERE qty < 5;")
        .await
        .unwrap();

    let tree = conn
        .fetch_schema_tree()
        .await
        .expect("Failed to fetch schema tree");
    assert_eq!(tree.len(), 1);
    let db_node = &tree[0];
    let children = &db_node.children;

    let has_products = children
        .iter()
        .any(|c| c.name == "products" && c.node_type == SchemaNodeType::Table);
    let has_view = children
        .iter()
        .any(|c| c.name == "low_stock" && c.node_type == SchemaNodeType::View);
    assert!(has_products, "Should contain products table");
    assert!(has_view, "Should contain low_stock view");
}

#[tokio::test]
async fn test_duckdb_read_csv_analytical_query() {
    use std::io::Write;
    let mut temp = tempfile::NamedTempFile::new().unwrap();
    writeln!(temp, "city,population\nBangkok,10500000\nChiangMai,127000").unwrap();

    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    let path_str = temp.path().to_str().unwrap();
    let sql = format!(
        "SELECT city, population FROM read_csv_auto('{}') ORDER BY population DESC;",
        path_str
    );
    let res = conn
        .execute_query(&sql)
        .await
        .expect("Failed to query CSV directly");
    assert_eq!(res.rows.len(), 2);
    assert_eq!(res.rows[0][0], CellValue::Text("Bangkok".to_string()));
    assert_eq!(res.rows[0][1], CellValue::Integer(10500000));
}

#[tokio::test]
async fn test_duckdb_read_only_blocks_writes() {
    let mut config = create_test_config();
    config.read_only = Some(true);
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    let select_res = conn.execute_query("SELECT 1 AS ok;").await;
    assert!(select_res.is_ok());

    let create_res = conn.execute_query("CREATE TABLE t (id INT);").await;
    assert!(create_res.is_err());
    assert!(create_res.unwrap_err().to_string().contains("read-only"));

    let comment_insert = conn
        .execute_query("-- comment\nINSERT INTO t VALUES (1);")
        .await;
    assert!(comment_insert.is_err());
}

#[tokio::test]
async fn test_duckdb_stream_query_chunks_and_early_stop() {
    use crate::drivers::Chunk;

    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");
    conn.execute_query("CREATE TABLE duck_stream (id INTEGER, label VARCHAR);")
        .await
        .expect("create table");

    for i in 1..=15 {
        conn.execute_query(&format!(
            "INSERT INTO duck_stream VALUES ({}, 'row_{}');",
            i, i
        ))
        .await
        .expect("insert");
    }

    let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(2);
    let (outcome_res, chunk_sizes) = tokio::join!(
        conn.stream_query("SELECT id, label FROM duck_stream ORDER BY id;", 4, tx),
        async move {
            let mut sizes = Vec::new();
            while let Some(chunk) = rx.recv().await {
                assert_eq!(chunk.columns.len(), 2);
                sizes.push(chunk.rows.len());
            }
            sizes
        }
    );
    let outcome = outcome_res.expect("duckdb stream_query");
    assert_eq!(outcome.rows_sent, 15);
    assert!(!outcome.stopped_early);
    assert_eq!(chunk_sizes, vec![4, 4, 4, 3]);

    // Early stop
    let (tx2, mut rx2) = tokio::sync::mpsc::channel::<Chunk>(1);
    let (outcome_res2, ()) = tokio::join!(
        conn.stream_query("SELECT id FROM duck_stream ORDER BY id;", 4, tx2),
        async move {
            let first = rx2.recv().await.expect("first chunk");
            assert_eq!(first.rows.len(), 4);
            drop(rx2);
        }
    );
    let outcome2 = outcome_res2.expect("duckdb early stop");
    assert!(outcome2.stopped_early);
    assert!(outcome2.rows_sent < 15);
}

#[tokio::test]
async fn test_duckdb_stream_query_respects_read_only() {
    use crate::drivers::Chunk;

    let mut config = create_test_config();
    config.read_only = Some(true);
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    let (tx, _rx) = tokio::sync::mpsc::channel::<Chunk>(2);
    let res = conn
        .stream_query("CREATE TABLE blocked (id INT);", 10, tx)
        .await;
    assert!(res.is_err());
    assert!(res.unwrap_err().to_string().contains("read-only"));
}

#[tokio::test]
async fn test_duckdb_get_object_ddl_for_table_and_view() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");

    conn.execute_query("CREATE TABLE orders (id INT, total DOUBLE);")
        .await
        .unwrap();
    conn.execute_query("CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100;")
        .await
        .unwrap();

    let table_ddl = conn
        .get_object_ddl(None, "orders", "table")
        .await
        .expect("table ddl");
    assert!(table_ddl.to_uppercase().contains("CREATE TABLE"));

    let view_ddl = conn
        .get_object_ddl(None, "big_orders", "view")
        .await
        .expect("view ddl");
    assert!(view_ddl.to_uppercase().contains("CREATE VIEW"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn test_duckdb_concurrent_set_autocommit_and_commit_rollback_no_deadlock() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("Failed to create DuckDB in-memory");
    conn.execute_query("CREATE TABLE stress_duck (id INT);")
        .await
        .expect("create table");

    let run = async {
        let mut handles = Vec::new();
        for worker in 0..4 {
            let c = conn.clone();
            handles.push(tokio::spawn(async move {
                for i in 0..40 {
                    match (worker + i) % 4 {
                        0 => {
                            let _ = c.set_autocommit(i % 2 == 0).await;
                        }
                        1 => {
                            let _ = c.commit().await;
                        }
                        2 => {
                            let _ = c.rollback().await;
                        }
                        _ => {
                            let _ = c.execute_query("SELECT 1;").await;
                        }
                    }
                }
            }));
        }
        for h in handles {
            h.await.expect("worker task panicked");
        }
    };

    tokio::time::timeout(std::time::Duration::from_secs(10), run)
        .await
        .expect("DuckDB concurrent set_autocommit/commit/rollback deadlocked!");
}

#[tokio::test]
async fn test_duckdb_commented_queries_and_extended_select_forms() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("duckdb");

    conn.execute_query("CREATE TABLE metrics (id INT, score DOUBLE);")
        .await
        .unwrap();
    conn.execute_query("INSERT INTO metrics VALUES (1, 10.5), (2, 20.5);")
        .await
        .unwrap();

    // Commented SELECT (-- and nested /* ... */)
    let res = conn
        .execute_query("-- leading line comment\nSELECT 42 AS answer;")
        .await
        .expect("commented SELECT");
    assert_eq!(res.rows.len(), 1);
    assert_eq!(res.rows[0][0], CellValue::Integer(42));

    let res_block = conn
        .execute_query("/* outer /* nested */ comment */ SELECT 'ok' AS status;")
        .await
        .expect("nested block commented SELECT");
    assert_eq!(res_block.rows.len(), 1);
    assert_eq!(res_block.rows[0][0], CellValue::Text("ok".to_string()));

    // VALUES with leading comment
    let res_values = conn
        .execute_query("-- values query\nVALUES (1, 'a'), (2, 'b');")
        .await
        .expect("commented VALUES");
    assert_eq!(res_values.rows.len(), 2);
    assert_eq!(res_values.rows[0][0], CellValue::Integer(1));
    assert_eq!(res_values.rows[1][1], CellValue::Text("b".to_string()));

    // DuckDB FROM-first syntax with comment
    let res_from = conn
        .execute_query("/* from-first */ FROM metrics ORDER BY id;")
        .await
        .expect("commented FROM");
    assert_eq!(res_from.rows.len(), 2);
    assert_eq!(res_from.rows[0][0], CellValue::Integer(1));

    // DuckDB SUMMARIZE with comment
    let res_summarize = conn
        .execute_query("-- stats\nSUMMARIZE metrics;")
        .await
        .expect("commented SUMMARIZE");
    assert!(
        !res_summarize.rows.is_empty(),
        "SUMMARIZE must return summary rows"
    );

    // stream_query also returns rows for commented VALUES/FROM
    let (tx, mut rx) = tokio::sync::mpsc::channel::<crate::drivers::Chunk>(2);
    let (outcome_res, total_rows) = tokio::join!(
        conn.stream_query("-- streamed\nVALUES (10), (20);", 10, tx),
        async move {
            let mut n = 0usize;
            while let Some(chunk) = rx.recv().await {
                n += chunk.rows.len();
            }
            n
        }
    );
    let outcome = outcome_res.expect("stream commented VALUES");
    assert_eq!(outcome.rows_sent, 2);
    assert_eq!(total_rows, 2);
}

#[tokio::test]
async fn test_duckdb_date32_timestamp_time_decimal_and_null_formatting() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("duckdb");

    let res = conn
        .execute_query(
            "SELECT \
                DATE '2024-01-15' AS d_post, \
                DATE '1969-12-31' AS d_pre, \
                TIMESTAMP '2024-01-15 10:30:45' AS ts_sec, \
                TIMESTAMP '2024-01-15 10:30:45.123456' AS ts_us, \
                TIME '08:05:09.25' AS tm, \
                CAST(12345.67 AS DECIMAL(10, 2)) AS dec_val, \
                CAST(NULL AS INTEGER) AS null_int;",
        )
        .await
        .expect("temporal query");

    assert_eq!(res.rows.len(), 1);
    assert_eq!(res.rows[0][0], CellValue::Text("2024-01-15".to_string()));
    assert_eq!(res.rows[0][1], CellValue::Text("1969-12-31".to_string()));
    assert_eq!(
        res.rows[0][2],
        CellValue::Text("2024-01-15T10:30:45".to_string())
    );
    assert_eq!(
        res.rows[0][3],
        CellValue::Text("2024-01-15T10:30:45.123456".to_string())
    );
    assert_eq!(res.rows[0][4], CellValue::Text("08:05:09.25".to_string()));
    assert_eq!(res.rows[0][5], CellValue::Text("12345.67".to_string()));
    assert_eq!(res.rows[0][6], CellValue::Null);
}

#[tokio::test]
async fn test_duckdb_bulk_insert_with_semicolon_in_string_returns_row_count() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("duckdb");

    conn.execute_query("CREATE TABLE notes (id INTEGER, body VARCHAR);")
        .await
        .unwrap();

    let affected = conn
        .execute_bulk_sql("INSERT INTO notes VALUES (1, 'hello; world'), (2, 'a;b;c');")
        .await
        .expect("bulk insert with semicolon inside string");
    assert_eq!(affected, 2);

    let res = conn
        .execute_query("SELECT COUNT(*) FROM notes;")
        .await
        .unwrap();
    assert_eq!(res.rows[0][0], CellValue::Integer(2));
}

#[tokio::test]
async fn test_duckdb_set_autocommit_transactions_and_noop_commit() {
    let config = create_test_config();
    let conn = DuckdbConnection::from_config(&config).expect("duckdb");

    conn.execute_query("CREATE TABLE tx_items (id INTEGER);")
        .await
        .unwrap();

    // Enabling autocommit when not in a transaction should be a clean no-op
    conn.set_autocommit(true)
        .await
        .expect("autocommit true noop");

    // Disable autocommit -> begins transaction, insert, commit via set_autocommit(true)
    conn.set_autocommit(false).await.expect("begin tx");
    conn.execute_query("INSERT INTO tx_items VALUES (42);")
        .await
        .unwrap();
    conn.set_autocommit(true).await.expect("commit tx");

    let res = conn
        .execute_query("SELECT COUNT(*) FROM tx_items;")
        .await
        .unwrap();
    assert_eq!(res.rows[0][0], CellValue::Integer(1));
}
