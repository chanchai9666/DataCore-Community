use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Type)]
#[serde(rename_all = "lowercase")]
pub enum DatabaseDriver {
    #[default]
    #[serde(alias = "Sqlite", alias = "SQLITE")]
    Sqlite,
    #[serde(
        alias = "Postgres",
        alias = "POSTGRES",
        alias = "postgresql",
        alias = "PostgreSQL"
    )]
    Postgres,
    #[serde(alias = "Mysql", alias = "MYSQL", alias = "MySQL")]
    Mysql,
    #[serde(
        alias = "Mariadb",
        alias = "MARIADB",
        alias = "MariaDB",
        alias = "maria"
    )]
    Mariadb,
    #[serde(alias = "Duckdb", alias = "DUCKDB", alias = "DuckDB")]
    Duckdb,
    #[serde(
        alias = "Mssql",
        alias = "MSSQL",
        alias = "sqlserver",
        alias = "SqlServer"
    )]
    Mssql,
}

impl DatabaseDriver {
    pub fn is_mysql_compatible(self) -> bool {
        matches!(self, Self::Mysql | Self::Mariadb)
    }

    pub fn as_dialect_str(self) -> &'static str {
        match self {
            Self::Sqlite => "sqlite",
            Self::Mysql => "mysql",
            Self::Mariadb => "mariadb",
            Self::Postgres => "postgres",
            Self::Duckdb => "duckdb",
            Self::Mssql => "mssql",
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Default, Type)]
pub struct ConnectionConfig {
    pub id: String,
    pub name: String,
    pub driver: DatabaseDriver,
    pub host: Option<String>,
    pub port: Option<u16>,
    #[serde(default)]
    pub database: String,
    pub user: Option<String>,
    pub folder: Option<String>,
    #[serde(default, alias = "sslMode")]
    pub ssl_mode: Option<String>,
    #[serde(default, alias = "timeoutSeconds")]
    pub timeout_seconds: Option<u32>,
    #[serde(default, alias = "queryTimeoutSeconds")]
    pub query_timeout_seconds: Option<u32>,
    #[serde(default, alias = "autoReconnect")]
    pub auto_reconnect: Option<bool>,
    #[serde(default, alias = "readOnly")]
    pub read_only: Option<bool>,
    #[serde(default, alias = "compatibilityPreset")]
    pub compatibility_preset: Option<String>,
    #[serde(default)]
    pub charset: Option<String>,
}
