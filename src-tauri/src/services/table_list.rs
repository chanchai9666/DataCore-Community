use crate::drivers::DatabaseConnection;
use crate::error::AppError;
use crate::models::query::CellValue;
use crate::models::{DatabaseDriver, TableMetadata};

fn cell_to_string(cell: &CellValue) -> Option<String> {
    match cell {
        CellValue::Text(s) => Some(s.clone()),
        CellValue::Integer(i) => Some(i.to_string()),
        CellValue::Float(f) => Some(f.to_string()),
        _ => None,
    }
}

fn cell_to_i64(cell: &CellValue) -> Option<i64> {
    match cell {
        CellValue::Integer(i) => Some(*i),
        CellValue::Float(f) if f.is_finite() => Some(*f as i64),
        CellValue::Text(s) => {
            let trimmed = s.trim();
            trimmed.parse::<i64>().ok().or_else(|| {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite())
                    .map(|f| f as i64)
            })
        }
        _ => None,
    }
}

fn cell_to_u64(cell: &CellValue) -> Option<u64> {
    match cell {
        CellValue::Integer(i) => u64::try_from(*i).ok(),
        CellValue::Float(f) if f.is_finite() && *f >= 0.0 => Some(*f as u64),
        CellValue::Text(s) => {
            let trimmed = s.trim();
            trimmed.parse::<u64>().ok().or_else(|| {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f as u64)
            })
        }
        _ => None,
    }
}

pub async fn get_table_list_metadata_impl(
    conn: &dyn DatabaseConnection,
    driver: DatabaseDriver,
    schema: Option<&str>,
) -> Result<Vec<TableMetadata>, AppError> {
    match driver {
        DatabaseDriver::Postgres => {
            let schema_name = schema.unwrap_or("public");
            let sql = format!(
                r#"SELECT c.relname as table_name,
                          COALESCE(c.reltuples::bigint, 0) as approx_rows,
                          COALESCE(pg_total_relation_size(c.oid), 0)::bigint as total_bytes,
                          COALESCE(pg_relation_size(c.oid), 0)::bigint as data_bytes,
                          COALESCE(pg_indexes_size(c.oid), 0)::bigint as index_bytes,
                          COALESCE(s.n_dead_tup, 0)::bigint as dead_rows
                   FROM pg_class c
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                   LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
                   WHERE n.nspname = '{}' AND c.relkind = 'r'
                   ORDER BY c.relname;"#,
                schema_name.replace('\'', "''")
            );
            let result = conn.execute_query(&sql).await?;
            let mut list = Vec::new();
            for row in result.rows {
                if row.is_empty() {
                    continue;
                }
                let name = cell_to_string(&row[0]).unwrap_or_default();
                let approx_row_count = if row.len() > 1 {
                    cell_to_i64(&row[1]).unwrap_or(0)
                } else {
                    0
                };
                let total_size_bytes = if row.len() > 2 {
                    cell_to_u64(&row[2]).unwrap_or(0)
                } else {
                    0
                };
                let data_size_bytes = if row.len() > 3 {
                    cell_to_u64(&row[3]).unwrap_or(0)
                } else {
                    0
                };
                let index_size_bytes = if row.len() > 4 {
                    cell_to_u64(&row[4]).unwrap_or(0)
                } else {
                    0
                };
                let dead_rows = row.get(5).and_then(cell_to_i64);
                list.push(TableMetadata {
                    name,
                    approx_row_count,
                    data_size_bytes,
                    index_size_bytes,
                    total_size_bytes,
                    engine: Some("heap".to_string()),
                    collation: None,
                    comment: None,
                    created_at: None,
                    dead_rows,
                    free_size_bytes: None,
                });
            }
            Ok(list)
        }
        DatabaseDriver::Mysql | DatabaseDriver::Mariadb => {
            let has_info_schema = conn
                .server_profile()
                .map(|p| p.capabilities.has_information_schema)
                .unwrap_or(true);
            if !has_info_schema {
                let sql = match schema.map(str::trim).filter(|s| !s.is_empty()) {
                    Some(s) => format!("SHOW TABLE STATUS FROM `{}`;", s.replace('`', "``")),
                    None => "SHOW TABLE STATUS;".to_string(),
                };
                let result = conn.execute_query(&sql).await?;
                return Ok(parse_mysql_show_table_status(&result));
            }
            let schema_clause = if let Some(s) = schema.map(str::trim).filter(|s| !s.is_empty()) {
                let escaped = s.replace('\\', "\\\\").replace('\'', "''");
                format!("TABLE_SCHEMA = '{}'", escaped)
            } else {
                "TABLE_SCHEMA = COALESCE(DATABASE(), (SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') ORDER BY SCHEMA_NAME LIMIT 1))".to_string()
            };
            let sql = format!(
                r#"SELECT TABLE_NAME,
                          COALESCE(TABLE_ROWS, 0) as approx_rows,
                          COALESCE(DATA_LENGTH, 0) as data_bytes,
                          COALESCE(INDEX_LENGTH, 0) as index_bytes,
                          COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0) as total_bytes,
                          ENGINE,
                          TABLE_COLLATION,
                          TABLE_COMMENT,
                          CREATE_TIME,
                          COALESCE(DATA_FREE, 0) as free_bytes
                   FROM information_schema.TABLES
                   WHERE {} AND TABLE_TYPE = 'BASE TABLE'
                   ORDER BY TABLE_NAME;"#,
                schema_clause
            );
            let result = conn.execute_query(&sql).await?;
            let mut list = Vec::new();
            for row in result.rows {
                if row.is_empty() {
                    continue;
                }
                let name = cell_to_string(&row[0]).unwrap_or_default();
                let approx_row_count = if row.len() > 1 {
                    cell_to_i64(&row[1]).unwrap_or(0)
                } else {
                    0
                };
                let data_size_bytes = if row.len() > 2 {
                    cell_to_u64(&row[2]).unwrap_or(0)
                } else {
                    0
                };
                let index_size_bytes = if row.len() > 3 {
                    cell_to_u64(&row[3]).unwrap_or(0)
                } else {
                    0
                };
                let total_size_bytes = if row.len() > 4 {
                    cell_to_u64(&row[4]).unwrap_or(0)
                } else {
                    0
                };
                let engine = if row.len() > 5 {
                    cell_to_string(&row[5])
                } else {
                    None
                };
                let collation = if row.len() > 6 {
                    cell_to_string(&row[6])
                } else {
                    None
                };
                let comment = if row.len() > 7 {
                    cell_to_string(&row[7])
                } else {
                    None
                };
                let created_at = if row.len() > 8 {
                    cell_to_string(&row[8])
                } else {
                    None
                };
                let free_size_bytes = row.get(9).and_then(cell_to_u64);
                list.push(TableMetadata {
                    name,
                    approx_row_count,
                    data_size_bytes,
                    index_size_bytes,
                    total_size_bytes,
                    engine,
                    collation,
                    comment,
                    created_at,
                    dead_rows: None,
                    free_size_bytes,
                });
            }
            Ok(list)
        }
        DatabaseDriver::Sqlite => {
            const SQLITE_COUNT_CHUNK_SIZE: usize = 25;

            let dbstat_sql = "SELECT s.name AS table_name, \
                COALESCE((SELECT SUM(pgsize) FROM dbstat WHERE name = s.name), 0) AS data_bytes, \
                COALESCE((SELECT SUM(d.pgsize) FROM dbstat d \
                          JOIN sqlite_schema i ON i.name = d.name \
                          WHERE i.type = 'index' AND i.tbl_name = s.name), 0) AS index_bytes, \
                COALESCE((SELECT SUM(unused) FROM dbstat WHERE name = s.name), 0) AS free_bytes \
                FROM sqlite_schema s \
                WHERE s.type = 'table' AND s.name NOT LIKE 'sqlite_%' \
                ORDER BY s.name;";

            let mut list: Vec<TableMetadata> = match conn.execute_query(dbstat_sql).await {
                Ok(result) => result
                    .rows
                    .into_iter()
                    .filter(|row| !row.is_empty())
                    .map(|row| {
                        let name = cell_to_string(&row[0]).unwrap_or_default();
                        let data_size_bytes = row.get(1).and_then(cell_to_u64).unwrap_or(0);
                        let index_size_bytes = row.get(2).and_then(cell_to_u64).unwrap_or(0);
                        let free_size_bytes = row.get(3).and_then(cell_to_u64);
                        TableMetadata {
                            name,
                            approx_row_count: -1,
                            data_size_bytes,
                            index_size_bytes,
                            total_size_bytes: data_size_bytes.saturating_add(index_size_bytes),
                            engine: Some("SQLite".to_string()),
                            collation: None,
                            comment: None,
                            created_at: None,
                            dead_rows: None,
                            free_size_bytes,
                        }
                    })
                    .collect(),
                Err(_) => {
                    let fallback_sql = "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;";
                    let result = conn.execute_query(fallback_sql).await?;
                    result
                        .rows
                        .into_iter()
                        .filter(|row| !row.is_empty())
                        .map(|row| TableMetadata {
                            name: cell_to_string(&row[0]).unwrap_or_default(),
                            approx_row_count: -1,
                            data_size_bytes: 0,
                            index_size_bytes: 0,
                            total_size_bytes: 0,
                            engine: Some("SQLite".to_string()),
                            collation: None,
                            comment: None,
                            created_at: None,
                            dead_rows: None,
                            free_size_bytes: None,
                        })
                        .collect()
                }
            };

            let mut row_counts: std::collections::HashMap<String, i64> =
                std::collections::HashMap::with_capacity(list.len());

            const SQLITE_FAST_ESTIMATE_THRESHOLD_BYTES: u64 = 1_048_576; // 1 MiB

            // Check sqlite_stat1 first for large tables (> 1 MiB)
            let mut stat1_counts: std::collections::HashMap<String, i64> =
                std::collections::HashMap::new();
            if list
                .iter()
                .any(|t| t.data_size_bytes > SQLITE_FAST_ESTIMATE_THRESHOLD_BYTES)
            {
                if let Ok(stat_res) = conn
                    .execute_query("SELECT tbl, stat FROM sqlite_stat1;")
                    .await
                {
                    for row in stat_res.rows {
                        if row.len() >= 2 {
                            if let (Some(tbl), Some(stat_str)) =
                                (cell_to_string(&row[0]), cell_to_string(&row[1]))
                            {
                                if let Some(est) = stat_str
                                    .split_whitespace()
                                    .next()
                                    .and_then(|s| s.parse::<i64>().ok())
                                {
                                    stat1_counts.entry(tbl).or_insert(est);
                                }
                            }
                        }
                    }
                }
            }

            let mut need_query: Vec<&TableMetadata> = Vec::with_capacity(list.len());
            for t in &list {
                if t.data_size_bytes > SQLITE_FAST_ESTIMATE_THRESHOLD_BYTES {
                    if let Some(&est) = stat1_counts.get(&t.name) {
                        row_counts.insert(t.name.clone(), est);
                        continue;
                    }
                }
                need_query.push(t);
            }

            for chunk in need_query.chunks(SQLITE_COUNT_CHUNK_SIZE) {
                let parts: Vec<String> = chunk
                    .iter()
                    .map(|t| {
                        let escaped_lit = t.name.replace('\'', "''");
                        let escaped_ident = t.name.replace('"', "\"\"");
                        if t.data_size_bytes > SQLITE_FAST_ESTIMATE_THRESHOLD_BYTES {
                            format!(
                                "SELECT '{}' AS tbl, COALESCE(MAX(_rowid_), 0) AS cnt FROM \"{}\"",
                                escaped_lit, escaped_ident
                            )
                        } else {
                            format!(
                                "SELECT '{}' AS tbl, COUNT(*) AS cnt FROM \"{}\"",
                                escaped_lit, escaped_ident
                            )
                        }
                    })
                    .collect();
                let batch_sql = format!("{};", parts.join(" UNION ALL "));
                match conn.execute_query(&batch_sql).await {
                    Ok(res) => {
                        for row in res.rows {
                            if row.len() >= 2 {
                                if let (Some(tbl), Some(cnt)) =
                                    (cell_to_string(&row[0]), cell_to_i64(&row[1]))
                                {
                                    row_counts.insert(tbl, cnt);
                                }
                            }
                        }
                    }
                    Err(_) => {
                        // Fall back to per-table MAX(_rowid_) / COUNT(*) so a single unreadable/virtual
                        // or WITHOUT ROWID table does not prevent row counts for the remaining tables.
                        for t in chunk {
                            let escaped_ident = t.name.replace('"', "\"\"");
                            let fast_sql =
                                if t.data_size_bytes > SQLITE_FAST_ESTIMATE_THRESHOLD_BYTES {
                                    format!(
                                        "SELECT COALESCE(MAX(_rowid_), 0) FROM \"{}\";",
                                        escaped_ident
                                    )
                                } else {
                                    format!("SELECT COUNT(*) FROM \"{}\";", escaped_ident)
                                };
                            let res = match conn.execute_query(&fast_sql).await {
                                Ok(r) => Ok(r),
                                Err(_)
                                    if t.data_size_bytes > SQLITE_FAST_ESTIMATE_THRESHOLD_BYTES =>
                                {
                                    let fallback =
                                        format!("SELECT COUNT(*) FROM \"{}\";", escaped_ident);
                                    conn.execute_query(&fallback).await
                                }
                                Err(e) => Err(e),
                            };
                            if let Ok(res) = res {
                                if let Some(cnt) = res
                                    .rows
                                    .first()
                                    .and_then(|r| r.first())
                                    .and_then(cell_to_i64)
                                {
                                    row_counts.insert(t.name.clone(), cnt);
                                }
                            }
                        }
                    }
                }
            }

            for item in &mut list {
                if let Some(&cnt) = row_counts.get(&item.name) {
                    item.approx_row_count = cnt;
                }
            }

            Ok(list)
        }
        DatabaseDriver::Duckdb => {
            let sql = "SELECT table_name FROM information_schema.tables WHERE table_type='BASE TABLE' ORDER BY table_name;";
            let result = conn.execute_query(sql).await?;
            let mut list = Vec::new();
            for row in result.rows {
                if row.is_empty() {
                    continue;
                }
                let name = cell_to_string(&row[0]).unwrap_or_default();
                list.push(TableMetadata {
                    name,
                    approx_row_count: -1,
                    data_size_bytes: 0,
                    index_size_bytes: 0,
                    total_size_bytes: 0,
                    engine: Some("DuckDB".to_string()),
                    collation: None,
                    comment: None,
                    created_at: None,
                    dead_rows: None,
                    free_size_bytes: None,
                });
            }
            Ok(list)
        }
        DatabaseDriver::Mssql => {
            let sql = match schema.map(str::trim).filter(|s| !s.is_empty()) {
                Some(sch) => {
                    let (db_opt, schema_name) =
                        crate::drivers::parse_mssql_schema_qualifier(Some(sch));
                    if let Some(db) = db_opt {
                        let escaped_db = db.replace(']', "]]");
                        let escaped_schema = schema_name.replace('\'', "''");
                        format!(
                            "SELECT t.name FROM [{escaped_db}].sys.tables t JOIN [{escaped_db}].sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = '{escaped_schema}' ORDER BY t.name;"
                        )
                    } else {
                        let escaped_schema = schema_name.replace('\'', "''");
                        format!(
                            "SELECT t.name FROM sys.tables t JOIN sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = '{escaped_schema}' ORDER BY t.name;"
                        )
                    }
                }
                None => "SELECT t.name FROM sys.tables t ORDER BY t.name;".to_string(),
            };
            let result = conn.execute_query(&sql).await?;
            let mut list = Vec::new();
            for row in result.rows {
                if row.is_empty() {
                    continue;
                }
                let name = cell_to_string(&row[0]).unwrap_or_default();
                list.push(TableMetadata {
                    name,
                    approx_row_count: -1,
                    data_size_bytes: 0,
                    index_size_bytes: 0,
                    total_size_bytes: 0,
                    engine: Some("MSSQL".to_string()),
                    collation: None,
                    comment: None,
                    created_at: None,
                    dead_rows: None,
                    free_size_bytes: None,
                });
            }
            Ok(list)
        }
    }
}

pub(crate) fn parse_mysql_show_table_status(
    result: &crate::models::QueryResult,
) -> Vec<TableMetadata> {
    let col_idx = |target: &str| -> Option<usize> {
        result
            .columns
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case(target))
    };
    let name_i = col_idx("Name").unwrap_or(0);
    let engine_i = col_idx("Engine").unwrap_or(1);
    let rows_i = col_idx("Rows").unwrap_or(4);
    let data_i = col_idx("Data_length").unwrap_or(6);
    let index_i = col_idx("Index_length").unwrap_or(8);
    let free_i = col_idx("Data_free").unwrap_or(9);
    let created_i = col_idx("Create_time").unwrap_or(11);
    let coll_i = col_idx("Collation").unwrap_or(14);
    let comment_i = col_idx("Comment").unwrap_or(17);

    let mut list = Vec::new();
    for row in &result.rows {
        let Some(name) = row.get(name_i).and_then(cell_to_string) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let engine = row.get(engine_i).and_then(cell_to_string);
        if engine.is_none() {
            // In SHOW TABLE STATUS, views have NULL Engine
            continue;
        }
        let approx_row_count = row.get(rows_i).and_then(cell_to_i64).unwrap_or(0);
        let data_size_bytes = row.get(data_i).and_then(cell_to_u64).unwrap_or(0);
        let index_size_bytes = row.get(index_i).and_then(cell_to_u64).unwrap_or(0);
        let total_size_bytes = data_size_bytes.saturating_add(index_size_bytes);
        let free_size_bytes = row.get(free_i).and_then(cell_to_u64);
        let created_at = row.get(created_i).and_then(cell_to_string);
        let collation = row.get(coll_i).and_then(cell_to_string);
        let comment = row.get(comment_i).and_then(cell_to_string);
        list.push(TableMetadata {
            name,
            approx_row_count,
            data_size_bytes,
            index_size_bytes,
            total_size_bytes,
            engine,
            collation,
            comment,
            created_at,
            dead_rows: None,
            free_size_bytes,
        });
    }
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{CellValue, ColumnMeta, QueryResult};

    #[test]
    fn test_parse_mysql_show_table_status_skips_views_and_extracts_sizes() {
        let cols = vec![
            ColumnMeta::new("Name", "VARCHAR", false),
            ColumnMeta::new("Engine", "VARCHAR", true),
            ColumnMeta::new("Rows", "BIGINT", true),
            ColumnMeta::new("Data_length", "BIGINT", true),
            ColumnMeta::new("Index_length", "BIGINT", true),
            ColumnMeta::new("Data_free", "BIGINT", true),
            ColumnMeta::new("Collation", "VARCHAR", true),
            ColumnMeta::new("Comment", "VARCHAR", true),
        ];
        let res = QueryResult::new(
            cols,
            vec![
                vec![
                    CellValue::Text("users".into()),
                    CellValue::Text("MyISAM".into()),
                    CellValue::Integer(42),
                    CellValue::Integer(2048),
                    CellValue::Integer(1024),
                    CellValue::Integer(0),
                    CellValue::Text("latin1_swedish_ci".into()),
                    CellValue::Text("".into()),
                ],
                vec![
                    CellValue::Text("v_users".into()),
                    CellValue::Null,
                    CellValue::Null,
                    CellValue::Null,
                    CellValue::Null,
                    CellValue::Null,
                    CellValue::Null,
                    CellValue::Text("VIEW".into()),
                ],
            ],
            1,
            None,
        );
        let parsed = parse_mysql_show_table_status(&res);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "users");
        assert_eq!(parsed[0].engine.as_deref(), Some("MyISAM"));
        assert_eq!(parsed[0].approx_row_count, 42);
        assert_eq!(parsed[0].total_size_bytes, 3072);
    }
}
