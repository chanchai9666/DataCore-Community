use super::*;

#[test]
fn test_should_trust_mssql_cert_respects_ssl_mode() {
    // Default and require modes validate certificates (fail closed)
    assert!(!should_trust_mssql_cert(None));
    assert!(!should_trust_mssql_cert(Some("require")));
    assert!(!should_trust_mssql_cert(Some("REQUIRE")));
    assert!(!should_trust_mssql_cert(Some("unknown")));

    // Explicit opt-out modes trust server certificate
    assert!(should_trust_mssql_cert(Some("disable")));
    assert!(should_trust_mssql_cert(Some("disabled")));
    assert!(should_trust_mssql_cert(Some("allow")));
    assert!(should_trust_mssql_cert(Some("prefer")));
}

#[test]
fn test_is_write_sql_detection() {
    assert!(is_write_sql_for_dialect(
        "INSERT INTO users VALUES (1)",
        SqlDialect::Mssql
    ));
    assert!(is_write_sql_for_dialect(
        "/* c */ UPDATE users SET a = 1",
        SqlDialect::Mssql
    ));
    assert!(is_write_sql_for_dialect(
        "-- line\nDELETE FROM users",
        SqlDialect::Mssql
    ));
    assert!(!is_write_sql_for_dialect(
        "SELECT * FROM users",
        SqlDialect::Mssql
    ));
    assert!(!is_write_sql_for_dialect(
        "-- INSERT\nSELECT 1",
        SqlDialect::Mssql
    ));
}

#[test]
fn test_build_mssql_object_ref_escapes_brackets_and_preserves_quotes() {
    assert_eq!(build_mssql_object_ref(None, "users"), "[dbo].[users]");
    assert_eq!(
        build_mssql_object_ref(Some("my]schema'test"), "my]table'name"),
        "[my]]schema'test].[my]]table'name]"
    );
    assert_eq!(
        build_mssql_object_ref(Some("sales.dbo"), "orders"),
        "[sales].[dbo].[orders]"
    );
    assert_eq!(parse_mssql_schema_qualifier(None), (None, "dbo"));
    assert_eq!(parse_mssql_schema_qualifier(Some("  ")), (None, "dbo"));
    assert_eq!(parse_mssql_schema_qualifier(Some("app")), (None, "app"));
    assert_eq!(
        parse_mssql_schema_qualifier(Some("sales.app")),
        (Some("sales"), "app")
    );
}

#[test]
fn test_build_mssql_config_omits_empty_database() {
    let mut config = ConnectionConfig {
        id: "mssql-empty".to_string(),
        name: "MSSQL Server".to_string(),
        driver: crate::models::DatabaseDriver::Mssql,
        host: Some("127.0.0.1".to_string()),
        port: Some(1433),
        database: String::new(),
        user: Some("sa".to_string()),
        ssl_mode: Some("disable".to_string()),
        ..Default::default()
    };

    let t_empty = build_mssql_config(&config, "127.0.0.1", 1433, Some("pw"), None);
    let debug_empty = format!("{:?}", t_empty);
    assert!(
        debug_empty.contains("database: None"),
        "Empty MSSQL database must remain None in tiberius::Config, got: {}",
        debug_empty
    );

    let t_override = build_mssql_config(&config, "127.0.0.1", 1433, Some("pw"), Some("Sales"));
    let debug_override = format!("{:?}", t_override);
    assert!(
        debug_override.contains("Some(\"Sales\")"),
        "USE override must set database in tiberius::Config, got: {}",
        debug_override
    );

    config.database = "Inventory".to_string();
    let t_explicit = build_mssql_config(&config, "127.0.0.1", 1433, Some("pw"), None);
    let debug_explicit = format!("{:?}", t_explicit);
    assert!(
        debug_explicit.contains("Some(\"Inventory\")"),
        "Explicit MSSQL database must be set in tiberius::Config, got: {}",
        debug_explicit
    );
}

#[test]
fn test_mssql_decodes_typed_nulls_as_sql_null_not_type_placeholders() {
    let null_cases = [
        (ColumnData::U8(None), ColumnType::Intn),
        (ColumnData::I16(None), ColumnType::Intn),
        (ColumnData::I32(None), ColumnType::Intn),
        (ColumnData::I64(None), ColumnType::Intn),
        (ColumnData::Bit(None), ColumnType::Bitn),
        (ColumnData::F32(None), ColumnType::Floatn),
        (ColumnData::F64(None), ColumnType::Floatn),
        (ColumnData::String(None), ColumnType::NVarchar),
        (ColumnData::Binary(None), ColumnType::BigVarBin),
        (ColumnData::Guid(None), ColumnType::Guid),
        (ColumnData::Numeric(None), ColumnType::Numericn),
        (ColumnData::Xml(None), ColumnType::Xml),
        (ColumnData::DateTime(None), ColumnType::Datetimen),
        (ColumnData::SmallDateTime(None), ColumnType::Datetimen),
        (ColumnData::Time(None), ColumnType::Timen),
        (ColumnData::Date(None), ColumnType::Daten),
        (ColumnData::DateTime2(None), ColumnType::Datetime2),
        (
            ColumnData::DateTimeOffset(None),
            ColumnType::DatetimeOffsetn,
        ),
    ];

    for (data, col_type) in null_cases {
        assert!(is_mssql_column_data_null(&data));
        assert_eq!(
            decode_mssql_column_data(&data, col_type),
            Some(CellValue::Null),
            "Typed NULL for {:?} must decode as CellValue::Null",
            col_type
        );
    }

    // Non-null typed values decode accurately
    assert_eq!(
        decode_mssql_column_data(&ColumnData::I32(Some(42)), ColumnType::Intn),
        Some(CellValue::Integer(42))
    );
    assert_eq!(
        decode_mssql_column_data(&ColumnData::Bit(Some(true)), ColumnType::Bitn),
        Some(CellValue::Boolean(true))
    );
    assert_eq!(
        decode_mssql_column_data(
            &ColumnData::Numeric(Some(tiberius::numeric::Numeric::new_with_scale(123456, 2))),
            ColumnType::Numericn
        ),
        Some(CellValue::Text("1234.56".to_string()))
    );
}

#[tokio::test]
async fn test_mssql_connect_respects_timeout() {
    // Bind a local TCP listener that accepts connections and never sends TDS responses.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind local listener");
    let port = listener.local_addr().unwrap().port();
    let _accept_task = tokio::spawn(async move {
        let Ok((_stream, _)) = listener.accept().await else {
            return;
        };
        tokio::time::sleep(Duration::from_secs(10)).await;
    });

    let config = ConnectionConfig {
        id: "mssql-timeout".to_string(),
        name: "MSSQL Timeout".to_string(),
        driver: crate::models::DatabaseDriver::Mssql,
        host: Some("127.0.0.1".to_string()),
        port: Some(port),
        database: "master".to_string(),
        user: Some("sa".to_string()),
        ssl_mode: Some("disable".to_string()),
        timeout_seconds: Some(1),
        ..Default::default()
    };

    let start = std::time::Instant::now();
    let res = MssqlConnection::connect(&config, Some("secret")).await;
    let elapsed = start.elapsed();

    assert!(res.is_err(), "Hanging MSSQL handshake must time out");
    let err_msg = res.err().unwrap().to_string();
    assert!(
        err_msg.contains("timed out"),
        "Expected timeout error message, got: {}",
        err_msg
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "Timeout took too long: {:?}",
        elapsed
    );
}

#[test]
fn test_should_keep_mssql_stream_dirty_only_on_transport_errors() {
    let conv_err = tiberius::error::Error::Conversion("invalid syntax".into());
    assert!(
        !should_keep_mssql_stream_dirty_on_error(&conv_err),
        "Normal completed SQL/conversion errors must clear stream_dirty"
    );

    let io_err = tiberius::error::Error::Io {
        kind: std::io::ErrorKind::BrokenPipe,
        message: "connection reset".to_string(),
    };
    assert!(
        should_keep_mssql_stream_dirty_on_error(&io_err),
        "Transport IO errors should keep stream_dirty set so next query reconnects"
    );
}

#[test]
fn test_mssql_reconnect_policy_respects_auto_reconnect_and_fails_closed_on_active_tx() {
    // auto_reconnect = Some(false) must reject dirty-stream reconnect
    let err = check_mssql_reconnect_allowed(Some(false))
        .expect_err("auto_reconnect=false must block reconnect");
    assert!(err.to_string().contains("auto-reconnect is disabled"));
    assert!(check_mssql_reconnect_allowed(None).is_ok());
    assert!(check_mssql_reconnect_allowed(Some(true)).is_ok());

    // Reconnect outside transaction succeeds and increments reconnect_count
    let in_tx = AtomicBool::new(false);
    let autocommit = AtomicBool::new(true);
    let dirty = AtomicBool::new(true);
    let count = AtomicU64::new(0);
    finalize_mssql_reconnect(false, &in_tx, &autocommit, &dirty, &count)
        .expect("reconnect outside tx should succeed");
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(!dirty.load(Ordering::SeqCst));
    assert!(autocommit.load(Ordering::SeqCst));
    assert!(!in_tx.load(Ordering::SeqCst));

    // Reconnect while an explicit or implicit transaction was active must reset state,
    // increment reconnect_count, and fail closed with an error explaining rollback.
    in_tx.store(true, Ordering::SeqCst);
    autocommit.store(false, Ordering::SeqCst);
    dirty.store(true, Ordering::SeqCst);
    let tx_err = finalize_mssql_reconnect(true, &in_tx, &autocommit, &dirty, &count)
        .expect_err("reconnect during active transaction must fail closed");
    let msg = tx_err.to_string();
    assert!(msg.contains("reset") && msg.contains("rolled back"));
    assert_eq!(count.load(Ordering::SeqCst), 2);
    assert!(!dirty.load(Ordering::SeqCst));
    assert!(!in_tx.load(Ordering::SeqCst));
    assert!(autocommit.load(Ordering::SeqCst));
}

#[test]
fn test_build_mssql_kill_sql() {
    assert_eq!(build_mssql_kill_sql(0), None);
    assert_eq!(build_mssql_kill_sql(55), Some("KILL 55;".to_string()));
}

#[test]
fn test_build_mssql_schema_tree_sql_includes_all_object_types() {
    let single_db_sql = build_mssql_schema_tree_sql(None);
    assert!(single_db_sql.contains("sys.tables"));
    assert!(single_db_sql.contains("sys.views"));
    assert!(single_db_sql.contains("sys.procedures"));
    assert!(single_db_sql.contains("sys.objects"));
    assert!(single_db_sql.contains("sys.sequences"));
    assert!(single_db_sql.contains("sys.triggers"));

    let multi_db_sql = build_mssql_schema_tree_sql(Some("Sales]DB"));
    assert!(multi_db_sql.contains("[Sales]]DB].sys.procedures"));
    assert!(multi_db_sql.contains("[Sales]]DB].sys.triggers"));
    assert_eq!(
        map_mssql_object_type("procedure"),
        SchemaNodeType::Procedure
    );
    assert_eq!(map_mssql_object_type("function"), SchemaNodeType::Function);
    assert_eq!(map_mssql_object_type("sequence"), SchemaNodeType::Sequence);
    assert_eq!(map_mssql_object_type("trigger"), SchemaNodeType::Trigger);
}

#[test]
fn test_build_mssql_multi_db_schema_tree_sql_requires_internal_query_path_and_assembles_tree() {
    let batch_sql =
        build_mssql_multi_db_schema_tree_sql(&["master".to_string(), "Sales]DB".to_string()]);
    assert!(batch_sql.contains("DECLARE @dc_tree TABLE"));
    assert!(batch_sql.contains("INSERT INTO @dc_tree"));
    assert!(batch_sql.contains("[Sales]]DB].sys.tables"));
    assert!(batch_sql
        .contains("SELECT db_name, schema_name, obj_name, obj_type, parent_table FROM @dc_tree"));

    // Confirm why fetch_schema_tree must use execute_internal_query_rows instead of execute_query:
    // user-level classifiers treat `INSERT INTO @dc_tree` as a write/read-only-blocked batch.
    assert!(is_write_sql_for_dialect(&batch_sql, SqlDialect::Mssql));
    assert!(crate::drivers::is_read_only_blocked_sql_for_dialect(
        &batch_sql,
        SqlDialect::Mssql
    ));

    let rows = vec![
        vec![
            CellValue::Text("master".to_string()),
            CellValue::Text("dbo".to_string()),
            CellValue::Text("users".to_string()),
            CellValue::Text("table".to_string()),
            CellValue::Text(String::new()),
        ],
        vec![
            CellValue::Text("Sales]DB".to_string()),
            CellValue::Text("sales".to_string()),
            CellValue::Text("trg_audit".to_string()),
            CellValue::Text("trigger".to_string()),
            CellValue::Text("orders".to_string()),
        ],
    ];
    let mut per_db = std::collections::HashMap::new();
    collect_mssql_multi_db_schema_rows(rows, &mut per_db);
    let tree = assemble_mssql_multi_db_schema_tree(
        vec!["master".to_string(), "Sales]DB".to_string()],
        per_db,
    );
    assert_eq!(tree.len(), 2);
    assert_eq!(tree[0].name, "master");
    assert_eq!(tree[0].children.len(), 1);
    assert_eq!(tree[0].children[0].children[0].name, "users");
    assert_eq!(tree[1].name, "Sales]DB");
    let trg = &tree[1].children[0].children[0];
    assert_eq!(trg.name, "trg_audit");
    assert_eq!(trg.node_type, SchemaNodeType::Trigger);
    assert_eq!(
        trg.metadata
            .as_ref()
            .and_then(|m| m.get("table_name"))
            .map(String::as_str),
        Some("orders")
    );
}

#[test]
fn test_mssql_2008_pagination_and_schema_tree_skip_sequences() {
    let sql_2012 =
        build_mssql_paginated_select_sql("[dbo].[users]", "", " ORDER BY [id] ASC", 20, 10, true);
    assert!(sql_2012.contains("OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY"));

    let sql_2008 = build_mssql_paginated_select_sql(
        "[dbo].[users]",
        " WHERE [active] = 1",
        " ORDER BY [id] ASC",
        20,
        10,
        false,
    );
    assert!(sql_2008.contains("ROW_NUMBER() OVER (ORDER BY [id] ASC) AS __dc_rn"));
    assert!(sql_2008.contains("WHERE __dc_rn > 20 AND __dc_rn <= 30"));
    assert!(!sql_2008.contains("FETCH NEXT"));

    let mut res = QueryResult::new(
        vec![
            ColumnMeta::new("id", "INT", false),
            ColumnMeta::new("__dc_rn", "BIGINT", false),
            ColumnMeta::new("name", "NVARCHAR", true),
        ],
        vec![vec![
            CellValue::Integer(1),
            CellValue::Integer(21),
            CellValue::Text("alice".into()),
        ]],
        1,
        None,
    );
    strip_internal_row_number_column(&mut res);
    assert_eq!(res.columns.len(), 2);
    assert_eq!(res.columns[1].name, "name");
    assert_eq!(res.rows[0].len(), 2);
    assert_eq!(res.rows[0][1], CellValue::Text("alice".into()));

    let tree_2008 = build_mssql_schema_tree_sql_with_caps(None, false);
    assert!(!tree_2008.contains("sys.sequences"));
    assert!(tree_2008.contains("sys.tables"));

    let multi_2008 = build_mssql_multi_db_schema_tree_sql_with_caps(&["Sales".to_string()], false);
    assert!(!multi_2008.contains("sys.sequences"));
}

#[test]
fn test_mssql_routine_parameters_sql_and_type_formatter() {
    let sql = build_mssql_routine_parameters_sql(Some("Sales]DB"), "procedure");
    assert!(sql.contains("[Sales]]DB].sys.parameters"));
    assert!(sql.contains("o.type IN ('P', 'PC')"));
    assert!(sql.contains("p.parameter_id > 0"));

    assert_eq!(
        format_mssql_param_type("nvarchar", 100, 0, 0),
        "nvarchar(50)"
    );
    assert_eq!(
        format_mssql_param_type("nvarchar", -1, 0, 0),
        "nvarchar(MAX)"
    );
    assert_eq!(
        format_mssql_param_type("varchar", 200, 0, 0),
        "varchar(200)"
    );
    assert_eq!(
        format_mssql_param_type("decimal", 9, 18, 2),
        "decimal(18,2)"
    );
    assert_eq!(format_mssql_param_type("int", 4, 10, 0), "int");
}
