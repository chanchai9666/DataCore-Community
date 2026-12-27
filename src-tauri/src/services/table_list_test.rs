#[cfg(test)]
mod tests {
    use crate::drivers::sqlite::SqliteConnection;
    use crate::drivers::DatabaseConnection;
    use crate::models::DatabaseDriver;
    use crate::services::table_list::get_table_list_metadata_impl;

    #[tokio::test]
    async fn test_get_table_list_metadata_sqlite() {
        let conn = SqliteConnection::open_in_memory().expect("Failed to create memory db");

        conn.execute_query("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);")
            .await
            .expect("Failed to create users table");
        conn.execute_query("CREATE INDEX idx_users_name ON users (name);")
            .await
            .expect("Failed to create index on users");
        conn.execute_query(
            "INSERT INTO users (id, name) VALUES (1, 'Alice'), (2, 'Bob'), (3, 'Charlie');",
        )
        .await
        .expect("Failed to insert users");
        conn.execute_query("CREATE TABLE posts (id INTEGER PRIMARY KEY, title TEXT);")
            .await
            .expect("Failed to create posts table");

        let tables = get_table_list_metadata_impl(&conn, DatabaseDriver::Sqlite, None)
            .await
            .expect("Failed to get table list metadata");

        assert_eq!(tables.len(), 2);
        let users = tables
            .iter()
            .find(|t| t.name == "users")
            .expect("users table");
        assert_eq!(users.approx_row_count, 3);
        assert!(
            users.data_size_bytes > 0,
            "users data_size_bytes should be > 0"
        );
        assert!(
            users.index_size_bytes > 0,
            "users index_size_bytes should be > 0"
        );
        assert_eq!(
            users.total_size_bytes,
            users.data_size_bytes + users.index_size_bytes
        );
        assert_eq!(users.engine.as_deref(), Some("SQLite"));
        assert!(users.free_size_bytes.is_some());

        let posts = tables
            .iter()
            .find(|t| t.name == "posts")
            .expect("posts table");
        assert_eq!(posts.approx_row_count, 0);
        assert_eq!(posts.engine.as_deref(), Some("SQLite"));
    }

    #[tokio::test]
    async fn test_get_table_list_metadata_mysql_unsigned_and_decimal_sizes() {
        use crate::drivers::{SchemaNode, StreamOutcome};
        use crate::error::AppError;
        use crate::models::{CellValue, ColumnMeta, QueryResult};
        use async_trait::async_trait;

        struct MockMysqlConn;

        #[async_trait]
        impl DatabaseConnection for MockMysqlConn {
            async fn test_connection(&self) -> Result<u64, AppError> {
                Ok(1)
            }
            async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
                assert!(sql.contains("COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0)"));
                Ok(QueryResult::new(
                    vec![
                        ColumnMeta::new("TABLE_NAME", "VARCHAR", false),
                        ColumnMeta::new("approx_rows", "BIGINT UNSIGNED", false),
                        ColumnMeta::new("data_bytes", "BIGINT UNSIGNED", false),
                        ColumnMeta::new("index_bytes", "BIGINT UNSIGNED", false),
                        ColumnMeta::new("total_bytes", "BIGINT UNSIGNED", false),
                        ColumnMeta::new("ENGINE", "VARCHAR", true),
                        ColumnMeta::new("TABLE_COLLATION", "VARCHAR", true),
                        ColumnMeta::new("TABLE_COMMENT", "VARCHAR", true),
                        ColumnMeta::new("CREATE_TIME", "DATETIME", true),
                    ],
                    vec![vec![
                        CellValue::Text("orders".to_string()),
                        CellValue::Integer(12500),
                        CellValue::Text("16384".to_string()),
                        CellValue::Integer(32768),
                        CellValue::Text("49152".to_string()),
                        CellValue::Text("InnoDB".to_string()),
                        CellValue::Text("utf8mb4_0900_ai_ci".to_string()),
                        CellValue::Text("".to_string()),
                        CellValue::Text("2026-01-01 00:00:00".to_string()),
                    ]],
                    1,
                    None,
                ))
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
                _tx: tokio::sync::mpsc::Sender<crate::drivers::Chunk>,
            ) -> Result<StreamOutcome, AppError> {
                Ok(StreamOutcome {
                    rows_sent: 0,
                    stopped_early: false,
                })
            }
        }

        let tables = get_table_list_metadata_impl(&MockMysqlConn, DatabaseDriver::Mysql, None)
            .await
            .expect("mysql table list");
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].name, "orders");
        assert_eq!(tables[0].approx_row_count, 12500);
        assert_eq!(tables[0].data_size_bytes, 16384);
        assert_eq!(tables[0].index_size_bytes, 32768);
        assert_eq!(tables[0].total_size_bytes, 49152);
    }

    #[tokio::test]
    async fn test_get_table_list_metadata_mysql_fallback_when_schema_none() {
        use crate::drivers::{SchemaNode, StreamOutcome};
        use crate::error::AppError;
        use crate::models::QueryResult;
        use async_trait::async_trait;
        use std::sync::{Arc, Mutex};

        struct RecordingMysqlConn {
            sqls: Arc<Mutex<Vec<String>>>,
        }

        #[async_trait]
        impl DatabaseConnection for RecordingMysqlConn {
            async fn test_connection(&self) -> Result<u64, AppError> {
                Ok(1)
            }
            async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
                self.sqls.lock().unwrap().push(sql.to_string());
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
                _tx: tokio::sync::mpsc::Sender<crate::drivers::Chunk>,
            ) -> Result<StreamOutcome, AppError> {
                Ok(StreamOutcome {
                    rows_sent: 0,
                    stopped_early: false,
                })
            }
        }

        let sqls = Arc::new(Mutex::new(Vec::new()));
        let conn = RecordingMysqlConn { sqls: sqls.clone() };
        let _ = get_table_list_metadata_impl(&conn, DatabaseDriver::Mariadb, None)
            .await
            .expect("mariadb table list");
        let recorded = sqls.lock().unwrap();
        assert_eq!(recorded.len(), 1);
        assert!(recorded[0]
            .contains("COALESCE(DATABASE(), (SELECT SCHEMA_NAME FROM information_schema.SCHEMATA"));
    }

    #[tokio::test]
    async fn test_get_table_list_metadata_mssql_three_part_and_malformed_schema() {
        use crate::drivers::{SchemaNode, StreamOutcome};
        use crate::error::AppError;
        use crate::models::{CellValue, ColumnMeta, QueryResult};
        use async_trait::async_trait;
        use std::sync::{Arc, Mutex};

        struct RecordingMssqlConn {
            sqls: Arc<Mutex<Vec<String>>>,
        }

        #[async_trait]
        impl DatabaseConnection for RecordingMssqlConn {
            async fn test_connection(&self) -> Result<u64, AppError> {
                Ok(1)
            }
            async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
                self.sqls.lock().unwrap().push(sql.to_string());
                Ok(QueryResult::new(
                    vec![ColumnMeta::new("name", "NVARCHAR", false)],
                    vec![vec![CellValue::Text("Orders".to_string())]],
                    1,
                    None,
                ))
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
                _tx: tokio::sync::mpsc::Sender<crate::drivers::Chunk>,
            ) -> Result<StreamOutcome, AppError> {
                Ok(StreamOutcome {
                    rows_sent: 0,
                    stopped_early: false,
                })
            }
        }

        let sqls = Arc::new(Mutex::new(Vec::new()));
        let conn = RecordingMssqlConn { sqls: sqls.clone() };

        let tables = get_table_list_metadata_impl(&conn, DatabaseDriver::Mssql, Some("Sales.dbo"))
            .await
            .expect("mssql 3-part schema table list");
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].name, "Orders");

        let _ = get_table_list_metadata_impl(&conn, DatabaseDriver::Mssql, Some("dbo"))
            .await
            .expect("mssql plain schema");
        let _ = get_table_list_metadata_impl(&conn, DatabaseDriver::Mssql, Some(".dbo"))
            .await
            .expect("mssql leading dot schema");
        let _ = get_table_list_metadata_impl(&conn, DatabaseDriver::Mssql, Some("Sales."))
            .await
            .expect("mssql trailing dot schema");

        let recorded = sqls.lock().unwrap();
        assert_eq!(
            recorded[0],
            "SELECT t.name FROM [Sales].sys.tables t JOIN [Sales].sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = 'dbo' ORDER BY t.name;"
        );
        assert_eq!(
            recorded[1],
            "SELECT t.name FROM sys.tables t JOIN sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = 'dbo' ORDER BY t.name;"
        );
        assert_eq!(
            recorded[2],
            "SELECT t.name FROM sys.tables t JOIN sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = '.dbo' ORDER BY t.name;"
        );
        assert_eq!(
            recorded[3],
            "SELECT t.name FROM sys.tables t JOIN sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = 'Sales.' ORDER BY t.name;"
        );
    }

    #[tokio::test]
    async fn test_get_table_list_metadata_postgres_empty_and_unanalyzed_tables() {
        use crate::drivers::{SchemaNode, StreamOutcome};
        use crate::error::AppError;
        use crate::models::{CellValue, ColumnMeta, QueryResult};
        use async_trait::async_trait;

        struct MockPostgresConn;

        #[async_trait]
        impl DatabaseConnection for MockPostgresConn {
            async fn test_connection(&self) -> Result<u64, AppError> {
                Ok(1)
            }
            async fn execute_query(&self, sql: &str) -> Result<QueryResult, AppError> {
                assert!(sql.contains("FROM pg_class c"));
                assert!(sql.contains("n.nspname = 'public'"));
                Ok(QueryResult::new(
                    vec![
                        ColumnMeta::new("table_name", "TEXT", false),
                        ColumnMeta::new("approx_rows", "INT8", false),
                        ColumnMeta::new("total_bytes", "INT8", false),
                        ColumnMeta::new("data_bytes", "INT8", false),
                        ColumnMeta::new("index_bytes", "INT8", false),
                        ColumnMeta::new("dead_rows", "INT8", false),
                    ],
                    vec![
                        vec![
                            CellValue::Text("app_configurations".to_string()),
                            CellValue::Integer(0),
                            CellValue::Integer(24576),
                            CellValue::Integer(0),
                            CellValue::Integer(16384),
                            CellValue::Integer(0),
                        ],
                        vec![
                            CellValue::Text("audit_logs".to_string()),
                            CellValue::Integer(-1),
                            CellValue::Integer(32768),
                            CellValue::Integer(0),
                            CellValue::Integer(24576),
                            CellValue::Integer(0),
                        ],
                        vec![
                            CellValue::Text("branches".to_string()),
                            CellValue::Integer(-1),
                            CellValue::Integer(49152),
                            CellValue::Integer(8192),
                            CellValue::Integer(32768),
                            CellValue::Integer(5),
                        ],
                    ],
                    3,
                    None,
                ))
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
                _tx: tokio::sync::mpsc::Sender<crate::drivers::Chunk>,
            ) -> Result<StreamOutcome, AppError> {
                Ok(StreamOutcome {
                    rows_sent: 0,
                    stopped_early: false,
                })
            }
        }

        let tables = get_table_list_metadata_impl(
            &MockPostgresConn,
            DatabaseDriver::Postgres,
            Some("public"),
        )
        .await
        .expect("postgres table list");
        assert_eq!(tables.len(), 3);

        assert_eq!(tables[0].name, "app_configurations");
        assert_eq!(tables[0].approx_row_count, 0);
        assert_eq!(tables[0].data_size_bytes, 0);
        assert_eq!(tables[0].index_size_bytes, 16384);
        assert_eq!(tables[0].total_size_bytes, 24576);
        assert_eq!(tables[0].dead_rows, Some(0));

        assert_eq!(tables[1].name, "audit_logs");
        assert_eq!(tables[1].approx_row_count, -1);
        assert_eq!(tables[1].data_size_bytes, 0);

        assert_eq!(tables[2].name, "branches");
        assert_eq!(tables[2].approx_row_count, -1);
        assert_eq!(tables[2].data_size_bytes, 8192);
        assert_eq!(tables[2].dead_rows, Some(5));
    }
}
