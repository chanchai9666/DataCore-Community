pub use crate::services::sql_dialect::{
    is_executable_sql_for_dialect, is_non_transactional_sql, is_psql_meta_command,
    parse_psql_connect_directive, split_sql_script, split_sql_script_for_dialect,
    SqlScriptSplitterState,
};

mod coalesce;
mod export_sql;
mod import_sql;
mod source_stream;
mod sql_security_scanner;

pub use coalesce::{build_coalesced_insert_batch_sql, extract_coalesceable_insert};
pub use export_sql::{export_sql_impl, export_sql_with_progress_impl};
pub use import_sql::{import_sql_impl, import_sql_with_connector_impl, SqlConnectionConnector};
pub use source_stream::{build_use_schema_sql, parse_source_directive, pre_scan_sql_sources};
pub use sql_security_scanner::{is_hard_blocked_sql_statement, scan_sql_files_security_impl};

#[cfg(test)]
mod tests {
    use super::import_sql::truncate_sql_snippet;
    use super::*;
    use crate::drivers::DatabaseConnection;
    use crate::drivers::SqliteConnection;
    use crate::models::transfer::{SqlExportOptions, SqlImportOptions, TransferProgress};
    use crate::models::{CellValue, DatabaseDriver};
    use crate::services::data_transfer::{register_cancellation_token, trigger_cancellation};

    #[tokio::test]
    async fn test_export_sql_removes_partial_file_on_cancel() {
        let conn = SqliteConnection::open_in_memory().expect("sqlite");
        conn.execute_query("CREATE TABLE t1 (id INTEGER, name TEXT);")
            .await
            .unwrap();
        conn.execute_query("INSERT INTO t1 VALUES (1, 'a'), (2, 'b');")
            .await
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let out_path = dir.path().join("cancelled.sql");
        let job_id = "sql_export_cancel_cleanup_test";
        register_cancellation_token(job_id);
        trigger_cancellation(job_id);

        let opts = SqlExportOptions {
            connection_id: "c1".to_string(),
            database: None,
            schema: None,
            tables: vec!["t1".to_string()],
            file_path: out_path.to_string_lossy().to_string(),
            include_drop_table: true,
            include_structure: true,
            include_data: true,
            batch_size: Some(10),
            job_id: Some(job_id.to_string()),
        };

        let err = export_sql_impl(&conn, DatabaseDriver::Sqlite, &opts)
            .await
            .expect_err("cancelled sql export must err");
        assert!(err.to_string().contains("cancelled"));
        assert!(
            !out_path.exists(),
            "Partial .sql export file must be deleted on cancellation"
        );
    }

    #[tokio::test]
    async fn test_export_sql_with_progress_emits_percent_and_total_rows() {
        use std::sync::{Arc, Mutex};

        let conn = SqliteConnection::open_in_memory().expect("sqlite");
        conn.execute_query("CREATE TABLE p1 (id INTEGER, name TEXT);")
            .await
            .unwrap();
        conn.execute_query("INSERT INTO p1 VALUES (1, 'a'), (2, 'b');")
            .await
            .unwrap();
        conn.execute_query("CREATE TABLE p2 (id INTEGER, name TEXT);")
            .await
            .unwrap();
        conn.execute_query("INSERT INTO p2 VALUES (3, 'c'), (4, 'd');")
            .await
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let out_path = dir.path().join("progress.sql");
        let events: Arc<Mutex<Vec<TransferProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = events.clone();

        let opts = SqlExportOptions {
            connection_id: "c1".to_string(),
            database: None,
            schema: None,
            tables: vec!["p1".to_string(), "p2".to_string()],
            file_path: out_path.to_string_lossy().to_string(),
            include_drop_table: true,
            include_structure: true,
            include_data: true,
            batch_size: Some(1),
            job_id: Some("sql_prog_1".to_string()),
        };

        let res = export_sql_with_progress_impl(
            &conn,
            DatabaseDriver::Sqlite,
            &opts,
            Some(move |p: TransferProgress| {
                events_clone.lock().unwrap().push(p);
            }),
        )
        .await
        .expect("sql export with progress");
        assert_eq!(res.total_rows, 4);

        let captured = events.lock().unwrap();
        assert!(captured.len() >= 2);
        assert!(captured.iter().all(|p| p.percent.is_some()));
        let last = captured.last().unwrap();
        assert_eq!(last.status, "done");
        assert_eq!(last.percent, Some(100.0));
        assert_eq!(last.total_rows, Some(4));
    }

    #[tokio::test]
    async fn test_import_sql_emits_percent_progress_to_100() {
        use std::sync::{Arc, Mutex};

        let conn = SqliteConnection::open_in_memory().expect("sqlite");
        let dir = tempfile::tempdir().unwrap();
        let sql_path = dir.path().join("import_prog.sql");
        std::fs::write(
            &sql_path,
            "CREATE TABLE imp_t (id INTEGER);\nINSERT INTO imp_t VALUES (1);\nINSERT INTO imp_t VALUES (2);\n",
        )
        .unwrap();

        let events: Arc<Mutex<Vec<TransferProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = events.clone();

        let opts = SqlImportOptions {
            connection_id: "c1".to_string(),
            database: None,
            schema: None,
            file_path: sql_path.to_string_lossy().to_string(),
            error_policy: "abort".to_string(),
            job_id: Some("sql_imp_prog_1".to_string()),
        };

        let res = import_sql_impl(
            &conn,
            &opts,
            Some(move |p: TransferProgress| {
                events_clone.lock().unwrap().push(p);
            }),
        )
        .await
        .expect("sql import with progress");
        assert_eq!(res.successful_statements, 3);

        let captured = events.lock().unwrap();
        assert!(captured.len() >= 3);
        assert!(captured
            .iter()
            .all(|p| p.percent.is_some() && p.total_bytes.is_some()));
        let last = captured.last().unwrap();
        assert_eq!(last.status, "done");
        assert_eq!(last.percent, Some(100.0));
    }

    #[tokio::test]
    async fn test_import_sql_batched_inserts_with_trailing_line_comments() {
        let conn = SqliteConnection::open_in_memory().expect("sqlite");
        let dir = tempfile::tempdir().unwrap();
        let sql_path = dir.path().join("import_trailing_comment.sql");
        std::fs::write(
            &sql_path,
            concat!(
                "CREATE TABLE imp_comments (id INTEGER, label TEXT);\n",
                "INSERT INTO imp_comments VALUES (1, 'first') -- trailing comment before semicolon\n",
                ";\n",
                "INSERT INTO imp_comments VALUES (2, 'second') -- trailing comment with semicolon;\n",
                ";\n",
                "INSERT INTO imp_comments VALUES (3, 'third');\n",
            ),
        )
        .unwrap();

        let opts = SqlImportOptions {
            connection_id: "c1".to_string(),
            database: None,
            schema: None,
            file_path: sql_path.to_string_lossy().to_string(),
            error_policy: "abort".to_string(),
            job_id: Some("sql_imp_trailing_comment_1".to_string()),
        };

        let res = import_sql_impl(&conn, &opts, None::<fn(TransferProgress)>)
            .await
            .expect("batched INSERTs with trailing -- comments must succeed");
        assert_eq!(res.successful_statements, 4);
        assert_eq!(res.failed_statements, 0);

        let rows = conn
            .execute_query("SELECT id, label FROM imp_comments ORDER BY id;")
            .await
            .expect("select imported rows");
        assert_eq!(rows.rows.len(), 3);
        assert_eq!(rows.rows[0][0], CellValue::Integer(1));
        assert_eq!(rows.rows[1][0], CellValue::Integer(2));
        assert_eq!(rows.rows[2][0], CellValue::Integer(3));
    }

    #[test]
    fn test_truncate_sql_snippet() {
        assert_eq!(truncate_sql_snippet("  SELECT 1;  ", 50), "SELECT 1;");

        let exact = "a".repeat(10);
        assert_eq!(truncate_sql_snippet(&exact, 10), exact);

        let long_ascii = "SELECT ".to_string() + &"x".repeat(500);
        let truncated = truncate_sql_snippet(&long_ascii, 20);
        assert!(truncated.ends_with("... (truncated)"));
        assert_eq!(
            truncated.chars().count(),
            20 + "... (truncated)".chars().count()
        );

        // Ensure multi-byte UTF-8 characters (e.g. Thai) never panic on char boundaries
        let thai_sql = "SELECT 'สวัสดีครับผมขอทดสอบข้อความภาษาไทยยาวๆ';";
        let thai_truncated = truncate_sql_snippet(thai_sql, 12);
        assert!(thai_truncated.ends_with("... (truncated)"));
    }

    #[test]
    fn test_convert_mysql_backticks_to_pg_quotes_preserves_strings_and_comments() {
        use super::import_sql::convert_mysql_backticks_to_pg_quotes;

        let sql = "INSERT INTO `departments` (`dept_no`, `order`) VALUES ('d001', 'note with `backtick` inside'); -- comment `ignored`";
        let converted = convert_mysql_backticks_to_pg_quotes(sql);
        assert_eq!(
            converted,
            "INSERT INTO \"departments\" (\"dept_no\", \"order\") VALUES ('d001', 'note with `backtick` inside'); -- comment `ignored`"
        );

        let escaped = "INSERT INTO `tbl` VALUES ('it\\'s `safe`', 'escaped ''`quote`''');";
        assert_eq!(
            convert_mysql_backticks_to_pg_quotes(escaped),
            "INSERT INTO \"tbl\" VALUES ('it\\'s `safe`', 'escaped ''`quote`''');"
        );
    }
}
