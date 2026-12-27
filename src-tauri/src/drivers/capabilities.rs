use crate::models::connection::DatabaseDriver;
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum ServerDialect {
    MySql,
    MariaDb,
    TiDb,
    Postgres,
    Mssql,
    Sqlite,
    DuckDb,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerVersionInfo {
    pub dialect: ServerDialect,
    pub major: u16,
    pub minor: u16,
    pub patch: u16,
    pub raw_version: String,
    pub is_legacy: bool,
    pub probe_failed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerCapabilities {
    pub has_information_schema: bool,
    pub has_routines_and_triggers: bool,
    pub has_views: bool,
    pub has_pg_prokind: bool,
    pub has_pg_partitioned_tables: bool,
    pub has_mssql_sequences: bool,
    pub has_offset_fetch: bool,
    pub has_explain_json: bool,
    pub supports_utf8mb4: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerProfile {
    pub version: ServerVersionInfo,
    pub capabilities: ServerCapabilities,
    pub preset_applied: Option<String>,
    pub effective_charset: Option<String>,
}

fn parse_numeric_triplet(raw: &str) -> Option<(u16, u16, u16)> {
    let start = raw.find(|c: char| c.is_ascii_digit())?;
    let numeric_part: String = raw[start..]
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let mut parts = numeric_part.split('.');
    let major = parts.next()?.parse::<u16>().ok()?;
    let minor = parts.next()?.parse::<u16>().ok()?;
    let patch = parts
        .next()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(0);
    Some((major, minor, patch))
}

fn dialect_from_driver(driver: DatabaseDriver) -> ServerDialect {
    match driver {
        DatabaseDriver::Mysql => ServerDialect::MySql,
        DatabaseDriver::Mariadb => ServerDialect::MariaDb,
        DatabaseDriver::Postgres => ServerDialect::Postgres,
        DatabaseDriver::Mssql => ServerDialect::Mssql,
        DatabaseDriver::Sqlite => ServerDialect::Sqlite,
        DatabaseDriver::Duckdb => ServerDialect::DuckDb,
    }
}

pub fn parse_mysql_version(raw: &str) -> ServerVersionInfo {
    let lower = raw.to_ascii_lowercase();
    let dialect = if lower.contains("mariadb") {
        ServerDialect::MariaDb
    } else if lower.contains("tidb") {
        ServerDialect::TiDb
    } else {
        ServerDialect::MySql
    };

    if let Some((major, minor, patch)) = parse_numeric_triplet(raw) {
        let is_legacy = match dialect {
            ServerDialect::MariaDb => major < 10 || (major == 10 && minor < 2),
            ServerDialect::TiDb => false,
            _ => major < 5 || (major == 5 && minor < 7),
        };
        ServerVersionInfo {
            dialect,
            major,
            minor,
            patch,
            raw_version: raw.trim().to_string(),
            is_legacy,
            probe_failed: false,
        }
    } else {
        ServerVersionInfo {
            dialect,
            major: 0,
            minor: 0,
            patch: 0,
            raw_version: raw.trim().to_string(),
            is_legacy: true,
            probe_failed: true,
        }
    }
}

pub fn parse_postgres_version(raw: &str) -> ServerVersionInfo {
    if let Some((major, minor, patch)) = parse_numeric_triplet(raw) {
        ServerVersionInfo {
            dialect: ServerDialect::Postgres,
            major,
            minor,
            patch,
            raw_version: raw.trim().to_string(),
            is_legacy: major < 11,
            probe_failed: false,
        }
    } else {
        ServerVersionInfo {
            dialect: ServerDialect::Postgres,
            major: 0,
            minor: 0,
            patch: 0,
            raw_version: raw.trim().to_string(),
            is_legacy: true,
            probe_failed: true,
        }
    }
}

pub fn parse_mssql_version(raw: &str) -> ServerVersionInfo {
    if let Some((major, minor, patch)) = parse_numeric_triplet(raw) {
        ServerVersionInfo {
            dialect: ServerDialect::Mssql,
            major,
            minor,
            patch,
            raw_version: raw.trim().to_string(),
            is_legacy: major < 11,
            probe_failed: false,
        }
    } else {
        ServerVersionInfo {
            dialect: ServerDialect::Mssql,
            major: 0,
            minor: 0,
            patch: 0,
            raw_version: raw.trim().to_string(),
            is_legacy: true,
            probe_failed: true,
        }
    }
}

pub fn capabilities_for_version(info: &ServerVersionInfo) -> ServerCapabilities {
    if info.probe_failed {
        return match info.dialect {
            ServerDialect::MySql | ServerDialect::MariaDb | ServerDialect::TiDb => {
                ServerCapabilities {
                    has_information_schema: false,
                    has_routines_and_triggers: false,
                    has_views: false,
                    has_pg_prokind: false,
                    has_pg_partitioned_tables: false,
                    has_mssql_sequences: false,
                    has_offset_fetch: false,
                    has_explain_json: false,
                    supports_utf8mb4: false,
                }
            }
            ServerDialect::Postgres => ServerCapabilities {
                has_information_schema: true,
                has_routines_and_triggers: true,
                has_views: true,
                has_pg_prokind: false,
                has_pg_partitioned_tables: false,
                has_mssql_sequences: false,
                has_offset_fetch: false,
                has_explain_json: false,
                supports_utf8mb4: true,
            },
            ServerDialect::Mssql => ServerCapabilities {
                has_information_schema: true,
                has_routines_and_triggers: true,
                has_views: true,
                has_pg_prokind: false,
                has_pg_partitioned_tables: false,
                has_mssql_sequences: false,
                has_offset_fetch: false,
                has_explain_json: false,
                supports_utf8mb4: true,
            },
            _ => ServerCapabilities {
                has_information_schema: false,
                has_routines_and_triggers: false,
                has_views: true,
                has_pg_prokind: false,
                has_pg_partitioned_tables: false,
                has_mssql_sequences: false,
                has_offset_fetch: false,
                has_explain_json: false,
                supports_utf8mb4: true,
            },
        };
    }

    match info.dialect {
        ServerDialect::MySql => {
            let v = (info.major, info.minor, info.patch);
            let has_info_schema = v >= (5, 0, 0);
            let has_routines = v >= (5, 0, 2);
            let has_explain_json = v >= (5, 6, 0);
            let supports_utf8mb4 = v >= (5, 5, 3);
            ServerCapabilities {
                has_information_schema: has_info_schema,
                has_routines_and_triggers: has_routines,
                has_views: has_info_schema,
                has_pg_prokind: false,
                has_pg_partitioned_tables: false,
                has_mssql_sequences: false,
                has_offset_fetch: false,
                has_explain_json,
                supports_utf8mb4,
            }
        }
        ServerDialect::MariaDb => {
            let v = (info.major, info.minor, info.patch);
            ServerCapabilities {
                has_information_schema: true,
                has_routines_and_triggers: true,
                has_views: true,
                has_pg_prokind: false,
                has_pg_partitioned_tables: false,
                has_mssql_sequences: false,
                has_offset_fetch: false,
                has_explain_json: v >= (10, 1, 0),
                supports_utf8mb4: v >= (5, 5, 0),
            }
        }
        ServerDialect::TiDb => ServerCapabilities {
            has_information_schema: true,
            has_routines_and_triggers: true,
            has_views: true,
            has_pg_prokind: false,
            has_pg_partitioned_tables: false,
            has_mssql_sequences: false,
            has_offset_fetch: false,
            has_explain_json: true,
            supports_utf8mb4: true,
        },
        ServerDialect::Postgres => ServerCapabilities {
            has_information_schema: true,
            has_routines_and_triggers: true,
            has_views: true,
            has_pg_prokind: info.major >= 11,
            has_pg_partitioned_tables: info.major >= 10,
            has_mssql_sequences: false,
            has_offset_fetch: false,
            has_explain_json: info.major >= 9,
            supports_utf8mb4: true,
        },
        ServerDialect::Mssql => ServerCapabilities {
            has_information_schema: true,
            has_routines_and_triggers: true,
            has_views: true,
            has_pg_prokind: false,
            has_pg_partitioned_tables: false,
            has_mssql_sequences: info.major >= 11,
            has_offset_fetch: info.major >= 11,
            has_explain_json: false,
            supports_utf8mb4: true,
        },
        _ => ServerCapabilities {
            has_information_schema: false,
            has_routines_and_triggers: false,
            has_views: true,
            has_pg_prokind: false,
            has_pg_partitioned_tables: false,
            has_mssql_sequences: false,
            has_offset_fetch: false,
            has_explain_json: false,
            supports_utf8mb4: true,
        },
    }
}

pub fn safe_fallback_profile(
    driver: DatabaseDriver,
    raw: Option<String>,
    effective_charset: Option<String>,
) -> ServerProfile {
    let version = ServerVersionInfo {
        dialect: dialect_from_driver(driver),
        major: 0,
        minor: 0,
        patch: 0,
        raw_version: raw.unwrap_or_default(),
        is_legacy: true,
        probe_failed: true,
    };
    let capabilities = capabilities_for_version(&version);
    ServerProfile {
        version,
        capabilities,
        preset_applied: None,
        effective_charset,
    }
}

fn preset_version_info(preset: &str, probed_raw: Option<&str>) -> Option<ServerVersionInfo> {
    let raw = probed_raw.unwrap_or("").trim().to_string();
    match preset {
        "mysql_4_1" => Some(ServerVersionInfo {
            dialect: ServerDialect::MySql,
            major: 4,
            minor: 1,
            patch: 0,
            raw_version: if raw.is_empty() {
                "4.1 (preset)".into()
            } else {
                raw
            },
            is_legacy: true,
            probe_failed: false,
        }),
        "mysql_5_0" => Some(ServerVersionInfo {
            dialect: ServerDialect::MySql,
            major: 5,
            minor: 0,
            patch: 2,
            raw_version: if raw.is_empty() {
                "5.0 (preset)".into()
            } else {
                raw
            },
            is_legacy: true,
            probe_failed: false,
        }),
        "mysql_5_5" => Some(ServerVersionInfo {
            dialect: ServerDialect::MySql,
            major: 5,
            minor: 5,
            patch: 3,
            raw_version: if raw.is_empty() {
                "5.5 (preset)".into()
            } else {
                raw
            },
            is_legacy: true,
            probe_failed: false,
        }),
        "mysql_8_0" => Some(ServerVersionInfo {
            dialect: ServerDialect::MySql,
            major: 8,
            minor: 0,
            patch: 0,
            raw_version: if raw.is_empty() {
                "8.0 (preset)".into()
            } else {
                raw
            },
            is_legacy: false,
            probe_failed: false,
        }),
        "pg_9_10" => Some(ServerVersionInfo {
            dialect: ServerDialect::Postgres,
            major: 9,
            minor: 6,
            patch: 0,
            raw_version: if raw.is_empty() {
                "9.6 (preset)".into()
            } else {
                raw
            },
            is_legacy: true,
            probe_failed: false,
        }),
        "pg_11_plus" => Some(ServerVersionInfo {
            dialect: ServerDialect::Postgres,
            major: 11,
            minor: 0,
            patch: 0,
            raw_version: if raw.is_empty() {
                "11.0 (preset)".into()
            } else {
                raw
            },
            is_legacy: false,
            probe_failed: false,
        }),
        "mssql_2008" => Some(ServerVersionInfo {
            dialect: ServerDialect::Mssql,
            major: 10,
            minor: 50,
            patch: 0,
            raw_version: if raw.is_empty() {
                "10.50 (preset)".into()
            } else {
                raw
            },
            is_legacy: true,
            probe_failed: false,
        }),
        "mssql_2012_plus" => Some(ServerVersionInfo {
            dialect: ServerDialect::Mssql,
            major: 11,
            minor: 0,
            patch: 0,
            raw_version: if raw.is_empty() {
                "11.0 (preset)".into()
            } else {
                raw
            },
            is_legacy: false,
            probe_failed: false,
        }),
        _ => None,
    }
}

pub fn resolve_server_profile(
    driver: DatabaseDriver,
    preset: Option<&str>,
    probed_raw: Option<&str>,
    effective_charset: Option<String>,
) -> ServerProfile {
    let normalized_preset = preset
        .map(str::trim)
        .filter(|p| !p.is_empty() && !p.eq_ignore_ascii_case("auto"));

    if let Some(p) = normalized_preset {
        if let Some(version) = preset_version_info(p, probed_raw) {
            let capabilities = capabilities_for_version(&version);
            return ServerProfile {
                version,
                capabilities,
                preset_applied: Some(p.to_string()),
                effective_charset,
            };
        }
    }

    let Some(raw) = probed_raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return safe_fallback_profile(driver, probed_raw.map(str::to_string), effective_charset);
    };

    let version = match driver {
        DatabaseDriver::Mysql | DatabaseDriver::Mariadb => parse_mysql_version(raw),
        DatabaseDriver::Postgres => parse_postgres_version(raw),
        DatabaseDriver::Mssql => parse_mssql_version(raw),
        DatabaseDriver::Sqlite | DatabaseDriver::Duckdb => ServerVersionInfo {
            dialect: dialect_from_driver(driver),
            major: 0,
            minor: 0,
            patch: 0,
            raw_version: raw.to_string(),
            is_legacy: false,
            probe_failed: false,
        },
    };
    let capabilities = capabilities_for_version(&version);
    ServerProfile {
        version,
        capabilities,
        preset_applied: None,
        effective_charset,
    }
}

pub fn mysql_charset_candidates(preset: Option<&str>, manual_charset: Option<&str>) -> Vec<String> {
    if let Some(manual) = manual_charset
        .map(str::trim)
        .filter(|c| !c.is_empty() && !c.eq_ignore_ascii_case("auto"))
    {
        return vec![manual.to_string()];
    }

    match preset.map(str::trim) {
        Some("mysql_4_1" | "mysql_5_0") => vec!["utf8".to_string(), "latin1".to_string()],
        _ => vec![
            "utf8mb4".to_string(),
            "utf8".to_string(),
            "latin1".to_string(),
        ],
    }
}

pub fn is_mysql_unknown_charset_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("unknown character set")
        || lower.contains("unsupported charset")
        || lower.contains("1115")
        || (lower.contains("character set") && lower.contains("not compiled"))
        || (lower.contains("collation") && lower.contains("unknown"))
}

pub fn map_legacy_connection_error(driver: DatabaseDriver, err: &str) -> Option<String> {
    let lower = err.to_ascii_lowercase();

    if driver.is_mysql_compatible()
        && (lower.contains("mysql_old_password")
            || lower.contains("old_password")
            || lower.contains("pre-4.1")
            || lower.contains("insecure authentication"))
    {
        return Some(format!(
            "Legacy authentication (mysql_old_password) is not supported by the driver. Upgrade the database user's password hash to mysql_native_password (SET PASSWORD FOR user = PASSWORD('...')) or use a newer account. Original error: {}",
            err
        ));
    }

    if lower.contains("tls")
        || lower.contains("handshake")
        || lower.contains("protocol version")
        || lower.contains("rustls")
        || lower.contains("eof")
        || lower.contains("received fatal alert")
    {
        return Some(format!(
            "TLS handshake failed (legacy servers with TLS 1.0/1.1 are not supported by rustls). Connect via an SSH Tunnel or opt-in to SSL Mode: Disabled in Connection Settings. Original error: {}",
            err
        ));
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_mysql_and_mariadb_versions() {
        let m41 = parse_mysql_version("4.1.22-standard");
        assert_eq!(m41.dialect, ServerDialect::MySql);
        assert_eq!((m41.major, m41.minor, m41.patch), (4, 1, 22));
        assert!(m41.is_legacy);
        assert!(!m41.probe_failed);

        let m51 = parse_mysql_version("5.1.73-log");
        assert!(m51.is_legacy);
        let c51 = capabilities_for_version(&m51);
        assert!(c51.has_information_schema);
        assert!(c51.has_routines_and_triggers);
        assert!(!c51.supports_utf8mb4);
        assert!(!c51.has_explain_json);

        let m55 = parse_mysql_version("5.5.62");
        assert!(m55.is_legacy);
        assert!(capabilities_for_version(&m55).supports_utf8mb4);

        let m80 = parse_mysql_version("8.0.36");
        assert!(!m80.is_legacy);
        assert!(capabilities_for_version(&m80).has_explain_json);

        let maria55 = parse_mysql_version("5.5.68-MariaDB");
        assert_eq!(maria55.dialect, ServerDialect::MariaDb);
        assert!(maria55.is_legacy);
        assert!(capabilities_for_version(&maria55).supports_utf8mb4);
        assert!(!capabilities_for_version(&maria55).has_explain_json);

        let maria1011 = parse_mysql_version("10.11.6-MariaDB-1:10.11.6");
        assert_eq!(maria1011.dialect, ServerDialect::MariaDb);
        assert!(!maria1011.is_legacy);
        assert!(capabilities_for_version(&maria1011).has_explain_json);

        let tidb = parse_mysql_version("8.0.11-TiDB-v7.5.0");
        assert_eq!(tidb.dialect, ServerDialect::TiDb);
        assert!(!tidb.is_legacy);
    }

    #[test]
    fn test_parse_postgres_versions() {
        let pg94 = parse_postgres_version("9.4.26");
        assert!(pg94.is_legacy);
        let c94 = capabilities_for_version(&pg94);
        assert!(!c94.has_pg_prokind);
        assert!(!c94.has_pg_partitioned_tables);
        assert!(c94.has_explain_json);

        let pg10 = parse_postgres_version("10.23 (Debian 10.23-1.pgdg110+1)");
        assert!(pg10.is_legacy);
        let c10 = capabilities_for_version(&pg10);
        assert!(!c10.has_pg_prokind);
        assert!(c10.has_pg_partitioned_tables);

        let pg16 = parse_postgres_version("16.2");
        assert!(!pg16.is_legacy);
        let c16 = capabilities_for_version(&pg16);
        assert!(c16.has_pg_prokind);
        assert!(c16.has_pg_partitioned_tables);
    }

    #[test]
    fn test_parse_mssql_versions() {
        let mssql2008 = parse_mssql_version("10.0.6000.29");
        assert!(mssql2008.is_legacy);
        let c2008 = capabilities_for_version(&mssql2008);
        assert!(!c2008.has_offset_fetch);
        assert!(!c2008.has_mssql_sequences);

        let mssql2008r2 = parse_mssql_version("10.50.6000.34");
        assert!(mssql2008r2.is_legacy);
        assert!(!capabilities_for_version(&mssql2008r2).has_offset_fetch);

        let mssql2012 = parse_mssql_version("11.0.7001.0");
        assert!(!mssql2012.is_legacy);
        let c2012 = capabilities_for_version(&mssql2012);
        assert!(c2012.has_offset_fetch);
        assert!(c2012.has_mssql_sequences);
    }

    #[test]
    fn test_probe_failure_and_malformed_version_fallback() {
        let malformed = parse_mysql_version("custom-proxy-banner");
        assert!(malformed.probe_failed);
        assert!(malformed.is_legacy);
        let caps = capabilities_for_version(&malformed);
        assert!(!caps.has_information_schema);
        assert!(!caps.supports_utf8mb4);

        let empty_probe = resolve_server_profile(DatabaseDriver::Postgres, None, None, None);
        assert!(empty_probe.version.probe_failed);
        assert!(!empty_probe.capabilities.has_pg_prokind);
        assert!(!empty_probe.capabilities.has_pg_partitioned_tables);

        let preset_override = resolve_server_profile(
            DatabaseDriver::Mysql,
            Some("mysql_4_1"),
            Some("8.0.36"),
            Some("latin1".to_string()),
        );
        assert_eq!(preset_override.version.major, 4);
        assert_eq!(preset_override.preset_applied.as_deref(), Some("mysql_4_1"));
        assert!(!preset_override.capabilities.has_information_schema);
    }

    #[test]
    fn test_charset_candidates_and_error_mapping() {
        assert_eq!(
            mysql_charset_candidates(None, None),
            vec!["utf8mb4", "utf8", "latin1"]
        );
        assert_eq!(
            mysql_charset_candidates(Some("mysql_4_1"), None),
            vec!["utf8", "latin1"]
        );
        assert_eq!(
            mysql_charset_candidates(Some("mysql_4_1"), Some("tis620")),
            vec!["tis620"]
        );

        assert!(is_mysql_unknown_charset_error(
            "Unknown character set: 'utf8mb4'"
        ));
        assert!(!is_mysql_unknown_charset_error("Access denied for user"));

        let old_pwd = map_legacy_connection_error(
            DatabaseDriver::Mysql,
            "Server requires mysql_old_password authentication",
        )
        .unwrap();
        assert!(old_pwd.contains("mysql_native_password"));

        let tls_err = map_legacy_connection_error(
            DatabaseDriver::Mssql,
            "rustls handshake failed: received fatal alert ProtocolVersion",
        )
        .unwrap();
        assert!(tls_err.contains("SSH Tunnel"));
        assert!(tls_err.contains("SSL Mode: Disabled"));
    }
}
