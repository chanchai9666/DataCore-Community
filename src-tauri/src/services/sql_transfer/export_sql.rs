use crate::drivers::{Chunk, DatabaseConnection};
use crate::error::AppError;
use crate::models::transfer::{SqlExportOptions, SqlExportResult, TransferProgress};
use crate::models::{CellValue, DatabaseDriver};
use crate::services::data_transfer::{
    generate_batch_insert_cells_sql_batches, is_transfer_cancelled, quote_identifier,
    quote_qualified_table, remove_cancellation_token, ProgressThrottler, SqlLiteralDialect,
};
use crate::services::table_list::get_table_list_metadata_impl;
use crate::services::transfer_compression::{detect_compression, AsyncCompressedFileWriter};

/// Dumps table DDL and data into a local SQL script file using streaming pagination.
pub async fn export_sql_impl(
    conn: &dyn DatabaseConnection,
    driver: DatabaseDriver,
    options: &SqlExportOptions,
) -> Result<SqlExportResult, AppError> {
    export_sql_with_progress_impl(conn, driver, options, None::<fn(TransferProgress)>).await
}

/// Dumps table DDL and data into a local SQL script file with real-time progress reporting.
/// File I/O is offloaded to a dedicated `spawn_blocking` writer thread via `AsyncCompressedFileWriter`.
pub async fn export_sql_with_progress_impl<F>(
    conn: &dyn DatabaseConnection,
    driver: DatabaseDriver,
    options: &SqlExportOptions,
    on_progress: Option<F>,
) -> Result<SqlExportResult, AppError>
where
    F: Fn(TransferProgress) + Send + Sync,
{
    let start_time = std::time::Instant::now();
    let dialect = driver.as_dialect_str();

    let compression = detect_compression(&options.file_path);
    let mut writer = AsyncCompressedFileWriter::create(&options.file_path, compression)?;
    let mut throttler = ProgressThrottler::default_interval();

    let export_res: Result<(usize, usize), AppError> = async {
        let header = format!(
            "-- --------------------------------------------------------\n\
             -- DataCore SQL Dump\n\
             -- Target: {}\n\
             -- Generated at: {}\n\
             -- --------------------------------------------------------\n\n",
            dialect,
            chrono::Utc::now().to_rfc3339()
        );
        writer.write_all(header.as_bytes()).await?;

        if matches!(driver, DatabaseDriver::Mysql | DatabaseDriver::Mariadb) {
            writer.write_all(b"SET FOREIGN_KEY_CHECKS = 0;\n\n").await?;
        } else if matches!(driver, DatabaseDriver::Sqlite) {
            writer.write_all(b"PRAGMA foreign_keys = OFF;\n\n").await?;
        }

        let max_batch = if dialect == "mssql" { 1000 } else { 2000 };
        let batch_size = options.batch_size.unwrap_or(500).clamp(1, max_batch);
        let mut total_rows = 0usize;

        let tables_meta_res =
            get_table_list_metadata_impl(conn, driver, options.schema.as_deref()).await;
        let tables_meta = match tables_meta_res {
            Ok(meta) => meta,
            Err(e) => {
                if options.tables.is_empty() {
                    return Err(e);
                }
                Vec::new()
            }
        };
        let table_row_map: std::collections::HashMap<String, usize> = tables_meta
            .iter()
            .map(|t| (t.name.clone(), t.approx_row_count.max(0) as usize))
            .collect();

        let target_tables = if options.tables.is_empty() {
            tables_meta.into_iter().map(|t| t.name).collect::<Vec<_>>()
        } else {
            options.tables.clone()
        };
        let total_tables = target_tables.len();
        let estimated_total_rows: usize = target_tables
            .iter()
            .map(|t| table_row_map.get(t).copied().unwrap_or(0))
            .sum();

        for (table_idx, table) in target_tables.iter().enumerate() {
            if let Some(ref jid) = options.job_id {
                if is_transfer_cancelled(jid) {
                    return Err(AppError::Cancelled(
                        "SQL export cancelled by user".to_string(),
                    ));
                }
            }

            if let Some(ref cb) = on_progress {
                let pct = if options.include_data && estimated_total_rows > 0 {
                    ((total_rows as f64 / estimated_total_rows as f64) * 100.0).clamp(0.0, 99.0)
                } else if total_tables > 0 {
                    ((table_idx as f64 / total_tables as f64) * 100.0).clamp(0.0, 99.0)
                } else {
                    0.0
                };
                cb(TransferProgress {
                    current_row: if estimated_total_rows > 0 {
                        total_rows
                    } else {
                        table_idx
                    },
                    total_rows: Some(if estimated_total_rows > 0 {
                        estimated_total_rows.max(total_rows)
                    } else {
                        total_tables.max(1)
                    }),
                    status: format!("Exporting {} ({}/{})", table, table_idx + 1, total_tables),
                    job_id: options.job_id.clone(),
                    rows_processed: Some(total_rows),
                    bytes_written: Some(writer.bytes_written_so_far()),
                    elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                    percent: Some(pct),
                    ..Default::default()
                });
            }

            let mut table_header = format!(
                "--\n-- Table structure and data for `{}`\n--\n\n",
                table.replace(['\r', '\n'], " ")
            );

            let schema_name = options.schema.as_deref();

            // 1. Drop Table statement
            if options.include_drop_table {
                let drop_sql = match driver {
                    DatabaseDriver::Sqlite => {
                        format!("DROP TABLE IF EXISTS \"{}\";\n", table.replace('"', "\"\""))
                    }
                    DatabaseDriver::Mysql | DatabaseDriver::Mariadb => {
                        format!("DROP TABLE IF EXISTS `{}`;\n", table.replace('`', "``"))
                    }
                    DatabaseDriver::Postgres => {
                        let s_name = schema_name.unwrap_or("public");
                        format!(
                            "DROP TABLE IF EXISTS \"{}\".\"{}\" CASCADE;\n",
                            s_name.replace('"', "\"\""),
                            table.replace('"', "\"\"")
                        )
                    }
                    DatabaseDriver::Duckdb => {
                        format!("DROP TABLE IF EXISTS \"{}\";\n", table.replace('"', "\"\""))
                    }
                    DatabaseDriver::Mssql => {
                        format!(
                            "DROP TABLE IF EXISTS {};\n",
                            crate::drivers::build_mssql_object_ref(schema_name, table)
                        )
                    }
                };
                table_header.push_str(&drop_sql);
            }
            writer.write_all(table_header.as_bytes()).await?;

            // 2. DDL Structure
            if options.include_structure {
                let mut ddl_buf = String::new();
                match driver {
                    DatabaseDriver::Sqlite => {
                        let ddl_query = format!(
                            "SELECT sql FROM sqlite_schema WHERE type='table' AND name = '{}';",
                            table.replace('\'', "''")
                        );
                        let res = conn.execute_query(&ddl_query).await?;
                        for row in res.rows {
                            if let Some(CellValue::Text(ddl)) = row.first() {
                                ddl_buf.push_str(ddl.trim_end_matches(';'));
                                ddl_buf.push_str(";\n\n");
                            }
                        }
                    }
                    DatabaseDriver::Mysql | DatabaseDriver::Mariadb => {
                        let schema_prefix = match schema_name {
                            Some(s) if !s.is_empty() => format!("`{}`.", s.replace('`', "``")),
                            _ => String::new(),
                        };
                        let ddl_query = format!(
                            "SHOW CREATE TABLE {schema_prefix}`{}`;",
                            table.replace('`', "``")
                        );
                        let res = conn.execute_query(&ddl_query).await?;
                        for row in res.rows {
                            if let Some(CellValue::Text(ddl)) = row.get(1) {
                                ddl_buf.push_str(ddl.trim_end_matches(';'));
                                ddl_buf.push_str(";\n\n");
                            }
                        }
                    }
                    DatabaseDriver::Postgres => {
                        let s_name = schema_name.unwrap_or("public");
                        let cols_query = format!(
                            r#"SELECT column_name, data_type, is_nullable, column_default 
                           FROM information_schema.columns 
                           WHERE table_schema = '{}' AND table_name = '{}'
                           ORDER BY ordinal_position;"#,
                            s_name.replace('\'', "''"),
                            table.replace('\'', "''")
                        );
                        let res = conn.execute_query(&cols_query).await?;
                        if !res.rows.is_empty() {
                            let mut col_defs = Vec::new();
                            for row in res.rows {
                                if let (Some(CellValue::Text(name)), Some(CellValue::Text(dtype))) =
                                    (row.first(), row.get(1))
                                {
                                    let is_not_null = row
                                        .get(2)
                                        .and_then(|c| match c {
                                            CellValue::Text(t) => Some(t == "NO"),
                                            _ => None,
                                        })
                                        .unwrap_or(false);
                                    let default_str = if let Some(CellValue::Text(def)) = row.get(3)
                                    {
                                        if !def.is_empty() {
                                            format!(" DEFAULT {}", def)
                                        } else {
                                            String::new()
                                        }
                                    } else {
                                        String::new()
                                    };
                                    let not_null_str = if is_not_null { " NOT NULL" } else { "" };
                                    col_defs.push(format!(
                                        "    \"{}\" {}{}{}",
                                        name.replace('"', "\"\""),
                                        dtype,
                                        default_str,
                                        not_null_str
                                    ));
                                }
                            }

                            // Query primary key constraints
                            let pk_query = format!(
                                r#"SELECT kcu.column_name 
                                   FROM information_schema.table_constraints tc 
                                   JOIN information_schema.key_column_usage kcu 
                                     ON tc.constraint_name = kcu.constraint_name 
                                     AND tc.table_schema = kcu.table_schema 
                                   WHERE tc.constraint_type = 'PRIMARY KEY' 
                                     AND tc.table_schema = '{}' 
                                     AND tc.table_name = '{}' 
                                   ORDER BY kcu.ordinal_position;"#,
                                s_name.replace('\'', "''"),
                                table.replace('\'', "''")
                            );
                            let pk_res = conn.execute_query(&pk_query).await?;
                            let pk_cols: Vec<String> = pk_res
                                .rows
                                .into_iter()
                                .filter_map(|r| match r.first() {
                                    Some(CellValue::Text(c)) => {
                                        Some(format!("\"{}\"", c.replace('"', "\"\"")))
                                    }
                                    _ => None,
                                })
                                .collect();
                            if !pk_cols.is_empty() {
                                col_defs.push(format!("    PRIMARY KEY ({})", pk_cols.join(", ")));
                            }

                            ddl_buf.push_str(&format!(
                                "CREATE TABLE \"{}\".\"{}\" (\n{}\n);\n\n",
                                s_name.replace('"', "\"\""),
                                table.replace('"', "\"\""),
                                col_defs.join(",\n")
                            ));
                        }
                    }
                    DatabaseDriver::Duckdb => {
                        let ddl_query = format!(
                            "SELECT sql FROM duckdb_tables() WHERE table_name = '{}';",
                            table.replace('\'', "''")
                        );
                        let res = conn.execute_query(&ddl_query).await?;
                        for row in res.rows {
                            if let Some(CellValue::Text(ddl)) = row.first() {
                                ddl_buf.push_str(ddl.trim_end_matches(';'));
                                ddl_buf.push_str(";\n\n");
                            }
                        }
                    }
                    DatabaseDriver::Mssql => {
                        if let Ok(ddl) = conn.get_object_ddl(schema_name, table, "table").await {
                            let trimmed = ddl.trim();
                            if !trimmed.is_empty() {
                                ddl_buf.push_str(trimmed.trim_end_matches(';'));
                                ddl_buf.push_str(";\n\n");
                            }
                        }
                        if ddl_buf.is_empty() {
                            let safe_obj =
                                crate::drivers::build_mssql_object_ref(schema_name, table)
                                    .replace(['\r', '\n'], " ");
                            ddl_buf.push_str(&format!("-- DDL for {safe_obj}\n"));
                        }
                    }
                }
                if !ddl_buf.is_empty() {
                    writer.write_all(ddl_buf.as_bytes()).await?;
                }
            }

            // 3. Table Data (Streamed in batches of `batch_size` rows via single-statement stream_query)
            if options.include_data {
                let quoted_table = quote_qualified_table(schema_name, table, dialect);

                let select_sql = format!("SELECT * FROM {};", quoted_table);
                let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(4);
                let stream_fut = conn.stream_query(&select_sql, batch_size, tx);
                let total_rows_ref = &mut total_rows;
                let on_progress_ref = &on_progress;
                let throttler_ref = &mut throttler;
                let job_id_ref = &options.job_id;
                let writer_ref = &mut writer;
                let consume_fut = async {
                    while let Some(chunk) = rx.recv().await {
                        if let Some(ref jid) = job_id_ref {
                            if is_transfer_cancelled(jid) {
                                remove_cancellation_token(jid);
                                drop(rx);
                                return Err(AppError::Cancelled(
                                    "SQL export cancelled by user".to_string(),
                                ));
                            }
                        }

                        if chunk.rows.is_empty() || chunk.columns.is_empty() {
                            continue;
                        }

                        let fetched_count = chunk.rows.len();
                        *total_rows_ref += fetched_count;

                        let quoted_cols: Vec<String> = chunk
                            .columns
                            .iter()
                            .map(|c| quote_identifier(&c.name, dialect))
                            .collect();

                        let cols_joined = quoted_cols.join(", ");

                        const MAX_INSERT_STMT_BYTES: usize = 1024 * 1024;
                        let insert_target_table =
                            if matches!(driver, DatabaseDriver::Mysql | DatabaseDriver::Mariadb) {
                                quote_identifier(table, dialect)
                            } else {
                                quoted_table.clone()
                            };
                        let prefix = format!(
                            "INSERT INTO {} ({}) VALUES\n",
                            insert_target_table, cols_joined
                        );
                        let stmts = match generate_batch_insert_cells_sql_batches(
                            &prefix,
                            &chunk.rows,
                            SqlLiteralDialect::from_dialect(dialect),
                            usize::MAX,
                            MAX_INSERT_STMT_BYTES,
                        ) {
                            Ok(s) => s,
                            Err(e) => {
                                drop(rx);
                                return Err(e);
                            }
                        };
                        let mut insert_block = String::new();
                        for stmt in stmts {
                            insert_block.push_str(&stmt);
                            insert_block.push_str("\n\n");
                        }
                        if !insert_block.is_empty() {
                            if let Err(e) = writer_ref.write_all(insert_block.as_bytes()).await {
                                drop(rx);
                                return Err(e);
                            }
                        }

                        if let Some(ref cb) = on_progress_ref {
                            if throttler_ref.should_emit() {
                                let current = *total_rows_ref;
                                let pct = if estimated_total_rows > 0 {
                                    ((current as f64 / estimated_total_rows as f64) * 100.0)
                                        .clamp(0.0, 99.0)
                                } else if total_tables > 0 {
                                    (((table_idx as f64 + 0.5) / total_tables as f64) * 100.0)
                                        .clamp(0.0, 99.0)
                                } else {
                                    0.0
                                };
                                cb(TransferProgress {
                                    current_row: if estimated_total_rows > 0 {
                                        current
                                    } else {
                                        table_idx + 1
                                    },
                                    total_rows: Some(if estimated_total_rows > 0 {
                                        estimated_total_rows.max(current)
                                    } else {
                                        total_tables.max(1)
                                    }),
                                    status: format!(
                                        "Exporting {} ({}/{})",
                                        table,
                                        table_idx + 1,
                                        total_tables
                                    ),
                                    job_id: job_id_ref.clone(),
                                    rows_processed: Some(current),
                                    bytes_written: Some(writer_ref.bytes_written_so_far()),
                                    elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                                    percent: Some(pct),
                                    ..Default::default()
                                });
                            }
                        }
                    }
                    Ok::<(), AppError>(())
                };

                let (stream_res, consume_res) = tokio::join!(stream_fut, consume_fut);
                consume_res?;
                stream_res?;
            }
        }

        if matches!(driver, DatabaseDriver::Mysql | DatabaseDriver::Mariadb) {
            writer.write_all(b"SET FOREIGN_KEY_CHECKS = 1;\n").await?;
        } else if matches!(driver, DatabaseDriver::Sqlite) {
            writer.write_all(b"PRAGMA foreign_keys = ON;\n").await?;
        }

        Ok((total_tables, total_rows))
    }
    .await;

    if let Some(ref jid) = options.job_id {
        remove_cancellation_token(jid);
    }

    match export_res {
        Ok((total_tables, total_rows)) => {
            let file_size_bytes = writer.finish().await?;

            if let Some(ref cb) = on_progress {
                cb(TransferProgress {
                    current_row: total_rows,
                    total_rows: Some(total_rows.max(1)),
                    status: "done".to_string(),
                    job_id: options.job_id.clone(),
                    rows_processed: Some(total_rows),
                    bytes_written: Some(file_size_bytes),
                    elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                    percent: Some(100.0),
                    ..Default::default()
                });
            }

            Ok(SqlExportResult {
                total_tables,
                total_rows,
                file_size_bytes,
            })
        }
        Err(e) => {
            writer.abort().await;
            Err(e)
        }
    }
}
