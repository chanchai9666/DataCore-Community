use crate::drivers::{DatabaseConnection, SqliteConnection};
use crate::models::{
    CellValue, ColumnMapping, ColumnMeta, ExportOptions, ImportErrorPolicy, ImportOptions,
    JsonStructure, QueryResult, TransferFormat, TransferProgress,
};
use crate::services::data_transfer::{
    cell_value_to_sql_literal, detect_csv_delimiter, escape_sql_string, export_data_impl,
    format_sql_literal_with_options, generate_batch_insert_sql, import_data_impl,
    parse_csv_preview, parse_json_preview, register_cancellation_token, trigger_cancellation,
};
use std::io::Write;
use tempfile::NamedTempFile;

struct StaticExportMockConn(QueryResult);

#[async_trait::async_trait]
impl DatabaseConnection for StaticExportMockConn {
    async fn test_connection(&self) -> Result<u64, crate::error::AppError> {
        Ok(0)
    }
    async fn execute_query(&self, _sql: &str) -> Result<QueryResult, crate::error::AppError> {
        Ok(self.0.clone())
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
        Ok(self.0.clone())
    }
    async fn fetch_schema_tree(
        &self,
    ) -> Result<Vec<crate::drivers::SchemaNode>, crate::error::AppError> {
        Ok(vec![])
    }
    async fn commit(&self) -> Result<(), crate::error::AppError> {
        Ok(())
    }
    async fn rollback(&self) -> Result<(), crate::error::AppError> {
        Ok(())
    }
    async fn cancel(&self) -> Result<(), crate::error::AppError> {
        Ok(())
    }
}

#[test]
fn test_detect_csv_delimiter() {
    let comma_sample = "id,name,age\n1,Alice,30\n2,Bob,25";
    assert_eq!(detect_csv_delimiter(comma_sample), ',');

    let semicolon_sample = "id;name;age\n1;Alice;30\n2;Bob;25";
    assert_eq!(detect_csv_delimiter(semicolon_sample), ';');

    let tab_sample = "id\tname\tage\n1\tAlice\t30\n2\tBob\t25";
    assert_eq!(detect_csv_delimiter(tab_sample), '\t');
}

#[test]
fn test_parse_csv_preview() {
    let csv_content = "id,name,email\n1,John Doe,john@example.com\n2,Jane,jane@example.com";
    let preview = parse_csv_preview(csv_content.as_bytes(), Some(',')).expect("preview csv");

    assert_eq!(preview.detected_delimiter, ',');
    assert_eq!(preview.headers, vec!["id", "name", "email"]);
    assert_eq!(preview.preview_rows.len(), 2);
    assert_eq!(
        preview.preview_rows[0],
        vec!["1", "John Doe", "john@example.com"]
    );
}

#[test]
fn test_parse_json_array_preview() {
    let json_content = r#"[
        {"id": 1, "name": "Alice", "active": true},
        {"id": 2, "name": "Bob", "active": false}
    ]"#;
    let preview = parse_json_preview(json_content.as_bytes()).expect("preview json array");

    assert_eq!(preview.headers, vec!["active", "id", "name"]);
    assert_eq!(preview.preview_rows.len(), 2);
    assert_eq!(preview.preview_rows[0][1], "1");
    assert_eq!(preview.preview_rows[0][2], "Alice");
}

#[test]
fn test_parse_ndjson_preview() {
    let ndjson_content = "{\"id\": 10, \"name\": \"Charlie\"}\n{\"id\": 20, \"name\": \"Dave\"}\n";
    let preview = parse_json_preview(ndjson_content.as_bytes()).expect("preview ndjson");

    assert_eq!(preview.headers, vec!["id", "name"]);
    assert_eq!(preview.preview_rows.len(), 2);
    assert_eq!(preview.preview_rows[1][0], "20");
    assert_eq!(preview.preview_rows[1][1], "Dave");
}

#[tokio::test]
async fn test_export_query_result_to_csv() {
    let query_result = QueryResult::new(
        vec![
            ColumnMeta::new("id", "INTEGER", false),
            ColumnMeta::new("name", "TEXT", true),
        ],
        vec![
            vec![CellValue::Integer(1), CellValue::Text("Alice".to_string())],
            vec![CellValue::Integer(2), CellValue::Null],
        ],
        10,
        None,
    );

    let tmp = NamedTempFile::new().expect("temp csv");
    let path = tmp.path().to_str().unwrap().to_string();
    let options = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let conn = StaticExportMockConn(query_result);
    let res = export_data_impl(&conn, "SELECT id, name FROM users", &path, &options)
        .await
        .expect("export csv");
    assert_eq!(res.total_rows, 2);
    assert!(res.file_size_bytes > 0);

    let output = std::fs::read_to_string(&path).expect("utf8");
    assert!(output.contains("id,name\n"));
    assert!(output.contains("1,Alice\n"));
    assert!(output.contains("2,\n"));
}

#[tokio::test]
async fn test_export_query_result_to_json_array() {
    let query_result = QueryResult::new(
        vec![
            ColumnMeta::new("id", "INTEGER", false),
            ColumnMeta::new("name", "TEXT", true),
        ],
        vec![vec![
            CellValue::Integer(1),
            CellValue::Text("Alice".to_string()),
        ]],
        5,
        None,
    );

    let tmp = NamedTempFile::new().expect("temp json");
    let path = tmp.path().to_str().unwrap().to_string();
    let options = ExportOptions {
        format: TransferFormat::Json,
        delimiter: None,
        include_headers: true,
        json_structure: Some(JsonStructure::Array),
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let conn = StaticExportMockConn(query_result);
    let res = export_data_impl(&conn, "SELECT id, name FROM users", &path, &options)
        .await
        .expect("export json");
    assert_eq!(res.total_rows, 1);

    let output = std::fs::read_to_string(&path).expect("utf8");
    let parsed: serde_json::Value = serde_json::from_str(&output).expect("valid json array");
    assert!(parsed.is_array());
    assert_eq!(parsed[0]["name"], "Alice");
}

#[tokio::test]
async fn test_streaming_export_data_impl_across_multiple_batches() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE big_export (id INTEGER PRIMARY KEY, label TEXT);")
        .await
        .expect("create table");

    // Insert 2,500 rows (spans 3 batches of 1,000 rows in export_data_impl)
    let mut values = Vec::new();
    for i in 1..=2500 {
        values.push(format!("({}, 'Row_{}')", i, i));
    }
    let insert_sql = format!(
        "INSERT INTO big_export (id, label) VALUES {};",
        values.join(",")
    );
    conn.execute_query(&insert_sql)
        .await
        .expect("insert 2500 rows");

    let temp_csv = NamedTempFile::new().expect("temp csv");
    let csv_path = temp_csv.path().to_str().unwrap().to_string();

    let csv_opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let res = export_data_impl(&conn, "SELECT * FROM big_export", &csv_path, &csv_opts)
        .await
        .expect("streaming csv export");

    assert_eq!(res.total_rows, 2500);
    assert!(res.file_size_bytes > 10000);

    let content = std::fs::read_to_string(&csv_path).expect("read exported csv");
    let line_count = content.lines().count();
    assert_eq!(line_count, 2501); // 1 header + 2500 rows
}

#[tokio::test]
async fn test_export_cancellation() {
    use crate::services::data_transfer::{register_cancellation_token, trigger_cancellation};

    let query_result = QueryResult::new(
        vec![
            ColumnMeta::new("id", "INTEGER", false),
            ColumnMeta::new("name", "TEXT", true),
        ],
        (0..500)
            .map(|i| {
                vec![
                    CellValue::Integer(i),
                    CellValue::Text(format!("User {}", i)),
                ]
            })
            .collect(),
        5,
        None,
    );

    let job_id = "test-export-cancel-job";
    register_cancellation_token(job_id);
    trigger_cancellation(job_id);

    let tmp = NamedTempFile::new().expect("temp csv");
    let path = tmp.path().to_str().unwrap().to_string();
    let options = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: Some(job_id.to_string()),
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let conn = StaticExportMockConn(query_result);
    let res = export_data_impl(&conn, "SELECT id, name FROM users", &path, &options).await;
    assert!(
        res.is_err(),
        "Export must fail when cancellation token is triggered"
    );
    assert!(res.unwrap_err().to_string().contains("cancelled"));
}

#[test]
fn test_generate_batch_insert_sql() {
    let table = "users";
    let target_columns = vec![
        "name".to_string(),
        "age".to_string(),
        "is_active".to_string(),
    ];
    let rows = vec![
        vec!["O'Connor".to_string(), "28".to_string(), "true".to_string()],
        vec!["".to_string(), "null".to_string(), "false".to_string()],
    ];

    let sql = generate_batch_insert_sql(table, &target_columns, &rows, "sqlite");
    assert!(sql.contains("INSERT INTO \"users\" (\"name\", \"age\", \"is_active\") VALUES"));
    assert!(sql.contains("('O''Connor', 28, 1)"));
    assert!(sql.contains("(NULL, NULL, 0)"));

    // MSSQL BIT/boolean literals must emit 1/0 (T-SQL rejects TRUE/FALSE)
    assert_eq!(
        format_sql_literal_with_options("true", Some("bit"), true, "mssql").unwrap(),
        "1"
    );
    assert_eq!(
        format_sql_literal_with_options("FALSE", Some("BIT"), true, "mssql").unwrap(),
        "0"
    );
    assert!(format_sql_literal_with_options("notabool", Some("bit"), true, "mssql").is_err());
    let mssql_sql = generate_batch_insert_sql(table, &target_columns, &rows, "mssql");
    assert!(mssql_sql.contains("(N'O''Connor', 28, 1)"));
    assert!(mssql_sql.contains("(NULL, NULL, 0)"));
}

#[tokio::test]
async fn test_import_csv_sqlite() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE employees (name TEXT, age INTEGER, email TEXT);")
        .await
        .expect("create table");

    let mut temp_csv = NamedTempFile::new().expect("create temp file");
    writeln!(temp_csv, "Full Name,User Age,Email Address").unwrap();
    writeln!(temp_csv, "Alice Smith,30,alice@example.com").unwrap();
    writeln!(temp_csv, "Bob Jones,25,bob@example.com").unwrap();
    temp_csv.flush().unwrap();

    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "Full Name".to_string(),
                target_column: "name".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "User Age".to_string(),
                target_column: "age".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "Email Address".to_string(),
                target_column: "email".to_string(),
                target_type: None,
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let result = import_data_impl(
        &conn,
        "employees",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("import csv");

    assert_eq!(result.total_rows, 2);
    assert_eq!(result.imported_rows, 2);
    assert_eq!(result.skipped_rows, 0);

    let query_res = conn
        .execute_query("SELECT COUNT(*) FROM employees;")
        .await
        .expect("count");
    assert_eq!(query_res.rows[0][0], CellValue::Integer(2));
}

#[tokio::test]
async fn test_import_csv_skip_invalid_rows() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query(
        "CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT UNIQUE, price REAL);",
    )
    .await
    .expect("create table");

    let mut temp_csv = NamedTempFile::new().expect("create temp file");
    writeln!(temp_csv, "sku,price").unwrap();
    writeln!(temp_csv, "SKU-001,19.99").unwrap();
    writeln!(temp_csv, "SKU-001,29.99").unwrap(); // Duplicate SKU, will violate UNIQUE constraint
    writeln!(temp_csv, "SKU-002,49.99").unwrap();
    temp_csv.flush().unwrap();

    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "sku".to_string(),
                target_column: "sku".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "price".to_string(),
                target_column: "price".to_string(),
                target_type: None,
            },
        ],
        error_policy: ImportErrorPolicy::Skip,
        batch_size: Some(2),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let result = import_data_impl(
        &conn,
        "products",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("import csv skip");

    assert_eq!(result.total_rows, 3);
    assert_eq!(result.imported_rows, 2);
    assert_eq!(result.skipped_rows, 1);
}

#[tokio::test]
async fn test_import_json_sqlite() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE books (title TEXT, author TEXT, year INTEGER);")
        .await
        .expect("create table");

    let mut temp_json = NamedTempFile::new().expect("create temp file");
    let json_data = r#"[
        {"title": "The Rust Book", "author": "Steve Klabnik", "year": 2018},
        {"title": "Programming Rust", "author": "Jim Blandy", "year": 2021}
    ]"#;
    write!(temp_json, "{}", json_data).unwrap();
    temp_json.flush().unwrap();

    let options = ImportOptions {
        file_path: temp_json.path().to_str().unwrap().to_string(),
        format: TransferFormat::Json,
        delimiter: None,
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "title".to_string(),
                target_column: "title".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "author".to_string(),
                target_column: "author".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "year".to_string(),
                target_column: "year".to_string(),
                target_type: None,
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let result = import_data_impl(
        &conn,
        "books",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("import json");

    assert_eq!(result.total_rows, 2);
    assert_eq!(result.imported_rows, 2);
}

#[tokio::test]
async fn test_import_preserves_empty_string_and_leading_zeros() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE items (code TEXT, name TEXT, notes TEXT);")
        .await
        .expect("create table");

    let mut temp_csv = NamedTempFile::new().expect("create temp file");
    writeln!(temp_csv, "code,name,notes").unwrap();
    writeln!(temp_csv, "01234,Alpha,").unwrap();
    temp_csv.flush().unwrap();

    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "code".to_string(),
                target_column: "code".to_string(),
                target_type: Some("TEXT".to_string()),
            },
            ColumnMapping {
                source_column: "name".to_string(),
                target_column: "name".to_string(),
                target_type: Some("TEXT".to_string()),
            },
            ColumnMapping {
                source_column: "notes".to_string(),
                target_column: "notes".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: Some(false),
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let result = import_data_impl(
        &conn,
        "items",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("import csv");

    assert_eq!(result.imported_rows, 1);

    let query_res = conn
        .execute_query("SELECT code, name, notes FROM items;")
        .await
        .expect("query items");

    assert_eq!(query_res.rows[0][0], CellValue::Text("01234".to_string()));
    assert_eq!(query_res.rows[0][1], CellValue::Text("Alpha".to_string()));
    assert_eq!(query_res.rows[0][2], CellValue::Text("".to_string())); // Preserved as empty string!
}

#[tokio::test]
async fn test_import_abort_policy_rolls_back_and_returns_error() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE unique_items (id INTEGER PRIMARY KEY, sku TEXT UNIQUE);")
        .await
        .expect("create table");

    // Pre-insert an existing sku
    conn.execute_query("INSERT INTO unique_items VALUES (1, 'SKU-EXISTING');")
        .await
        .expect("insert existing");

    let mut temp_csv = NamedTempFile::new().expect("create temp file");
    writeln!(temp_csv, "id,sku").unwrap();
    writeln!(temp_csv, "2,SKU-NEW").unwrap();
    writeln!(temp_csv, "3,SKU-EXISTING").unwrap(); // Duplicate!
    temp_csv.flush().unwrap();

    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "sku".to_string(),
                target_column: "sku".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let err = import_data_impl(
        &conn,
        "unique_items",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect_err("should abort on duplicate");

    let err_str = err.to_string();
    assert!(
        err_str.contains("Import failed during batch"),
        "Error should mention batch failure: {}",
        err_str
    );
    assert!(
        err_str.contains("Transaction rolled back successfully"),
        "Error should report rollback status: {}",
        err_str
    );

    // Verify row 2 was rolled back and only the initial row 1 exists
    let count_res = conn
        .execute_query("SELECT COUNT(*) FROM unique_items;")
        .await
        .expect("count");
    assert_eq!(count_res.rows[0][0], CellValue::Integer(1));
}

#[tokio::test]
async fn test_import_cancellation() {
    let conn = SqliteConnection::open_in_memory().expect("open in-memory sqlite");
    conn.execute_query("CREATE TABLE cancel_test (id INTEGER, name TEXT);")
        .await
        .expect("create table");

    let mut temp_csv = NamedTempFile::new().expect("create temp file");
    writeln!(temp_csv, "id,name").unwrap();
    for i in 1..=50 {
        writeln!(temp_csv, "{},Name{}", i, i).unwrap();
    }
    temp_csv.flush().unwrap();

    let job_id = "test_cancel_job_123".to_string();
    register_cancellation_token(&job_id);
    // Trigger cancellation immediately before/at start of import
    trigger_cancellation(&job_id);

    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "name".to_string(),
                target_column: "name".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(5),
        treat_empty_as_null: None,
        job_id: Some(job_id),
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let err = import_data_impl(
        &conn,
        "cancel_test",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect_err("should cancel");

    assert!(err.to_string().contains("Import cancelled by user"));

    let count_res = conn
        .execute_query("SELECT COUNT(*) FROM cancel_test;")
        .await
        .expect("count");
    assert_eq!(count_res.rows[0][0], CellValue::Integer(0));
}

#[test]
fn test_escape_sql_string_mysql_and_others() {
    let input = "C:\\path\\to\\'file'";
    // MySQL: escapes both ' and \
    let escaped_mysql = escape_sql_string(input, "mysql");
    assert_eq!(escaped_mysql, "C:\\\\path\\\\to\\\\''file''");

    // SQLite: escapes only ', \ is left as literal
    let escaped_sqlite = escape_sql_string(input, "sqlite");
    assert_eq!(escaped_sqlite, "C:\\path\\to\\''file''");

    // Postgres: escapes only ', \ is left as literal
    let escaped_pg = escape_sql_string(input, "postgres");
    assert_eq!(escaped_pg, "C:\\path\\to\\''file''");
}

#[test]
fn test_cell_value_to_sql_literal_binary_hex() {
    use base64::Engine;
    let raw_bytes = vec![0xDE, 0xAD, 0xBE, 0xEF];
    let b64 = base64::engine::general_purpose::STANDARD.encode(&raw_bytes);
    let cell = CellValue::Bytes(b64);

    // SQLite format: X'DEADBEEF'
    assert_eq!(cell_value_to_sql_literal(&cell, "sqlite"), "X'DEADBEEF'");

    // MySQL format: X'DEADBEEF'
    assert_eq!(cell_value_to_sql_literal(&cell, "mysql"), "X'DEADBEEF'");

    // Postgres format: '\xDEADBEEF'::bytea
    assert_eq!(
        cell_value_to_sql_literal(&cell, "postgres"),
        "'\\xDEADBEEF'::bytea"
    );
}

#[tokio::test]
async fn test_streaming_export_cte_and_ndjson_without_limit_offset() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE cte_export (id INTEGER PRIMARY KEY, val TEXT);")
        .await
        .expect("create table");

    let mut values = Vec::new();
    for i in 1..=1200 {
        values.push(format!("({}, 'V_{}')", i, i));
    }
    conn.execute_query(&format!(
        "INSERT INTO cte_export (id, val) VALUES {};",
        values.join(",")
    ))
    .await
    .expect("insert 1200 rows");

    let temp_ndjson = NamedTempFile::new().expect("temp ndjson");
    let ndjson_path = temp_ndjson.path().to_str().unwrap().to_string();

    let opts = ExportOptions {
        format: TransferFormat::Json,
        delimiter: None,
        include_headers: false,
        json_structure: Some(crate::models::JsonStructure::Ndjson),
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let res = export_data_impl(
        &conn,
        "WITH filtered AS (SELECT id, val FROM cte_export WHERE id > 100) SELECT * FROM filtered ORDER BY id",
        &ndjson_path,
        &opts,
    )
    .await
    .expect("streaming cte ndjson export");

    assert_eq!(res.total_rows, 1100);
    let content = std::fs::read_to_string(&ndjson_path).expect("read ndjson");
    assert_eq!(content.lines().count(), 1100);
}

// ============================================================================
// Issue #164: Eliminate silent NULL conversions + rejects logging
// ============================================================================

#[test]
fn test_format_sql_literal_rejects_invalid_numeric_and_boolean_no_silent_null() {
    use crate::services::data_transfer::format_sql_literal_with_options;

    // Invalid integer must return Err, NOT "NULL"
    let int_err = format_sql_literal_with_options("not_an_int", Some("INTEGER"), false, "sqlite")
        .expect_err("dirty integer must not silently become NULL");
    assert_eq!(int_err.value, "not_an_int");
    assert_eq!(int_err.expected_type, "INTEGER");

    // Invalid float/decimal must return Err, NOT "NULL"
    let float_err =
        format_sql_literal_with_options("12.34.56", Some("DECIMAL(10,2)"), false, "postgres")
            .expect_err("dirty float must not silently become NULL");
    assert_eq!(float_err.value, "12.34.56");

    let nan_err = format_sql_literal_with_options("NaN", Some("DOUBLE"), false, "postgres")
        .expect_err("NaN must not silently become NULL");
    assert_eq!(nan_err.value, "NaN");

    // Invalid boolean must return Err, NOT "NULL"
    let bool_err = format_sql_literal_with_options("maybe", Some("BOOLEAN"), false, "postgres")
        .expect_err("dirty boolean must not silently become NULL");
    assert_eq!(bool_err.value, "maybe");

    // Valid values and explicit empty / "NULL" still work
    assert_eq!(
        format_sql_literal_with_options("42", Some("INTEGER"), false, "sqlite").unwrap(),
        "42"
    );
    assert_eq!(
        format_sql_literal_with_options("", Some("INTEGER"), false, "sqlite").unwrap(),
        "NULL"
    );
    assert_eq!(
        format_sql_literal_with_options("NULL", Some("BOOLEAN"), false, "postgres").unwrap(),
        "NULL"
    );
    assert_eq!(
        format_sql_literal_with_options("true", Some("BOOLEAN"), false, "sqlite").unwrap(),
        "1"
    );
    assert_eq!(
        format_sql_literal_with_options("true", Some("BOOLEAN"), false, "postgres").unwrap(),
        "TRUE"
    );
}

#[tokio::test]
async fn test_import_abort_mode_reports_row_and_column_on_dirty_data() {
    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE typed_items (id INTEGER, price REAL, active INTEGER);")
        .await
        .expect("create table");

    let mut temp_csv = NamedTempFile::new().expect("temp csv");
    writeln!(temp_csv, "id,price,active").unwrap();
    writeln!(temp_csv, "1,10.5,true").unwrap();
    writeln!(temp_csv, "2,bad_float,false").unwrap();
    temp_csv.flush().unwrap();

    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "price".to_string(),
                target_column: "price".to_string(),
                target_type: Some("REAL".to_string()),
            },
            ColumnMapping {
                source_column: "active".to_string(),
                target_column: "active".to_string(),
                target_type: Some("BOOLEAN".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let err = import_data_impl(
        &conn,
        "typed_items",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect_err("abort mode should fail on dirty float");
    let msg = err.to_string();
    assert!(msg.contains("Row 2"), "Expected row 2 in error: {}", msg);
    assert!(
        msg.contains("price"),
        "Expected column 'price' in error: {}",
        msg
    );
    assert!(
        msg.contains("bad_float"),
        "Expected bad value in error: {}",
        msg
    );

    // Rolled back — 0 rows inserted
    let cnt = conn
        .execute_query("SELECT COUNT(*) FROM typed_items;")
        .await
        .unwrap();
    assert_eq!(cnt.rows[0][0], CellValue::Integer(0));
}

#[tokio::test]
async fn test_import_skip_mode_writes_rejects_csv() {
    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE typed_skip (id INTEGER, price REAL, active INTEGER);")
        .await
        .expect("create table");

    let dir = tempfile::tempdir().expect("tempdir");
    let csv_path = dir.path().join("dirty.csv");
    std::fs::write(
        &csv_path,
        "id,price,active\n1,10.5,true\nbad_id,20.0,false\n3,30.0,not_bool\n4,40.5,false\n",
    )
    .unwrap();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "price".to_string(),
                target_column: "price".to_string(),
                target_type: Some("REAL".to_string()),
            },
            ColumnMapping {
                source_column: "active".to_string(),
                target_column: "active".to_string(),
                target_type: Some("BOOLEAN".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Skip,
        batch_size: Some(10),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(
        &conn,
        "typed_skip",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("skip mode should succeed");
    assert_eq!(res.imported_rows, 2);
    assert_eq!(res.skipped_rows, 2);

    let rejects_path = res
        .rejects_file_path
        .expect("rejects_file_path should be set");
    assert!(rejects_path.ends_with(".rejects.csv"));
    let rejects_content = std::fs::read_to_string(&rejects_path).expect("read rejects file");
    assert!(rejects_content.contains("row_number,reject_reason,id,price,active"));
    assert!(rejects_content.contains("bad_id"));
    assert!(rejects_content.contains("not_bool"));
}

// ============================================================================
// Issue #167: Transfer job registry, server-side cancellation & progress
// ============================================================================

struct MockCancelConn {
    cancel_called: std::sync::Arc<std::sync::atomic::AtomicBool>,
    query_count: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    fail_on_batch: bool,
}

#[async_trait::async_trait]
impl DatabaseConnection for MockCancelConn {
    async fn test_connection(&self) -> Result<u64, crate::error::AppError> {
        Ok(1)
    }
    async fn execute_query(&self, sql: &str) -> Result<QueryResult, crate::error::AppError> {
        self.query_count
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if self.fail_on_batch && sql.contains("bad_row") {
            return Err(crate::error::AppError::Database(
                "UNIQUE constraint failed".to_string(),
            ));
        }
        Ok(QueryResult::new(
            vec![ColumnMeta::new("id", "INTEGER", false)],
            vec![vec![CellValue::Integer(1)]],
            1,
            Some(1),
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
    async fn fetch_schema_tree(
        &self,
    ) -> Result<Vec<crate::drivers::SchemaNode>, crate::error::AppError> {
        Ok(vec![])
    }
    async fn commit(&self) -> Result<(), crate::error::AppError> {
        Ok(())
    }
    async fn rollback(&self) -> Result<(), crate::error::AppError> {
        Ok(())
    }
    async fn cancel(&self) -> Result<(), crate::error::AppError> {
        self.cancel_called
            .store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
}

#[tokio::test]
async fn test_transfer_job_registry_calls_server_cancel() {
    use crate::services::data_transfer::{
        cancel_transfer_job, is_transfer_cancelled, register_transfer_job,
        remove_cancellation_token,
    };
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;

    let cancel_called = Arc::new(AtomicBool::new(false));
    let conn: Arc<dyn DatabaseConnection> = Arc::new(MockCancelConn {
        cancel_called: cancel_called.clone(),
        query_count: Arc::new(AtomicUsize::new(0)),
        fail_on_batch: false,
    });

    let job_id = "job_server_cancel_test";
    register_transfer_job(job_id, conn);
    assert!(!is_transfer_cancelled(job_id));
    assert!(!cancel_called.load(Ordering::SeqCst));

    let found = cancel_transfer_job(job_id).await;
    assert!(found);
    assert!(is_transfer_cancelled(job_id));
    assert!(cancel_called.load(Ordering::SeqCst));

    remove_cancellation_token(job_id);
}

#[tokio::test]
async fn test_export_data_with_progress_emits_events_and_cleans_up_on_cancel() {
    use crate::services::data_transfer::export_data_with_progress_impl;
    use std::sync::{Arc, Mutex};

    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE exp_prog (id INTEGER, name TEXT);")
        .await
        .unwrap();
    conn.execute_query("INSERT INTO exp_prog VALUES (1, 'a'), (2, 'b');")
        .await
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let out_path = dir.path().join("out.csv");
    let out_str = out_path.to_str().unwrap().to_string();

    let events: Arc<Mutex<Vec<TransferProgress>>> = Arc::new(Mutex::new(Vec::new()));
    let events_clone = events.clone();

    let opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: Some("exp_prog_job".to_string()),
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let res = export_data_with_progress_impl(
        &conn,
        "SELECT * FROM exp_prog",
        &out_str,
        &opts,
        Some(move |p: TransferProgress| {
            events_clone.lock().unwrap().push(p);
        }),
    )
    .await
    .expect("export with progress");
    assert_eq!(res.total_rows, 2);

    {
        let captured = events.lock().unwrap();
        assert!(!captured.is_empty());
        assert!(captured.iter().any(|p| p.percent.is_some()));
        let last = captured.last().unwrap();
        assert_eq!(last.status, "done");
        assert_eq!(last.percent, Some(100.0));
        assert_eq!(last.rows_processed, Some(2));
        assert!(last.bytes_written.unwrap_or(0) > 0);
        assert_eq!(last.job_id.as_deref(), Some("exp_prog_job"));
    }

    // Now test partial file cleanup on cancellation
    let cancel_path = dir.path().join("cancelled.csv");
    let cancel_str = cancel_path.to_str().unwrap().to_string();
    let cancel_job = "exp_cancel_cleanup";
    register_cancellation_token(cancel_job);
    trigger_cancellation(cancel_job);

    let cancel_opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: Some(cancel_job.to_string()),
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };
    let err = export_data_with_progress_impl(
        &conn,
        "SELECT * FROM exp_prog",
        &cancel_str,
        &cancel_opts,
        None::<fn(TransferProgress)>,
    )
    .await
    .expect_err("cancelled export must err");
    assert!(err.to_string().contains("cancelled"));
    assert!(
        !cancel_path.exists(),
        "Partially created export file must be removed on cancellation"
    );
}

// ============================================================================
// Issue #170: Multi-mode import, checkpoint/resume, bisect skip, MSSQL clamp
// ============================================================================

#[test]
fn test_clamp_import_batch_size_mssql_vs_other() {
    use crate::services::data_transfer::clamp_import_batch_size;
    assert_eq!(clamp_import_batch_size(Some(2000), "mssql"), 1000);
    assert_eq!(clamp_import_batch_size(Some(1500), "mssql"), 1000);
    assert_eq!(clamp_import_batch_size(Some(500), "mssql"), 500);
    assert_eq!(clamp_import_batch_size(Some(2000), "postgres"), 2000);
    assert_eq!(clamp_import_batch_size(Some(5000), "sqlite"), 2000);
}

#[tokio::test]
async fn test_import_chunked_mode_and_checkpoint_resume() {
    use crate::models::ImportMode;
    use crate::services::transfer_checkpoint::{
        checkpoint_file_path, save_checkpoint, ImportCheckpoint,
    };

    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE chunked_t (id INTEGER PRIMARY KEY, val TEXT);")
        .await
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("chunked.csv");
    std::fs::write(&csv_path, "id,val\n1,a\n2,b\n3,c\n4,d\n5,e\n").unwrap();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "val".to_string(),
                target_column: "val".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(2),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: Some(ImportMode::Chunked),
        chunk_commit_rows: Some(2),
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(
        &conn,
        "chunked_t",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("chunked import");
    assert_eq!(res.imported_rows, 5);
    assert!(
        !checkpoint_file_path(csv_path.to_str().unwrap()).exists(),
        "Checkpoint should be removed on completion"
    );

    // Test resume from checkpoint: simulate 3 rows already committed
    conn.execute_query("DELETE FROM chunked_t WHERE id > 3;")
        .await
        .unwrap();
    save_checkpoint(
        csv_path.to_str().unwrap(),
        &ImportCheckpoint {
            file_path: csv_path.to_str().unwrap().to_string(),
            table: "chunked_t".to_string(),
            committed_rows: 3,
            imported_rows: 3,
            skipped_rows: 0,
            file_size: 0,
            mtime_epoch: 0,
        },
    )
    .unwrap();

    let mut resume_opts = options.clone();
    resume_opts.resume_from_checkpoint = Some(true);
    let res2 = import_data_impl(
        &conn,
        "chunked_t",
        &resume_opts,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("resumed import");
    assert_eq!(res2.imported_rows, 5);
    let cnt = conn
        .execute_query("SELECT COUNT(*) FROM chunked_t;")
        .await
        .unwrap();
    assert_eq!(cnt.rows[0][0], CellValue::Integer(5));
}

#[tokio::test]
async fn test_import_staging_mode() {
    use crate::models::ImportMode;

    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE staging_t (id INTEGER PRIMARY KEY, name TEXT);")
        .await
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("staging.csv");
    std::fs::write(&csv_path, "id,name\n1,Alice\n2,Bob\n3,Charlie\n").unwrap();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "name".to_string(),
                target_column: "name".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(2),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: Some(ImportMode::Staging),
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(
        &conn,
        "staging_t",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("staging import");
    assert_eq!(res.imported_rows, 3);
    let cnt = conn
        .execute_query("SELECT COUNT(*) FROM staging_t;")
        .await
        .unwrap();
    assert_eq!(cnt.rows[0][0], CellValue::Integer(3));
}

#[tokio::test]
async fn test_import_bisect_skip_isolates_bad_rows_efficiently() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;

    let query_count = Arc::new(AtomicUsize::new(0));
    let conn = MockCancelConn {
        cancel_called: Arc::new(AtomicBool::new(false)),
        query_count: query_count.clone(),
        fail_on_batch: true,
    };

    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("bisect.csv");
    let mut csv_body = String::from("id,name\n");
    for i in 1..=32 {
        if i == 17 {
            csv_body.push_str(&format!("{},bad_row\n", i));
        } else {
            csv_body.push_str(&format!("{},ok_{}\n", i, i));
        }
    }
    std::fs::write(&csv_path, csv_body).unwrap();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "name".to_string(),
                target_column: "name".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Skip,
        batch_size: Some(32),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(
        &conn,
        "bisect_t",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("bisect skip import");
    assert_eq!(res.imported_rows, 31);
    assert_eq!(res.skipped_rows, 1);

    // Bisect on 32 rows with 1 bad row (including BEGIN/SAVEPOINT/RELEASE/COMMIT) should execute
    // far fewer than linear per-row savepoint queries (>96 queries)
    let calls = query_count.load(Ordering::SeqCst);
    assert!(
        calls < 55,
        "Bisect should isolate 1 bad row in O(log N) queries, took {} queries",
        calls
    );

    let rejects_path = res.rejects_file_path.expect("rejects file should exist");
    let rejects_content = std::fs::read_to_string(&rejects_path).unwrap();
    assert!(rejects_content.contains("bad_row"));
}

// ============================================================================
// Issue #171: Async on-the-fly Gzip & Zstd compression export/import
// ============================================================================

#[tokio::test]
async fn test_export_and_import_gzip_and_zstd_on_the_fly() {
    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE comp_src (id INTEGER, label TEXT);")
        .await
        .unwrap();
    conn.execute_query("INSERT INTO comp_src VALUES (1, 'alpha'), (2, 'beta'), (3, 'gamma');")
        .await
        .unwrap();

    conn.execute_query("CREATE TABLE comp_dst_gz (id INTEGER, label TEXT);")
        .await
        .unwrap();
    conn.execute_query("CREATE TABLE comp_dst_zst (id INTEGER, label TEXT);")
        .await
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let gz_path = dir.path().join("data.csv.gz");
    let zst_path = dir.path().join("data.csv.zst");

    let gz_opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let exp_gz = export_data_impl(
        &conn,
        "SELECT * FROM comp_src",
        gz_path.to_str().unwrap(),
        &gz_opts,
    )
    .await
    .expect("export .csv.gz");
    assert_eq!(exp_gz.total_rows, 3);
    // Gzip magic bytes 0x1f 0x8b
    let gz_bytes = std::fs::read(&gz_path).unwrap();
    assert!(gz_bytes.starts_with(&[0x1f, 0x8b]));

    let exp_zst = export_data_impl(
        &conn,
        "SELECT * FROM comp_src",
        zst_path.to_str().unwrap(),
        &gz_opts,
    )
    .await
    .expect("export .csv.zst");
    assert_eq!(exp_zst.total_rows, 3);
    // Zstd magic bytes 0x28 0xb5 0x2f 0xfd
    let zst_bytes = std::fs::read(&zst_path).unwrap();
    assert!(zst_bytes.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]));

    // Preview compressed files directly
    let prev_gz =
        crate::services::data_transfer::preview_import_file_impl(gz_path.to_str().unwrap(), None)
            .expect("preview gz");
    assert_eq!(prev_gz.headers, vec!["id", "label"]);
    assert_eq!(prev_gz.preview_rows.len(), 3);

    let prev_zst =
        crate::services::data_transfer::preview_import_file_impl(zst_path.to_str().unwrap(), None)
            .expect("preview zst");
    assert_eq!(prev_zst.headers, vec!["id", "label"]);
    assert_eq!(prev_zst.preview_rows.len(), 3);

    // Import directly from .csv.gz and .csv.zst
    let mappings = vec![
        ColumnMapping {
            source_column: "id".to_string(),
            target_column: "id".to_string(),
            target_type: Some("INTEGER".to_string()),
        },
        ColumnMapping {
            source_column: "label".to_string(),
            target_column: "label".to_string(),
            target_type: Some("TEXT".to_string()),
        },
    ];

    let imp_gz = import_data_impl(
        &conn,
        "comp_dst_gz",
        &ImportOptions {
            file_path: gz_path.to_str().unwrap().to_string(),
            format: TransferFormat::Csv,
            delimiter: Some(','),
            has_headers: true,
            column_mappings: mappings.clone(),
            error_policy: ImportErrorPolicy::Abort,
            batch_size: Some(10),
            treat_empty_as_null: None,
            job_id: None,
            import_mode: None,
            chunk_commit_rows: None,
            resume_from_checkpoint: None,
            use_native_copy: None,
        },
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("import .csv.gz");
    assert_eq!(imp_gz.imported_rows, 3);

    let imp_zst = import_data_impl(
        &conn,
        "comp_dst_zst",
        &ImportOptions {
            file_path: zst_path.to_str().unwrap().to_string(),
            format: TransferFormat::Csv,
            delimiter: Some(','),
            has_headers: true,
            column_mappings: mappings,
            error_policy: ImportErrorPolicy::Abort,
            batch_size: Some(10),
            treat_empty_as_null: None,
            job_id: None,
            import_mode: None,
            chunk_commit_rows: None,
            resume_from_checkpoint: None,
            use_native_copy: None,
        },
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("import .csv.zst");
    assert_eq!(imp_zst.imported_rows, 3);
}

#[tokio::test]
async fn test_import_probes_target_types_when_none_provided() {
    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE probed_items (id INTEGER, price REAL);")
        .await
        .expect("create table");

    let mut temp_csv = NamedTempFile::new().expect("temp csv");
    writeln!(temp_csv, "id,price").unwrap();
    writeln!(temp_csv, "1,12.5").unwrap();
    writeln!(temp_csv, "not_an_int,25.0").unwrap();
    temp_csv.flush().unwrap();

    // Even with target_type: None (e.g. legacy or unannotated mapping), backend must probe schema types
    // and catch the invalid integer instead of silently converting to NULL or text.
    let options = ImportOptions {
        file_path: temp_csv.path().to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "price".to_string(),
                target_column: "price".to_string(),
                target_type: None,
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let err = import_data_impl(
        &conn,
        "probed_items",
        &options,
        "sqlite",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect_err("dirty integer must be rejected via probed table metadata");
    let msg = err.to_string();
    assert!(msg.contains("Row 2"), "Expected Row 2 in error: {}", msg);
    assert!(
        msg.contains("not_an_int"),
        "Expected invalid value in error: {}",
        msg
    );
}

#[tokio::test]
async fn test_import_chunked_skip_uses_savepoint_and_keeps_valid_rows() {
    use crate::models::ImportMode;
    use std::sync::{Arc, Mutex};

    struct SavepointPgSimConn {
        executed: Arc<Mutex<Vec<String>>>,
        aborted: Arc<std::sync::atomic::AtomicBool>,
    }

    #[async_trait::async_trait]
    impl DatabaseConnection for SavepointPgSimConn {
        async fn test_connection(&self) -> Result<u64, crate::error::AppError> {
            Ok(1)
        }
        async fn execute_query(&self, sql: &str) -> Result<QueryResult, crate::error::AppError> {
            self.executed.lock().unwrap().push(sql.to_string());
            if sql == "BEGIN" || sql == "COMMIT" || sql == "ROLLBACK" {
                self.aborted
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                return Ok(QueryResult::empty());
            }
            if sql.starts_with("ROLLBACK TO SAVEPOINT") {
                self.aborted
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                return Ok(QueryResult::empty());
            }
            if sql.starts_with("SAVEPOINT") || sql.starts_with("RELEASE SAVEPOINT") {
                return Ok(QueryResult::empty());
            }
            if self.aborted.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(crate::error::AppError::Database(
                    "current transaction is aborted (25P02)".to_string(),
                ));
            }
            if sql.contains("bad_dup") {
                self.aborted
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                return Err(crate::error::AppError::Database(
                    "duplicate key value violates unique constraint".to_string(),
                ));
            }
            Ok(QueryResult::new(vec![], vec![], 1, Some(1)))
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
        async fn fetch_schema_tree(
            &self,
        ) -> Result<Vec<crate::drivers::SchemaNode>, crate::error::AppError> {
            Ok(vec![])
        }
        async fn commit(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn cancel(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
    }

    let executed = Arc::new(Mutex::new(Vec::new()));
    let conn = SavepointPgSimConn {
        executed: executed.clone(),
        aborted: Arc::new(std::sync::atomic::AtomicBool::new(false)),
    };

    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("chunked_skip.csv");
    std::fs::write(&csv_path, "id,val\n1,ok1\n2,bad_dup\n3,ok2\n4,ok3\n").unwrap();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "val".to_string(),
                target_column: "val".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Skip,
        batch_size: Some(4),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: Some(ImportMode::Chunked),
        chunk_commit_rows: Some(100),
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(
        &conn,
        "pg_tbl",
        &options,
        "postgres",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect("chunked skip mode must recover from DB error via SAVEPOINT");
    assert_eq!(res.imported_rows, 3);
    assert_eq!(res.skipped_rows, 1);

    let queries = executed.lock().unwrap();
    assert!(queries.iter().any(|q| q == "SAVEPOINT sp_dc_batch;"));
    assert!(queries
        .iter()
        .any(|q| q == "ROLLBACK TO SAVEPOINT sp_dc_batch;"));
    assert!(queries
        .iter()
        .any(|q| q == "RELEASE SAVEPOINT sp_dc_batch;"));
    assert!(queries.iter().any(|q| q == "COMMIT" || q == "COMMIT;"));
}

#[tokio::test]
async fn test_import_chunked_skip_aborts_when_savepoint_fails() {
    use crate::models::ImportMode;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    struct FailingSavepointConn {
        bulk_calls: Arc<AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl DatabaseConnection for FailingSavepointConn {
        async fn test_connection(&self) -> Result<u64, crate::error::AppError> {
            Ok(1)
        }
        async fn execute_query(&self, sql: &str) -> Result<QueryResult, crate::error::AppError> {
            if sql.starts_with("SAVEPOINT") {
                return Err(crate::error::AppError::Database(
                    "savepoint creation failed".to_string(),
                ));
            }
            Ok(QueryResult::empty())
        }
        async fn execute_bulk_sql(&self, _sql: &str) -> Result<u64, crate::error::AppError> {
            self.bulk_calls.fetch_add(1, Ordering::SeqCst);
            Ok(1)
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
        async fn fetch_schema_tree(
            &self,
        ) -> Result<Vec<crate::drivers::SchemaNode>, crate::error::AppError> {
            Ok(vec![])
        }
        async fn commit(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
        async fn cancel(&self) -> Result<(), crate::error::AppError> {
            Ok(())
        }
    }

    let bulk_calls = Arc::new(AtomicUsize::new(0));
    let conn = FailingSavepointConn {
        bulk_calls: bulk_calls.clone(),
    };
    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("sp_fail.csv");
    std::fs::write(&csv_path, "id,val\n1,a\n2,b\n").unwrap();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "val".to_string(),
                target_column: "val".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Skip,
        batch_size: Some(2),
        treat_empty_as_null: None,
        job_id: None,
        import_mode: Some(ImportMode::Chunked),
        chunk_commit_rows: Some(100),
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let err = import_data_impl(
        &conn,
        "pg_tbl",
        &options,
        "postgres",
        None::<fn(TransferProgress)>,
    )
    .await
    .expect_err("import must abort immediately when SAVEPOINT fails");
    assert!(err
        .to_string()
        .contains("Failed to create import savepoint"));
    assert_eq!(bulk_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn test_import_data_emits_percent_progress_from_file_row_count() {
    use std::sync::{Arc, Mutex};

    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE imp_prog (id INTEGER, name TEXT);")
        .await
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("imp_prog.csv");
    std::fs::write(&csv_path, "id,name\n1,Alice\n2,Bob\n3,Charlie\n").unwrap();

    let events: Arc<Mutex<Vec<TransferProgress>>> = Arc::new(Mutex::new(Vec::new()));
    let events_clone = events.clone();

    let options = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "name".to_string(),
                target_column: "name".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(2),
        treat_empty_as_null: None,
        job_id: Some("imp_prog_pct".to_string()),
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(
        &conn,
        "imp_prog",
        &options,
        "sqlite",
        Some(move |p: TransferProgress| {
            events_clone.lock().unwrap().push(p);
        }),
    )
    .await
    .expect("import with progress");
    assert_eq!(res.imported_rows, 3);

    let captured = events.lock().unwrap();
    assert!(captured.len() >= 2);
    // P-03: Progress percent is computed in a single pass from compressed/raw bytes read
    // (no full-file pre-scan for row count), and final "done" event reports exact total_rows.
    assert!(captured.iter().all(|p| p.percent.is_some()));
    let last = captured.last().unwrap();
    assert_eq!(last.status, "done");
    assert_eq!(last.total_rows, Some(3));
    assert_eq!(last.percent, Some(100.0));
}

#[tokio::test]
async fn test_json_import_preserves_null_vs_literal_null_string_and_empty() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE people (id INTEGER PRIMARY KEY, surname TEXT, bio TEXT);")
        .await
        .expect("create table");

    let mut tmp = NamedTempFile::new().expect("temp json");
    writeln!(
        tmp,
        r#"[
            {{"id": 1, "surname": "Null", "bio": null}},
            {{"id": 2, "surname": "NULL", "bio": ""}},
            {{"id": 3, "surname": null, "bio": "Null"}}
        ]"#
    )
    .unwrap();

    let options = ImportOptions {
        file_path: tmp.path().to_str().unwrap().to_string(),
        format: TransferFormat::Json,
        delimiter: None,
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("INTEGER".to_string()),
            },
            ColumnMapping {
                source_column: "surname".to_string(),
                target_column: "surname".to_string(),
                target_type: Some("TEXT".to_string()),
            },
            ColumnMapping {
                source_column: "bio".to_string(),
                target_column: "bio".to_string(),
                target_type: Some("TEXT".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: Some(false),
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(&conn, "people", &options, "sqlite", None::<fn(_)>)
        .await
        .expect("json import");
    assert_eq!(res.imported_rows, 3);

    let rows = conn
        .execute_query("SELECT id, surname, bio FROM people ORDER BY id;")
        .await
        .expect("select")
        .rows;
    assert_eq!(rows.len(), 3);
    // Row 1: "Null" stays Text("Null"), JSON null becomes SQL Null (NOT "")
    assert_eq!(rows[0][1], CellValue::Text("Null".to_string()));
    assert_eq!(rows[0][2], CellValue::Null);
    // Row 2: "NULL" stays Text("NULL"), "" stays Text("") when treat_empty_as_null=false
    assert_eq!(rows[1][1], CellValue::Text("NULL".to_string()));
    assert_eq!(rows[1][2], CellValue::Text("".to_string()));
    // Row 3: JSON null becomes SQL Null, "Null" stays Text("Null")
    assert_eq!(rows[2][1], CellValue::Null);
    assert_eq!(rows[2][2], CellValue::Text("Null".to_string()));
}

#[test]
fn test_parse_json_preview_streams_prefix_without_reading_entire_array() {
    // Feed a JSON array whose 6th element is intentionally malformed/unterminated.
    // Streaming preview stops after 5 objects and never buffers or parses the tail.
    let stream_json = concat!(
        "  [\n",
        r#"{"id": 1, "name": "a"},"#,
        r#"{"id": 2, "name": "b"},"#,
        r#"{"id": 3, "name": "c"},"#,
        r#"{"id": 4, "name": "d"},"#,
        r#"{"id": 5, "name": "e"},"#,
        r#"{"id": 6, "broken": "#
    );
    let preview = parse_json_preview(stream_json.as_bytes()).expect("streaming json preview");
    assert_eq!(preview.preview_rows.len(), 5);
    assert_eq!(preview.headers, vec!["id", "name"]);
    assert_eq!(preview.preview_rows[4], vec!["5", "e"]);
}

#[tokio::test]
async fn test_copy_in_honors_mappings_empty_policy_checkpoint_and_propagates_decompression_errors()
{
    use crate::drivers::{Chunk, SchemaNode, StreamOutcome};
    use crate::error::AppError;
    use crate::services::transfer_checkpoint::{save_checkpoint, ImportCheckpoint};
    use async_trait::async_trait;
    use std::sync::{Arc, Mutex};

    struct MockCopyInConn {
        received: Arc<Mutex<Vec<u8>>>,
        received_has_headers: Arc<Mutex<Option<bool>>>,
        saw_err: Arc<Mutex<Option<String>>>,
    }

    #[async_trait]
    impl DatabaseConnection for MockCopyInConn {
        async fn test_connection(&self) -> Result<u64, AppError> {
            Ok(1)
        }
        async fn execute_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
            Ok(QueryResult::new(vec![], vec![], 0, None))
        }
        async fn fetch_table_data(
            &self,
            _s: Option<&str>,
            _t: &str,
            _l: u32,
            _o: u32,
            _f: Option<&str>,
            _sc: Option<&str>,
            _sd: Option<&str>,
        ) -> Result<QueryResult, AppError> {
            Ok(QueryResult::new(vec![], vec![], 0, None))
        }
        async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, AppError> {
            Ok(vec![])
        }
        async fn commit(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn cancel(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn stream_query(
            &self,
            _sql: &str,
            _chunk_rows: usize,
            _tx: tokio::sync::mpsc::Sender<Chunk>,
        ) -> Result<StreamOutcome, AppError> {
            Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            })
        }
        async fn copy_in_csv(
            &self,
            _table: &str,
            _columns: &[String],
            has_headers: bool,
            _delimiter: char,
            mut rx: tokio::sync::mpsc::Receiver<Result<Vec<u8>, AppError>>,
        ) -> Result<u64, AppError> {
            *self.received_has_headers.lock().unwrap() = Some(has_headers);
            let mut rows = 0u64;
            while let Some(item) = rx.recv().await {
                match item {
                    Ok(chunk) => {
                        rows += chunk.iter().filter(|&&b| b == b'\n').count() as u64;
                        self.received.lock().unwrap().extend_from_slice(&chunk);
                    }
                    Err(e) => {
                        *self.saw_err.lock().unwrap() = Some(e.to_string());
                        return Err(e);
                    }
                }
            }
            Ok(rows)
        }
    }

    // 1. Corrupt .gz file must propagate decompression error instead of returning Ok(0)
    let dir = tempfile::tempdir().unwrap();
    let bad_gz = dir.path().join("corrupt.csv.gz");
    std::fs::write(&bad_gz, b"NOT_VALID_GZIP_STREAM").unwrap();

    let mock_bad = MockCopyInConn {
        received: Arc::new(Mutex::new(Vec::new())),
        received_has_headers: Arc::new(Mutex::new(None)),
        saw_err: Arc::new(Mutex::new(None)),
    };
    let bad_opts = ImportOptions {
        file_path: bad_gz.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![ColumnMapping {
            source_column: "id".to_string(),
            target_column: "id".to_string(),
            target_type: None,
        }],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: Some(false),
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: Some(true),
    };
    let err = import_data_impl(&mock_bad, "items", &bad_opts, "postgres", None::<fn(_)>)
        .await
        .expect_err("corrupt gzip must fail COPY IN");
    assert!(!err.to_string().is_empty());

    // 2. Column mappings reordering, checkpoint resume, and treat_empty_as_null=false quoting
    let csv_path = dir.path().join("mapped.csv");
    std::fs::write(&csv_path, "extra,name,id\nx,AlreadyDone,1\ny,,2\nz,Bob,3\n").unwrap();
    let cp = ImportCheckpoint {
        file_path: csv_path.to_str().unwrap().to_string(),
        table: "items".to_string(),
        committed_rows: 1,
        imported_rows: 1,
        skipped_rows: 0,
        file_size: 0,
        mtime_epoch: 0,
    };
    save_checkpoint(csv_path.to_str().unwrap(), &cp).expect("save checkpoint");

    let received = Arc::new(Mutex::new(Vec::new()));
    let has_hdrs = Arc::new(Mutex::new(None));
    let mock_ok = MockCopyInConn {
        received: received.clone(),
        received_has_headers: has_hdrs.clone(),
        saw_err: Arc::new(Mutex::new(None)),
    };
    let ok_opts = ImportOptions {
        file_path: csv_path.to_str().unwrap().to_string(),
        format: TransferFormat::Csv,
        delimiter: Some(','),
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: None,
            },
            ColumnMapping {
                source_column: "name".to_string(),
                target_column: "name".to_string(),
                target_type: None,
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: Some(false),
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: Some(true),
        use_native_copy: Some(true),
    };

    let res = import_data_impl(&mock_ok, "items", &ok_opts, "postgres", None::<fn(_)>)
        .await
        .expect("mapped COPY IN");
    // 1 previously committed + 2 newly copied = 3
    assert_eq!(res.imported_rows, 3);
    assert_eq!(*has_hdrs.lock().unwrap(), Some(false));
    let sent = String::from_utf8(received.lock().unwrap().clone()).unwrap();
    assert!(
        !sent.contains("AlreadyDone"),
        "checkpoint row 1 must be skipped"
    );
    assert!(
        sent.contains("\"2\",\"\""),
        "treat_empty_as_null=false must emit quoted empty string so PG COPY preserves '': {}",
        sent
    );
    assert!(sent.contains("\"3\",\"Bob\""));
}

#[tokio::test]
async fn test_import_integer_type_matching_does_not_misclassify_point_multipoint_or_interval() {
    use crate::services::data_transfer::format_sql_literal_with_options;

    // 1. Direct format_sql_literal_with_options checks (Raw / CSV path)
    assert_eq!(
        format_sql_literal_with_options("POINT(1 2)", Some("POINT"), false, "postgres").unwrap(),
        "'POINT(1 2)'"
    );
    assert_eq!(
        format_sql_literal_with_options(
            "MULTIPOINT((0 0), (1 1))",
            Some("MULTIPOINT"),
            false,
            "postgres"
        )
        .unwrap(),
        "'MULTIPOINT((0 0), (1 1))'"
    );
    assert_eq!(
        format_sql_literal_with_options("1 day 02:00:00", Some("INTERVAL"), false, "postgres")
            .unwrap(),
        "'1 day 02:00:00'"
    );
    // True integer types still parse and validate as integers
    assert_eq!(
        format_sql_literal_with_options("42", Some("INT(11)"), false, "mysql").unwrap(),
        "42"
    );
    assert_eq!(
        format_sql_literal_with_options("99", Some("BIGINT UNSIGNED"), false, "mysql").unwrap(),
        "99"
    );
    assert!(
        format_sql_literal_with_options("not_an_int", Some("SMALLSERIAL"), false, "postgres")
            .is_err()
    );

    // 2. End-to-end JSON string import (format_import_cell_with_options JsonString path)
    let conn = SqliteConnection::open_in_memory().expect("sqlite");
    conn.execute_query("CREATE TABLE geo_events (id INTEGER, loc TEXT, multi TEXT, dur TEXT);")
        .await
        .expect("create table");

    let dir = tempfile::tempdir().expect("tempdir");
    let json_path = dir.path().join("geo.json");
    std::fs::write(
        &json_path,
        r#"[
            {"id": "10", "loc": "POINT(10 20)", "multi": "MULTIPOINT((0 0), (1 1))", "dur": "2 hours"}
        ]"#,
    )
    .expect("write json");

    let opts = ImportOptions {
        file_path: json_path.to_str().unwrap().to_string(),
        format: TransferFormat::Json,
        delimiter: None,
        has_headers: true,
        column_mappings: vec![
            ColumnMapping {
                source_column: "id".to_string(),
                target_column: "id".to_string(),
                target_type: Some("BIGINT UNSIGNED".to_string()),
            },
            ColumnMapping {
                source_column: "loc".to_string(),
                target_column: "loc".to_string(),
                target_type: Some("POINT".to_string()),
            },
            ColumnMapping {
                source_column: "multi".to_string(),
                target_column: "multi".to_string(),
                target_type: Some("MULTIPOINT".to_string()),
            },
            ColumnMapping {
                source_column: "dur".to_string(),
                target_column: "dur".to_string(),
                target_type: Some("INTERVAL".to_string()),
            },
        ],
        error_policy: ImportErrorPolicy::Abort,
        batch_size: Some(10),
        treat_empty_as_null: Some(false),
        job_id: None,
        import_mode: None,
        chunk_commit_rows: None,
        resume_from_checkpoint: None,
        use_native_copy: None,
    };

    let res = import_data_impl(&conn, "geo_events", &opts, "sqlite", None::<fn(_)>)
        .await
        .expect("JSON import with POINT/MULTIPOINT/INTERVAL target types must succeed");
    assert_eq!(res.imported_rows, 1);

    let rows = conn
        .execute_query("SELECT id, loc, multi, dur FROM geo_events;")
        .await
        .unwrap();
    assert_eq!(rows.rows.len(), 1);
    assert_eq!(rows.rows[0][0], CellValue::Integer(10));
    assert_eq!(rows.rows[0][1], CellValue::Text("POINT(10 20)".to_string()));
    assert_eq!(
        rows.rows[0][2],
        CellValue::Text("MULTIPOINT((0 0), (1 1))".to_string())
    );
    assert_eq!(rows.rows[0][3], CellValue::Text("2 hours".to_string()));
}

#[test]
fn test_csv_formula_neutralization_helper_and_writer() {
    use crate::services::data_transfer::neutralize_csv_formula;

    // Dangerous prefixes: =, +, -, @, \t, \r, and leading whitespace before formula trigger
    assert_eq!(neutralize_csv_formula("=SUM(A1:A2)"), "'=SUM(A1:A2)");
    assert_eq!(
        neutralize_csv_formula("+cmd|' /C calc'!A0"),
        "'+cmd|' /C calc'!A0"
    );
    assert_eq!(neutralize_csv_formula("-2+3+cmd"), "'-2+3+cmd");
    assert_eq!(neutralize_csv_formula("@SUM(1+1)"), "'@SUM(1+1)");
    assert_eq!(neutralize_csv_formula("\t=1+1"), "'\t=1+1");
    assert_eq!(neutralize_csv_formula("\r=1+1"), "'\r=1+1");
    assert_eq!(neutralize_csv_formula("  =1+1"), "'  =1+1");
    assert_eq!(neutralize_csv_formula("\n+1+1"), "'\n+1+1");

    // Safe values and empty strings remain untouched
    assert_eq!(neutralize_csv_formula("Alice"), "Alice");
    assert_eq!(neutralize_csv_formula("12345"), "12345");
    assert_eq!(neutralize_csv_formula(""), "");

    // Export QueryResult to CSV: dangerous headers and text/bytes cells are neutralized,
    // while numeric Integer/Float/Json-number cells preserve their numeric values.
    let query_result = QueryResult::new(
        vec![
            ColumnMeta::new("id", "INTEGER", false),
            ColumnMeta::new("=evil_header", "TEXT", true),
            ColumnMeta::new("amount", "REAL", true),
            ColumnMeta::new("payload", "BLOB", true),
            ColumnMeta::new("meta", "JSON", true),
        ],
        vec![
            vec![
                CellValue::Integer(-42),
                CellValue::Text("=HYPERLINK(\"http://evil\",\"click\")".to_string()),
                CellValue::Float(-3.5),
                CellValue::Bytes("+abc123".to_string()),
                CellValue::Json(serde_json::json!(-99)),
            ],
            vec![
                CellValue::Integer(2),
                CellValue::Text("+1+1".to_string()),
                CellValue::Float(10.0),
                CellValue::Bytes("safeBase64==".to_string()),
                CellValue::Json(serde_json::json!({"k": "v"})),
            ],
            vec![
                CellValue::Integer(3),
                CellValue::Text("-cmd|' /C calc'!A0".to_string()),
                CellValue::Null,
                CellValue::Text("@SUM(1,2)".to_string()),
                CellValue::Text("\t=2+2".to_string()),
            ],
        ],
        1,
        None,
    );

    let tmp = NamedTempFile::new().expect("temp csv");
    let path = tmp.path().to_str().unwrap().to_string();
    let options = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let conn = StaticExportMockConn(query_result);
    let rt = tokio::runtime::Runtime::new().expect("rt");
    let res = rt
        .block_on(export_data_impl(&conn, "SELECT * FROM t", &path, &options))
        .expect("export csv");
    assert_eq!(res.total_rows, 3);
    let buf = std::fs::read(&path).expect("read csv");

    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_reader(buf.as_slice());
    let records: Vec<Vec<String>> = rdr
        .records()
        .map(|r| r.unwrap().iter().map(|s| s.to_string()).collect())
        .collect();
    assert_eq!(records.len(), 4);

    // Header row
    assert_eq!(
        records[0],
        vec!["id", "'=evil_header", "amount", "payload", "meta"]
    );
    // Row 1: negative Integer/Float/Json number stay numeric; Text and Bytes starting with formula chars neutralized
    assert_eq!(
        records[1],
        vec![
            "-42",
            "'=HYPERLINK(\"http://evil\",\"click\")",
            "-3.5",
            "'+abc123",
            "-99"
        ]
    );
    // Row 2
    assert_eq!(
        records[2],
        vec!["2", "'+1+1", "10", "safeBase64==", "{\"k\":\"v\"}"]
    );
    // Row 3
    assert_eq!(
        records[3],
        vec!["3", "'-cmd|' /C calc'!A0", "", "'@SUM(1,2)", "'\t=2+2"]
    );
}

#[tokio::test]
async fn test_streaming_csv_export_and_rejects_neutralize_formula_injection() {
    use crate::services::transfer_checkpoint::RejectsWriter;

    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query("CREATE TABLE formulas (id INTEGER, note TEXT, balance REAL);")
        .await
        .expect("create table");
    conn.execute_query(
        "INSERT INTO formulas VALUES (-1, '=CMD|'' /C calc''!A0', -12.5), (2, '@SUM(A1:A2)', 5.0), (3, '  +1+1', 0.0);",
    )
    .await
    .expect("insert rows");

    let temp_csv = NamedTempFile::new().expect("temp csv");
    let csv_path = temp_csv.path().to_str().unwrap().to_string();
    let opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let res = export_data_impl(
        &conn,
        "SELECT id, note AS \"+note\", balance FROM formulas ORDER BY id;",
        &csv_path,
        &opts,
    )
    .await
    .expect("streaming csv export");
    assert_eq!(res.total_rows, 3);

    let exported = std::fs::read(&csv_path).expect("read csv");
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_reader(exported.as_slice());
    let records: Vec<Vec<String>> = rdr
        .records()
        .map(|r| r.unwrap().iter().map(|s| s.to_string()).collect())
        .collect();
    assert_eq!(records[0], vec!["id", "'+note", "balance"]);
    assert_eq!(records[1], vec!["-1", "'=CMD|' /C calc'!A0", "-12.5"]);
    assert_eq!(records[2], vec!["2", "'@SUM(A1:A2)", "5"]);
    assert_eq!(records[3], vec!["3", "'  +1+1", "0"]);

    // Verify RejectsWriter also neutralizes formula-prefixed headers and cells
    let dir = tempfile::tempdir().unwrap();
    let import_path = dir.path().join("untrusted.csv");
    let mut rejects = RejectsWriter::new(
        import_path.to_str().unwrap(),
        vec!["=hdr".to_string(), "val".to_string()],
    );
    rejects
        .write_reject(
            1,
            "=bad_reason",
            &["=EXEC()".to_string(), "+2+2".to_string()],
        )
        .expect("write reject");
    let rejects_path = rejects.finish().expect("finish").expect("path");
    let rejects_bytes = std::fs::read(&rejects_path).unwrap();
    let mut rrdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_reader(rejects_bytes.as_slice());
    let rrecords: Vec<Vec<String>> = rrdr
        .records()
        .map(|r| r.unwrap().iter().map(|s| s.to_string()).collect())
        .collect();
    assert_eq!(
        rrecords[0],
        vec!["row_number", "reject_reason", "'=hdr", "val"]
    );
    assert_eq!(rrecords[1], vec!["1", "'=bad_reason", "'=EXEC()", "'+2+2"]);
}

#[tokio::test]
async fn test_native_copy_out_csv_neutralizes_formulas_and_buffers_split_multiline_records() {
    use crate::drivers::{Chunk, SchemaNode, StreamOutcome};
    use crate::error::AppError;
    use async_trait::async_trait;

    struct MockCopyOutConn {
        chunks: Vec<Vec<u8>>,
    }

    #[async_trait]
    impl DatabaseConnection for MockCopyOutConn {
        async fn test_connection(&self) -> Result<u64, AppError> {
            Ok(0)
        }
        async fn execute_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
            Ok(QueryResult::new(vec![], vec![], 0, None))
        }
        async fn fetch_table_data(
            &self,
            _s: Option<&str>,
            _t: &str,
            _l: u32,
            _o: u32,
            _f: Option<&str>,
            _sc: Option<&str>,
            _sd: Option<&str>,
        ) -> Result<QueryResult, AppError> {
            Ok(QueryResult::new(vec![], vec![], 0, None))
        }
        async fn fetch_schema_tree(&self) -> Result<Vec<SchemaNode>, AppError> {
            Ok(vec![])
        }
        async fn commit(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn rollback(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn cancel(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn stream_query(
            &self,
            _sql: &str,
            _chunk_rows: usize,
            _tx: tokio::sync::mpsc::Sender<Chunk>,
        ) -> Result<StreamOutcome, AppError> {
            Ok(StreamOutcome {
                rows_sent: 0,
                stopped_early: false,
            })
        }
        async fn copy_out_csv(
            &self,
            _sql_or_table: &str,
            _include_headers: bool,
            _delimiter: char,
            tx: tokio::sync::mpsc::Sender<Vec<u8>>,
        ) -> Result<(), AppError> {
            for chunk in &self.chunks {
                tx.send(chunk.clone())
                    .await
                    .map_err(|e| AppError::Other(e.to_string()))?;
            }
            Ok(())
        }
    }

    // Raw CSV payload containing formula-prefixed header & cells, finite negative numbers,
    // doubled quotes, and a quoted multiline field — deliberately split across awkward
    // byte boundaries (mid-field, mid-multiline, mid-escaped-quote, and trailing non-\n row).
    let raw_csv = concat!(
        "id,\"=evil_hdr\",amount,note\n",
        "-42,\"=line1\n\"\"quoted\"\"\nline3\",-12.5,\"+cmd|' /C calc'!A0\"\n",
        "2,\"-1+1\",0,\"@SUM(1,2)\"\n",
        "3,\"\t=tab\",100,\"  =spaced\""
    );

    // Slice into arbitrary small chunks (7 bytes each) to stress record-boundary buffering
    let chunks: Vec<Vec<u8>> = raw_csv.as_bytes().chunks(7).map(|c| c.to_vec()).collect();
    let mock = MockCopyOutConn { chunks };

    let temp_csv = NamedTempFile::new().expect("temp csv");
    let csv_path = temp_csv.path().to_str().unwrap().to_string();
    let opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: Some(true),
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };

    let res = export_data_impl(&mock, "SELECT * FROM mock_copy", &csv_path, &opts)
        .await
        .expect("native copy_out_csv export must succeed");

    // Must count exact logical data rows (3), NOT raw newline bytes (5)
    assert_eq!(res.total_rows, 3);

    let exported = std::fs::read(&csv_path).expect("read exported csv");
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_reader(exported.as_slice());
    let records: Vec<Vec<String>> = rdr
        .records()
        .map(|r| r.unwrap().iter().map(|s| s.to_string()).collect())
        .collect();
    assert_eq!(records.len(), 4);
    assert_eq!(records[0], vec!["id", "'=evil_hdr", "amount", "note"]);
    assert_eq!(
        records[1],
        vec![
            "-42",
            "'=line1\n\"quoted\"\nline3",
            "-12.5",
            "'+cmd|' /C calc'!A0"
        ]
    );
    assert_eq!(records[2], vec!["2", "'-1+1", "0", "'@SUM(1,2)"]);
    assert_eq!(records[3], vec!["3", "'\t=tab", "100", "'  =spaced"]);
}

#[test]
fn test_quote_identifier_and_table_name_mssql_three_part() {
    use crate::services::data_transfer::{quote_identifier, quote_table_name};

    assert_eq!(quote_identifier("Orders", "mssql"), "[Orders]");
    assert_eq!(quote_identifier("a]b", "mssql"), "[a]]b]");
    assert_eq!(quote_identifier("users", "mariadb"), "`users`");
    assert_eq!(quote_identifier("users", "postgres"), "\"users\"");

    assert_eq!(
        quote_table_name("Sales.dbo.Orders", "mssql"),
        "[Sales].[dbo].[Orders]"
    );
    assert_eq!(quote_table_name("dbo.Orders", "mssql"), "[dbo].[Orders]");
    assert_eq!(quote_table_name("Orders", "mssql"), "[Orders]");
    assert_eq!(
        quote_table_name("Sales.dbo.Orders", "postgres"),
        "\"Sales\".\"dbo\".\"Orders\""
    );
    assert_eq!(quote_table_name(".dbo", "mssql"), "[.dbo]");
    assert_eq!(quote_table_name("Sales.", "mssql"), "[Sales.]");

    let sql = generate_batch_insert_sql(
        "Sales.dbo.Orders",
        &["id".to_string(), "name".to_string()],
        &[vec!["1".to_string(), "Alice".to_string()]],
        "mssql",
    );
    assert!(
        sql.starts_with("INSERT INTO [Sales].[dbo].[Orders] ([id], [name]) VALUES"),
        "Expected 3-part bracket-quoted INSERT INTO, got:\n{sql}"
    );
}

#[tokio::test]
async fn test_streaming_export_sql_format_with_filter_and_quoting() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query(
        "CREATE TABLE payments (id INTEGER PRIMARY KEY, method TEXT, amount INTEGER);",
    )
    .await
    .expect("create table");
    conn.execute_query(
        "INSERT INTO payments (id, method, amount) VALUES (1, 'CASH', 1000), (2, 'CARD', 2500), (3, 'CASH', 7000);",
    )
    .await
    .expect("insert rows");

    let temp_sql = NamedTempFile::new().expect("temp sql");
    let sql_path = temp_sql.path().to_str().unwrap().to_string();

    let opts = ExportOptions {
        format: TransferFormat::Sql,
        delimiter: None,
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: Some("payments".to_string()),
        schema_name: Some("POS".to_string()),
        mask_pii: None,
        mask_rules: None,
    };

    let res = export_data_impl(
        &conn,
        "SELECT * FROM payments WHERE method = 'CASH' ORDER BY id",
        &sql_path,
        &opts,
    )
    .await
    .expect("streaming sql export");

    assert_eq!(res.total_rows, 2);
    let content = std::fs::read_to_string(&sql_path).expect("read exported sql");
    assert!(content
        .contains("INSERT INTO \"POS\".\"payments\" (\"id\", \"method\", \"amount\") VALUES"));
    assert!(content.contains("(1, 'CASH', 1000)"));
    assert!(content.contains("(3, 'CASH', 7000)"));
    assert!(!content.contains("CARD"));
}

#[tokio::test]
async fn test_export_data_opt_in_pii_masking_csv_json_sql() {
    let conn = SqliteConnection::open_in_memory().expect("open sqlite");
    conn.execute_query(
        "CREATE TABLE pii_users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, password TEXT, phone TEXT);",
    )
    .await
    .expect("create table");
    conn.execute_query(
        "INSERT INTO pii_users (id, name, email, password, phone) VALUES (1, 'Alice', 'alice@example.com', 'S3cr3tPass!', '0812345678');",
    )
    .await
    .expect("insert row");

    // 1. Default (mask_pii = None) -> raw PII values exported
    let raw_csv = NamedTempFile::new().expect("raw csv");
    let raw_opts = ExportOptions {
        format: TransferFormat::Csv,
        delimiter: Some(','),
        include_headers: true,
        json_structure: None,
        job_id: None,
        use_native_copy: None,
        total_rows: None,
        table_name: None,
        schema_name: None,
        mask_pii: None,
        mask_rules: None,
    };
    export_data_impl(
        &conn,
        "SELECT * FROM pii_users",
        raw_csv.path().to_str().unwrap(),
        &raw_opts,
    )
    .await
    .expect("raw csv export");
    let raw_str = std::fs::read_to_string(raw_csv.path()).unwrap();
    assert!(raw_str.contains("alice@example.com"));
    assert!(raw_str.contains("S3cr3tPass!"));

    // 2. Opt-in CSV (mask_pii = Some(true)) -> sensitive columns masked, id/name preserved
    let masked_csv = NamedTempFile::new().expect("masked csv");
    let mut masked_opts = raw_opts.clone();
    masked_opts.mask_pii = Some(true);
    export_data_impl(
        &conn,
        "SELECT * FROM pii_users",
        masked_csv.path().to_str().unwrap(),
        &masked_opts,
    )
    .await
    .expect("masked csv export");
    let masked_csv_str = std::fs::read_to_string(masked_csv.path()).unwrap();
    assert!(masked_csv_str.contains("1,Alice,"));
    assert!(masked_csv_str.contains("a•••e@example.com"));
    assert!(masked_csv_str.contains("••••••••"));
    assert!(masked_csv_str.contains("••••••5678"));
    assert!(!masked_csv_str.contains("S3cr3tPass!"));
    assert!(!masked_csv_str.contains("alice@example.com"));

    // 3. Opt-in JSON (mask_pii = Some(true))
    let masked_json = NamedTempFile::new().expect("masked json");
    masked_opts.format = TransferFormat::Json;
    masked_opts.json_structure = Some(JsonStructure::Array);
    export_data_impl(
        &conn,
        "SELECT * FROM pii_users",
        masked_json.path().to_str().unwrap(),
        &masked_opts,
    )
    .await
    .expect("masked json export");
    let masked_json_str = std::fs::read_to_string(masked_json.path()).unwrap();
    assert!(!masked_json_str.contains("S3cr3tPass!"));
    assert!(masked_json_str.contains("a•••e@example.com"));

    // 4. Opt-in SQL (mask_pii = Some(true))
    let masked_sql = NamedTempFile::new().expect("masked sql");
    masked_opts.format = TransferFormat::Sql;
    masked_opts.table_name = Some("pii_users".to_string());
    export_data_impl(
        &conn,
        "SELECT * FROM pii_users",
        masked_sql.path().to_str().unwrap(),
        &masked_opts,
    )
    .await
    .expect("masked sql export");
    let masked_sql_str = std::fs::read_to_string(masked_sql.path()).unwrap();
    assert!(!masked_sql_str.contains("S3cr3tPass!"));
    assert!(masked_sql_str.contains("'a•••e@example.com'"));
}

#[test]
fn test_pii_column_matching_consistency_and_extended_fields() {
    use crate::models::CellValue;
    use crate::services::data_transfer::{is_pii_sensitive_column, mask_pii_cell_value};

    // Over-match guards: substring matches without token boundaries must NOT trigger
    assert!(!is_pii_sensitive_column("gmail_backup"));
    assert!(!is_pii_sensitive_column("primary_key"));
    assert!(!is_pii_sensitive_column("keyboard_layout"));
    assert!(!is_pii_sensitive_column("name"));

    // When mask_pii_cell_value is called directly on gmail_backup, it must NOT use email masking
    assert_eq!(
        mask_pii_cell_value(
            &CellValue::Text("alice@gmail.com".to_string()),
            "gmail_backup"
        ),
        CellValue::Text("•••••••••••.com".to_string())
    );
    // primary_key must NOT use secret full-masking
    assert_eq!(
        mask_pii_cell_value(&CellValue::Text("pk_123456".to_string()), "primary_key"),
        CellValue::Text("•••••3456".to_string())
    );

    // Newly added PII patterns (first_name, last_name, full_name, line_id) & line_token
    for col in [
        "first_name",
        "last_name",
        "full_name",
        "line_id",
        "line_token",
    ] {
        assert!(
            is_pii_sensitive_column(col),
            "Expected {} to be classified as PII",
            col
        );
    }
    assert_eq!(
        mask_pii_cell_value(&CellValue::Text("tok_abcdef".to_string()), "line_token"),
        CellValue::Text("••••••••".to_string())
    );
    assert_eq!(
        mask_pii_cell_value(&CellValue::Text("line_user_99".to_string()), "line_id"),
        CellValue::Text("••••••••r_99".to_string())
    );
    assert_eq!(
        mask_pii_cell_value(&CellValue::Text("Somchai".to_string()), "first_name"),
        CellValue::Text("•••chai".to_string())
    );
}

#[test]
fn test_export_mask_rules_modes_and_unmask_override() {
    use crate::models::{CellValue, ColumnMeta};
    use crate::services::data_transfer::mask_pii_cell_value_with_mode;

    assert_eq!(
        mask_pii_cell_value_with_mode(
            &CellValue::Text("confidential".to_string()),
            "note",
            Some("full")
        ),
        CellValue::Text("••••••••".to_string())
    );
    assert_eq!(
        mask_pii_cell_value_with_mode(
            &CellValue::Text("0812345678".to_string()),
            "phone",
            Some("last4")
        ),
        CellValue::Text("••••••5678".to_string())
    );
    assert_eq!(
        mask_pii_cell_value_with_mode(
            &CellValue::Text("สมชาย".to_string()),
            "first_name",
            Some("first2")
        ),
        CellValue::Text("สม••••".to_string())
    );
    assert_eq!(
        mask_pii_cell_value_with_mode(
            &CellValue::Text("AB123456YZ".to_string()),
            "ref_code",
            Some("first_last")
        ),
        CellValue::Text("AB••••••YZ".to_string())
    );
    assert_eq!(
        mask_pii_cell_value_with_mode(
            &CellValue::Text("john.doe@example.com".to_string()),
            "contact",
            Some("email")
        ),
        CellValue::Text("j••••••e@example.com".to_string())
    );
    assert_eq!(
        mask_pii_cell_value_with_mode(
            &CellValue::Text("john.doe@example.com".to_string()),
            "email",
            Some("none")
        ),
        CellValue::Text("john.doe@example.com".to_string())
    );

    let cols = vec![
        ColumnMeta::new("email", "TEXT", false),
        ColumnMeta::new("first_name", "TEXT", false),
        ColumnMeta::new("salary", "INTEGER", false),
    ];
    let rows = vec![vec![
        CellValue::Text("alice@example.com".to_string()),
        CellValue::Text("สมชาย".to_string()),
        CellValue::Integer(85000),
    ]];
    let mut rules = std::collections::HashMap::new();
    rules.insert("email".to_string(), "none".to_string());
    rules.insert("first_name".to_string(), "first2".to_string());
    rules.insert("salary".to_string(), "last4".to_string());

    let masked = crate::services::data_transfer::mask_pii_chunk_rows(&cols, &rows, Some(&rules))
        .expect("should mask rows");
    assert_eq!(
        masked[0][0],
        CellValue::Text("alice@example.com".to_string())
    );
    assert_eq!(masked[0][1], CellValue::Text("สม••••".to_string()));
    assert_eq!(masked[0][2], CellValue::Text("•5000".to_string()));
}

#[tokio::test]
async fn test_json_import_rejects_truncated_and_malformed_json_arrays() {
    use crate::error::AppError;
    let conn = SqliteConnection::open_in_memory().expect("in-memory sqlite");
    conn.execute_query("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);")
        .await
        .expect("create table");

    for (label, payload) in [
        (
            "truncated object in array",
            r#"[{"id":1,"name":"a"},{"id":2"#,
        ),
        ("missing closing bracket", r#"[{"id":1,"name":"a"}"#),
        ("malformed item", r#"[{"id":1,"name":"a"},{"id":invalid}]"#),
        ("non-object array element", r#"[{"id":1,"name":"a"}, 123]"#),
    ] {
        let mut tmp = NamedTempFile::new().expect("temp json");
        write!(tmp, "{}", payload).unwrap();
        tmp.flush().unwrap();

        let opts = ImportOptions {
            file_path: tmp.path().to_str().unwrap().to_string(),
            format: TransferFormat::Json,
            delimiter: None,
            has_headers: true,
            column_mappings: vec![
                ColumnMapping {
                    source_column: "id".to_string(),
                    target_column: "id".to_string(),
                    target_type: None,
                },
                ColumnMapping {
                    source_column: "name".to_string(),
                    target_column: "name".to_string(),
                    target_type: None,
                },
            ],
            batch_size: Some(10),
            job_id: None,
            import_mode: Some(crate::models::ImportMode::Atomic),
            chunk_commit_rows: None,
            error_policy: ImportErrorPolicy::Abort,
            resume_from_checkpoint: None,
            treat_empty_as_null: None,
            use_native_copy: None,
        };

        let err = import_data_impl(
            &conn,
            "items",
            &opts,
            "sqlite",
            None::<fn(TransferProgress)>,
        )
        .await
        .expect_err(&format!("expected error for {}", label));
        assert!(
            matches!(err, AppError::InvalidInput(_)),
            "expected InvalidInput for {}, got: {:?}",
            label,
            err
        );
    }

    // Atomic mode must leave 0 rows committed after all failed imports
    let count = conn
        .execute_query("SELECT COUNT(*) FROM items;")
        .await
        .expect("count items");
    assert_eq!(count.rows[0][0], CellValue::Integer(0));
}

#[tokio::test]
async fn test_import_rejects_gzip_and_zstd_zip_bomb_files() {
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use tempfile::tempdir;

    let conn = SqliteConnection::open_in_memory().expect("in-memory sqlite");
    conn.execute_query("CREATE TABLE bomb_target (id INTEGER, payload TEXT);")
        .await
        .expect("create table");

    let dir = tempdir().expect("tempdir");
    // Construct a highly compressible 6 MiB CSV (>100:1 ratio, >4 MiB grace floor)
    let mut bomb_csv = Vec::with_capacity(6 * 1024 * 1024 + 32);
    bomb_csv.extend_from_slice(b"id,payload\n");
    let row_chunk = b"1,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
    while bomb_csv.len() < 6 * 1024 * 1024 {
        bomb_csv.extend_from_slice(row_chunk);
    }

    let gz_path = dir.path().join("bomb.csv.gz");
    {
        let f = std::fs::File::create(&gz_path).unwrap();
        let mut enc = GzEncoder::new(f, Compression::best());
        enc.write_all(&bomb_csv).unwrap();
        enc.finish().unwrap();
    }
    let zst_path = dir.path().join("bomb.csv.zst");
    {
        let f = std::fs::File::create(&zst_path).unwrap();
        let mut enc = zstd::stream::write::Encoder::new(f, 3).unwrap();
        enc.write_all(&bomb_csv).unwrap();
        enc.finish().unwrap();
    }

    for path in [&gz_path, &zst_path] {
        let opts = ImportOptions {
            file_path: path.to_str().unwrap().to_string(),
            format: TransferFormat::Csv,
            delimiter: Some(','),
            has_headers: true,
            column_mappings: vec![
                ColumnMapping {
                    source_column: "id".to_string(),
                    target_column: "id".to_string(),
                    target_type: None,
                },
                ColumnMapping {
                    source_column: "payload".to_string(),
                    target_column: "payload".to_string(),
                    target_type: None,
                },
            ],
            batch_size: Some(500),
            job_id: None,
            import_mode: Some(crate::models::ImportMode::Atomic),
            chunk_commit_rows: None,
            error_policy: ImportErrorPolicy::Abort,
            resume_from_checkpoint: None,
            treat_empty_as_null: None,
            use_native_copy: None,
        };
        let err = import_data_impl(
            &conn,
            "bomb_target",
            &opts,
            "sqlite",
            None::<fn(TransferProgress)>,
        )
        .await
        .expect_err(&format!("zip bomb {:?} must be rejected", path));
        assert!(
            err.to_string().contains("expansion ratio exceeded")
                || err.to_string().contains("zip-bomb"),
            "unexpected error for {:?}: {}",
            path,
            err
        );
    }
}

#[test]
fn test_phase1_mssql_unicode_decimal_precision_and_null_text() {
    // 1. MSSQL Unicode N'...' prefix
    let th = format_sql_literal_with_options("สวัสดี", Some("nvarchar(50)"), false, "mssql")
        .expect("mssql text");
    assert_eq!(th, "N'สวัสดี'");

    // 2. High-precision DECIMAL must not round through f64
    let dec = format_sql_literal_with_options(
        "123456789012345678.99",
        Some("DECIMAL(20,2)"),
        false,
        "postgres",
    )
    .expect("decimal");
    assert_eq!(dec, "123456789012345678.99");

    // 3. Text column with literal "Null" must remain 'Null'
    let surname = format_sql_literal_with_options("Null", Some("VARCHAR(50)"), false, "postgres")
        .expect("text Null");
    assert_eq!(surname, "'Null'");
}
