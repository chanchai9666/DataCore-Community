#[cfg(test)]
mod tests {
    use crate::models::connection::{ConnectionConfig, DatabaseDriver};

    #[test]
    fn test_connection_config_deserialization_with_ssl_mode_and_camel_case() {
        let json_snake = r#"{
            "id": "c1",
            "name": "PG Test",
            "driver": "postgres",
            "database": "testdb",
            "ssl_mode": "verify-full"
        }"#;

        let config: ConnectionConfig = serde_json::from_str(json_snake).unwrap();
        assert_eq!(config.driver, DatabaseDriver::Postgres);
        assert_eq!(config.ssl_mode.as_deref(), Some("verify-full"));

        let json_camel = r#"{
            "id": "c2",
            "name": "PG Test 2",
            "driver": "postgres",
            "database": "testdb",
            "sslMode": "require"
        }"#;

        let config2: ConnectionConfig = serde_json::from_str(json_camel).unwrap();
        assert_eq!(config2.ssl_mode.as_deref(), Some("require"));

        let json_full = r#"{
            "id": "c3",
            "name": "Remote Cluster",
            "driver": "postgres",
            "database": "production",
            "sslMode": "require",
            "timeoutSeconds": 30,
            "autoReconnect": true,
            "readOnly": true
        }"#;

        let config3: ConnectionConfig = serde_json::from_str(json_full).unwrap();
        assert_eq!(config3.timeout_seconds, Some(30));
        assert_eq!(config3.auto_reconnect, Some(true));
        assert_eq!(config3.read_only, Some(true));
    }

    #[test]
    fn test_mariadb_driver_serialization_aliases_and_optional_database() {
        let serialized = serde_json::to_string(&DatabaseDriver::Mariadb).unwrap();
        assert_eq!(serialized, "\"mariadb\"");
        assert!(DatabaseDriver::Mariadb.is_mysql_compatible());
        assert!(DatabaseDriver::Mysql.is_mysql_compatible());
        assert!(!DatabaseDriver::Postgres.is_mysql_compatible());

        for alias in [
            "\"mariadb\"",
            "\"MariaDB\"",
            "\"Mariadb\"",
            "\"MARIADB\"",
            "\"maria\"",
        ] {
            let parsed: DatabaseDriver = serde_json::from_str(alias).unwrap();
            assert_eq!(parsed, DatabaseDriver::Mariadb);
        }

        // Omitted and empty database fields must deserialize cleanly for MySQL, MariaDB, and MSSQL
        for (driver_str, expected_driver) in [
            ("mysql", DatabaseDriver::Mysql),
            ("mariadb", DatabaseDriver::Mariadb),
            ("mssql", DatabaseDriver::Mssql),
        ] {
            let omitted_json = format!(
                r#"{{"id":"id-{}","name":"Server {}","driver":"{}","host":"127.0.0.1","user":"root"}}"#,
                driver_str, driver_str, driver_str
            );
            let cfg: ConnectionConfig = serde_json::from_str(&omitted_json).unwrap();
            assert_eq!(cfg.driver, expected_driver);
            assert_eq!(cfg.database, "");

            let empty_json = format!(
                r#"{{"id":"id-empty-{}","name":"Empty {}","driver":"{}","host":"127.0.0.1","database":"","user":"root"}}"#,
                driver_str, driver_str, driver_str
            );
            let cfg2: ConnectionConfig = serde_json::from_str(&empty_json).unwrap();
            assert_eq!(cfg2.driver, expected_driver);
            assert_eq!(cfg2.database, "");
        }
    }

    #[test]
    fn test_connection_store_roundtrips_mariadb_and_optional_database_configs() {
        use crate::services::ConnectionStore;

        let dir = tempfile::tempdir().unwrap();
        let store = ConnectionStore::new(dir.path().join("connections.json"));

        let configs = vec![
            ConnectionConfig {
                id: "mysql-server".to_string(),
                name: "MySQL Server".to_string(),
                driver: DatabaseDriver::Mysql,
                host: Some("127.0.0.1".to_string()),
                port: Some(3306),
                database: String::new(),
                user: Some("root".to_string()),
                ..Default::default()
            },
            ConnectionConfig {
                id: "mariadb-server".to_string(),
                name: "MariaDB Server".to_string(),
                driver: DatabaseDriver::Mariadb,
                host: Some("127.0.0.1".to_string()),
                port: Some(3306),
                database: String::new(),
                user: Some("root".to_string()),
                ..Default::default()
            },
            ConnectionConfig {
                id: "mssql-server".to_string(),
                name: "MSSQL Server".to_string(),
                driver: DatabaseDriver::Mssql,
                host: Some("127.0.0.1".to_string()),
                port: Some(1433),
                database: String::new(),
                user: Some("sa".to_string()),
                ..Default::default()
            },
        ];

        for cfg in &configs {
            store.save_connection(cfg, Some("s3cr3t")).unwrap();
        }

        let loaded = store.list().unwrap();
        assert_eq!(loaded.len(), 3);
        for cfg in &configs {
            let found = loaded.iter().find(|c| c.id == cfg.id).unwrap();
            assert_eq!(found.driver, cfg.driver);
            assert_eq!(found.database, "");
            assert_eq!(
                store.get_password(&cfg.id).unwrap().as_deref(),
                Some("s3cr3t")
            );
        }
    }

    #[test]
    fn test_connection_config_canonical_frontend_payload_deserializes_without_duplicate_fields() {
        let json_frontend_payload = r#"{
            "id": "conn-mariadb-1",
            "name": "GCP",
            "driver": "mariadb",
            "host": "35.197.74.217",
            "port": 3306,
            "database": "",
            "user": "root",
            "ssl_mode": "require",
            "timeout_seconds": 30,
            "auto_reconnect": true,
            "read_only": false,
            "compatibilityPreset": "mysql_5_5",
            "charset": "utf8mb4"
        }"#;

        let config: ConnectionConfig = serde_json::from_str(json_frontend_payload)
            .expect("canonical frontend payload must deserialize without duplicate field error");
        assert_eq!(config.driver, DatabaseDriver::Mariadb);
        assert_eq!(config.ssl_mode.as_deref(), Some("require"));
        assert_eq!(config.timeout_seconds, Some(30));
        assert_eq!(config.auto_reconnect, Some(true));
        assert_eq!(config.read_only, Some(false));
        assert_eq!(config.compatibility_preset.as_deref(), Some("mysql_5_5"));
        assert_eq!(config.charset.as_deref(), Some("utf8mb4"));
    }

    #[test]
    fn test_database_driver_as_dialect_str() {
        use crate::models::DatabaseDriver;
        assert_eq!(DatabaseDriver::Sqlite.as_dialect_str(), "sqlite");
        assert_eq!(DatabaseDriver::Mysql.as_dialect_str(), "mysql");
        assert_eq!(DatabaseDriver::Mariadb.as_dialect_str(), "mariadb");
        assert_eq!(DatabaseDriver::Postgres.as_dialect_str(), "postgres");
        assert_eq!(DatabaseDriver::Duckdb.as_dialect_str(), "duckdb");
        assert_eq!(DatabaseDriver::Mssql.as_dialect_str(), "mssql");
    }
}
