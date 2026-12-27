use super::*;

#[test]
fn test_resolve_mysql_ssl_mode_defaults_to_required() {
    assert!(matches!(
        resolve_mysql_ssl_mode(None),
        sqlx::mysql::MySqlSslMode::Required
    ));
    assert!(matches!(
        resolve_mysql_ssl_mode(Some("unknown")),
        sqlx::mysql::MySqlSslMode::Required
    ));
    assert!(matches!(
        resolve_mysql_ssl_mode(Some("disable")),
        sqlx::mysql::MySqlSslMode::Disabled
    ));
    assert!(matches!(
        resolve_mysql_ssl_mode(Some("prefer")),
        sqlx::mysql::MySqlSslMode::Preferred
    ));
    assert!(matches!(
        resolve_mysql_ssl_mode(Some("require")),
        sqlx::mysql::MySqlSslMode::Required
    ));
}

#[test]
fn test_mysql_show_create_view_extracts_ddl_not_charset() {
    let view_res = QueryResult::new(
        vec![
            ColumnMeta::new("View", "VARCHAR", false),
            ColumnMeta::new("Create View", "TEXT", false),
            ColumnMeta::new("character_set_client", "VARCHAR", false),
            ColumnMeta::new("collation_connection", "VARCHAR", false),
        ],
        vec![vec![
            CellValue::Text("active_users".to_string()),
            CellValue::Text(
                "CREATE ALGORITHM=UNDEFINED VIEW `active_users` AS select 1".to_string(),
            ),
            CellValue::Text("utf8mb4".to_string()),
            CellValue::Text("utf8mb4_0900_ai_ci".to_string()),
        ]],
        1,
        None,
    );
    let ddl = extract_mysql_show_create_ddl(&view_res, "view").expect("view ddl");
    assert!(
        ddl.starts_with("CREATE"),
        "SHOW CREATE VIEW must return DDL, not charset: {}",
        ddl
    );
    assert_ne!(ddl, "utf8mb4");

    // Positional fallback when column names are absent
    let view_res_no_cols = QueryResult::new(
        vec![],
        vec![vec![
            CellValue::Text("active_users".to_string()),
            CellValue::Text("CREATE VIEW `active_users` AS SELECT 1".to_string()),
            CellValue::Text("utf8mb4".to_string()),
        ]],
        1,
        None,
    );
    assert_eq!(
        extract_mysql_show_create_ddl(&view_res_no_cols, "view").as_deref(),
        Some("CREATE VIEW `active_users` AS SELECT 1")
    );

    // SHOW CREATE PROCEDURE / TRIGGER still extract column 2
    let proc_res = QueryResult::new(
        vec![
            ColumnMeta::new("Procedure", "VARCHAR", false),
            ColumnMeta::new("sql_mode", "VARCHAR", false),
            ColumnMeta::new("Create Procedure", "TEXT", false),
            ColumnMeta::new("character_set_client", "VARCHAR", false),
        ],
        vec![vec![
            CellValue::Text("my_proc".to_string()),
            CellValue::Text("STRICT_TRANS_TABLES".to_string()),
            CellValue::Text("CREATE PROCEDURE my_proc() BEGIN SELECT 1; END".to_string()),
            CellValue::Text("utf8mb4".to_string()),
        ]],
        1,
        None,
    );
    assert_eq!(
        extract_mysql_show_create_ddl(&proc_res, "procedure").as_deref(),
        Some("CREATE PROCEDURE my_proc() BEGIN SELECT 1; END")
    );
}

#[test]
fn test_mysql_assemble_multi_result_splits_extra_sets() {
    let single = MySqlConnection::assemble_multi_result(
        vec![(
            vec![ColumnMeta::new("id", "INT", false)],
            vec![vec![CellValue::Integer(1)]],
        )],
        12,
        Some(1),
    );
    assert!(single.extra_results.is_none());
    assert_eq!(single.rows.len(), 1);

    let multi = MySqlConnection::assemble_multi_result(
        vec![
            (
                vec![ColumnMeta::new("id", "INT", false)],
                vec![vec![CellValue::Integer(1)]],
            ),
            (
                vec![ColumnMeta::new("total", "BIGINT", false)],
                vec![vec![CellValue::Integer(42)]],
            ),
        ],
        15,
        Some(1),
    );
    assert_eq!(multi.columns[0].name, "id");
    let extra = multi.extra_results.expect("extra_results");
    assert_eq!(extra.len(), 1);
    assert_eq!(extra[0].columns[0].name, "total");
    assert_eq!(extra[0].rows[0][0], CellValue::Integer(42));
}

#[test]
fn test_mysql_unsigned_bigint_and_decimal_decoders() {
    assert_eq!(decode_mysql_unsigned_bigint(0), CellValue::Integer(0));
    assert_eq!(
        decode_mysql_unsigned_bigint(i64::MAX as u64),
        CellValue::Integer(i64::MAX)
    );
    let over_i64 = (i64::MAX as u64) + 1;
    assert_eq!(
        decode_mysql_unsigned_bigint(over_i64),
        CellValue::Text(over_i64.to_string())
    );
    assert_eq!(
        decode_mysql_unsigned_bigint(u64::MAX),
        CellValue::Text(u64::MAX.to_string())
    );

    assert_eq!(
        decode_mysql_decimal_bytes(b"12345678901234567890.987654"),
        Some(CellValue::Text("12345678901234567890.987654".to_string()))
    );
    assert_eq!(
        decode_mysql_decimal_bytes(b"-0.00050"),
        Some(CellValue::Text("-0.00050".to_string()))
    );
    assert_eq!(decode_mysql_decimal_bytes(b""), None);
}

#[test]
fn test_build_mysql_connect_options_handles_optional_database_and_mariadb() {
    let mut cfg = ConnectionConfig {
        id: "maria-1".to_string(),
        name: "Local MariaDB".to_string(),
        driver: crate::models::DatabaseDriver::Mariadb,
        host: Some("127.0.0.1".to_string()),
        port: Some(3306),
        database: String::new(),
        user: Some("root".to_string()),
        ..Default::default()
    };

    let opts_empty = build_mysql_connect_options(&cfg, "127.0.0.1", 3306, Some("pw"), None, None);
    assert_eq!(opts_empty.get_database(), None);
    assert_eq!(opts_empty.get_host(), "127.0.0.1");
    assert_eq!(opts_empty.get_port(), 3306);

    // Whitespace-only database is treated as omitted
    cfg.database = "   ".to_string();
    let opts_ws = build_mysql_connect_options(&cfg, "127.0.0.1", 3306, None, None, None);
    assert_eq!(opts_ws.get_database(), None);

    // Active USE override populates database on reconnect
    let opts_override = build_mysql_connect_options(
        &cfg,
        "127.0.0.1",
        3306,
        None,
        Some("analytics"),
        Some("utf8"),
    );
    assert_eq!(opts_override.get_database(), Some("analytics"));

    // Explicit configured database is preserved
    cfg.driver = crate::models::DatabaseDriver::Mysql;
    cfg.database = "shop_db".to_string();
    let opts_explicit =
        build_mysql_connect_options(&cfg, "127.0.0.1", 3306, None, None, Some("utf8mb4"));
    assert_eq!(opts_explicit.get_database(), Some("shop_db"));
}

#[test]
fn test_parse_mysql_show_full_columns_extracts_meta_and_pk() {
    let res = QueryResult::new(
        vec![
            ColumnMeta::new("Field", "VARCHAR", false),
            ColumnMeta::new("Type", "VARCHAR", false),
            ColumnMeta::new("Collation", "VARCHAR", true),
            ColumnMeta::new("Null", "VARCHAR", false),
            ColumnMeta::new("Key", "VARCHAR", false),
            ColumnMeta::new("Default", "VARCHAR", true),
            ColumnMeta::new("Extra", "VARCHAR", false),
        ],
        vec![
            vec![
                CellValue::Text("id".into()),
                CellValue::Text("int(11)".into()),
                CellValue::Null,
                CellValue::Text("NO".into()),
                CellValue::Text("PRI".into()),
                CellValue::Null,
                CellValue::Text("auto_increment".into()),
            ],
            vec![
                CellValue::Text("email".into()),
                CellValue::Text("varchar(255)".into()),
                CellValue::Text("utf8_general_ci".into()),
                CellValue::Text("YES".into()),
                CellValue::Text("UNI".into()),
                CellValue::Null,
                CellValue::Text("".into()),
            ],
        ],
        1,
        None,
    );
    let parsed = parse_mysql_show_full_columns(&res);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].0.name, "id");
    assert!(!parsed[0].0.nullable);
    assert_eq!(parsed[0].1, (true, true));
    assert_eq!(parsed[1].0.name, "email");
    assert!(parsed[1].0.nullable);
    assert_eq!(parsed[1].1, (false, false));
}

#[test]
fn test_build_mysql_server_schema_tree_groups_databases_and_attaches_schema() {
    let dbs = vec![
        "information_schema".to_string(),
        "mysql".to_string(),
        "shop".to_string(),
        "analytics".to_string(),
    ];
    let tables = vec![
        (
            "shop".to_string(),
            "orders".to_string(),
            "BASE TABLE".to_string(),
        ),
        (
            "shop".to_string(),
            "active_orders".to_string(),
            "VIEW".to_string(),
        ),
        (
            "analytics".to_string(),
            "events".to_string(),
            "BASE TABLE".to_string(),
        ),
    ];
    let routines = vec![(
        "shop".to_string(),
        "calc_total".to_string(),
        "FUNCTION".to_string(),
    )];
    let triggers = vec![(
        "shop".to_string(),
        "trg_orders".to_string(),
        "orders".to_string(),
    )];

    let tree = build_mysql_server_schema_tree(&dbs, &tables, &routines, &triggers);
    assert_eq!(tree.len(), 2);
    assert_eq!(tree[0].name, "analytics");
    assert_eq!(tree[0].node_type, SchemaNodeType::Database);
    assert_eq!(tree[0].children.len(), 1);
    assert_eq!(tree[0].children[0].schema.as_deref(), Some("analytics"));

    assert_eq!(tree[1].name, "shop");
    assert_eq!(tree[1].children.len(), 4);
    assert!(tree[1]
        .children
        .iter()
        .all(|n| n.schema.as_deref() == Some("shop")));

    // Fallback when only system databases exist
    let sys_only = vec!["information_schema".to_string(), "mysql".to_string()];
    let fallback_tree = build_mysql_server_schema_tree(&sys_only, &[], &[], &[]);
    assert_eq!(fallback_tree.len(), 2);
}

#[test]
fn test_build_mysql_show_create_query_qualifies_schema() {
    assert_eq!(
        build_mysql_show_create_query(Some("shop"), "orders", "table"),
        "SHOW CREATE TABLE `shop`.`orders`;"
    );
    assert_eq!(
        build_mysql_show_create_query(None, "orders", "table"),
        "SHOW CREATE TABLE `orders`;"
    );
    assert_eq!(
        build_mysql_show_create_query(Some("   "), "v_users", "view"),
        "SHOW CREATE VIEW `v_users`;"
    );
    assert_eq!(
        build_mysql_show_create_query(Some("shop"), "sp_run", "procedure"),
        "SHOW CREATE PROCEDURE `shop`.`sp_run`;"
    );
}

#[test]
fn test_mysql_auto_reconnect_never_retries_write_dml_ddl_call_do() {
    for sql in [
        "INSERT INTO users (name) VALUES ('alice');",
        "UPDATE users SET name = 'bob' WHERE id = 1;",
        "DELETE FROM users WHERE id = 1;",
        "REPLACE INTO users (id, name) VALUES (1, 'bob');",
        "CREATE TABLE t (id INT);",
        "ALTER TABLE users ADD COLUMN age INT;",
        "DROP TABLE users;",
        "CALL my_proc(1);",
        "DO SLEEP(1);",
    ] {
        assert!(
            !crate::drivers::should_retry_after_disconnect(
                crate::drivers::SqlDialect::Mysql,
                true,
                false,
                true,
                sql
            ),
            "must never retry write/DML/DDL/CALL/DO on disconnect: {}",
            sql
        );
    }

    for read_sql in [
        "SELECT * FROM users WHERE id = 1;",
        "SHOW TABLES;",
        "DESCRIBE users;",
        "EXPLAIN SELECT * FROM users;",
    ] {
        assert!(
            crate::drivers::should_retry_after_disconnect(
                crate::drivers::SqlDialect::Mysql,
                true,
                false,
                true,
                read_sql
            ),
            "read-only query should still retry on disconnect when not in tx: {}",
            read_sql
        );
    }

    assert!(!crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Mysql,
        true,
        true,
        true,
        "SELECT 1;"
    ));
    assert!(!crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Mysql,
        false,
        false,
        true,
        "SELECT 1;"
    ));
    assert!(!crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Mysql,
        true,
        false,
        false,
        "SELECT 1;"
    ));
}

#[test]
fn test_decode_mysql_binary_flagged_cell_prefers_text_and_falls_back_to_bytes() {
    let mut bytes_called = false;
    let text_val = decode_mysql_binary_flagged_cell(Some("shop".to_string()), || {
        bytes_called = true;
        Some(vec![1, 2, 3])
    });
    assert_eq!(text_val, CellValue::Text("shop".to_string()));
    assert!(!bytes_called);

    let raw_bytes = vec![0xde, 0xad, 0xbe, 0xef];
    let bytes_val = decode_mysql_binary_flagged_cell(None, || Some(raw_bytes.clone()));
    assert_eq!(
        bytes_val,
        CellValue::Bytes(base64::engine::general_purpose::STANDARD.encode(&raw_bytes))
    );

    let null_val = decode_mysql_binary_flagged_cell(None, || None);
    assert_eq!(null_val, CellValue::Null);
}

#[test]
fn test_build_mysql_routine_parameters_sql() {
    let sql = build_mysql_routine_parameters_sql(Some("employess"), "get_emp", "procedure");
    assert!(sql.contains("SPECIFIC_SCHEMA = 'employess'"));
    assert!(sql.contains("SPECIFIC_NAME = 'get_emp'"));
    assert!(sql.contains("ROUTINE_TYPE = 'PROCEDURE'"));
    assert!(sql.contains("ORDINAL_POSITION > 0"));

    let fallback = build_mysql_routine_parameters_sql(None, "o'reilly", "function");
    assert!(fallback.contains("SPECIFIC_SCHEMA = DATABASE()"));
    assert!(fallback.contains("SPECIFIC_NAME = 'o''reilly'"));
    assert!(fallback.contains("ROUTINE_TYPE = 'FUNCTION'"));
}
