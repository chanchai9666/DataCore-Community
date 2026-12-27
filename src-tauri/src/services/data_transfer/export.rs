use std::time::Instant;

use super::sql_format::{
    cell_to_csv_field, find_last_complete_csv_record_end, mask_pii_chunk_rows,
    neutralize_csv_copy_chunk, write_pretty_indented_json_row, JsonRow,
};
use super::*;
use crate::drivers::{Chunk, DatabaseConnection};
use crate::error::AppError;
use crate::models::{ExportOptions, ExportResult, JsonStructure, TransferFormat, TransferProgress};
use crate::services::transfer_compression::{detect_compression, AsyncCompressedFileWriter};

/// Streams and executes export to a local file via single-statement streaming without LIMIT/OFFSET pagination.
pub async fn export_data_impl(
    conn: &dyn DatabaseConnection,
    sql: &str,
    file_path: &str,
    options: &ExportOptions,
) -> Result<ExportResult, AppError> {
    export_data_with_progress_impl(conn, sql, file_path, options, None::<fn(TransferProgress)>)
        .await
}

/// Streams and executes export to a local file with optional progress reporting,
/// async on-the-fly gzip/zstd compression, optional PostgreSQL native COPY,
/// and partial file cleanup on cancellation or error.
pub async fn export_data_with_progress_impl<F>(
    conn: &dyn DatabaseConnection,
    sql: &str,
    file_path: &str,
    options: &ExportOptions,
    on_progress: Option<F>,
) -> Result<ExportResult, AppError>
where
    F: Fn(TransferProgress) + Send + Sync,
{
    let check_cancel = || -> Result<(), AppError> {
        if let Some(ref jid) = options.job_id {
            if is_transfer_cancelled(jid) {
                return Err(AppError::Cancelled("Export cancelled by user".to_string()));
            }
        }
        Ok(())
    };

    check_cancel()?;
    let start_time = Instant::now();
    let compression = detect_compression(file_path);
    let mut writer = AsyncCompressedFileWriter::create(file_path, compression)?;

    let res = export_data_inner(
        conn,
        sql,
        options,
        &mut writer,
        &start_time,
        &on_progress,
        &check_cancel,
    )
    .await;

    match res {
        Ok(total_rows) => {
            let file_size_bytes = match writer.finish().await {
                Ok(b) => b,
                Err(e) => {
                    if let Some(ref jid) = options.job_id {
                        remove_cancellation_token(jid);
                    }
                    return Err(e);
                }
            };
            let elapsed_ms = start_time.elapsed().as_millis() as u64;
            if let Some(ref cb) = on_progress {
                cb(TransferProgress {
                    current_row: total_rows,
                    total_rows: Some(total_rows),
                    status: "done".to_string(),
                    job_id: options.job_id.clone(),
                    rows_processed: Some(total_rows),
                    bytes_written: Some(file_size_bytes),
                    elapsed_ms: Some(elapsed_ms),
                    percent: Some(100.0),
                    ..Default::default()
                });
            }
            if let Some(ref jid) = options.job_id {
                remove_cancellation_token(jid);
            }
            Ok(ExportResult {
                total_rows,
                file_size_bytes,
                elapsed_ms,
            })
        }
        Err(e) => {
            writer.abort().await;
            if let Some(ref jid) = options.job_id {
                remove_cancellation_token(jid);
            }
            Err(e)
        }
    }
}

async fn export_data_inner<F, C>(
    conn: &dyn DatabaseConnection,
    sql: &str,
    options: &ExportOptions,
    writer: &mut AsyncCompressedFileWriter,
    start_time: &Instant,
    on_progress: &Option<F>,
    check_cancel: &C,
) -> Result<usize, AppError>
where
    F: Fn(TransferProgress) + Send + Sync,
    C: Fn() -> Result<(), AppError>,
{
    let clean_sql = sql.trim().trim_end_matches(';').trim();
    let query_sql = format!("{};", clean_sql);
    let delim = options.delimiter.unwrap_or(',');

    // P-03: Avoid redundant full-table `SELECT COUNT(*)` when caller did not provide `total_rows`.
    let known_total_rows: Option<usize> = options.total_rows.filter(|&n| n > 0);
    let mut throttler = ProgressThrottler::default_interval();

    // Fast path: PostgreSQL native COPY TO STDOUT when requested and format is CSV (skipped when PII masking is enabled).
    if options.use_native_copy == Some(true)
        && options.format == TransferFormat::Csv
        && options.mask_pii != Some(true)
    {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
        let copy_fut = conn.copy_out_csv(clean_sql, options.include_headers, delim, tx);
        let write_fut = async {
            let mut total_records: usize = 0;
            let mut carry: Vec<u8> = Vec::new();
            let delim_byte = delim as u8;

            while let Some(chunk) = rx.recv().await {
                check_cancel()?;
                carry.extend_from_slice(&chunk);
                let split_at = find_last_complete_csv_record_end(&carry, delim_byte);
                if split_at == 0 {
                    continue;
                }
                let (safe_chunk, records) = neutralize_csv_copy_chunk(&carry[..split_at], delim)?;
                carry.drain(..split_at);
                total_records += records;
                writer.write_all(&safe_chunk).await?;
                let rows_so_far = if options.include_headers {
                    total_records.saturating_sub(1)
                } else {
                    total_records
                };
                if let Some(ref cb) = on_progress {
                    if throttler.should_emit() {
                        let pct = known_total_rows
                            .filter(|&t| t > 0)
                            .map(|t| ((rows_so_far as f64 / t as f64) * 100.0).clamp(0.0, 99.0));
                        cb(TransferProgress {
                            current_row: rows_so_far,
                            total_rows: known_total_rows.map(|t| t.max(rows_so_far)),
                            status: "exporting".to_string(),
                            job_id: options.job_id.clone(),
                            rows_processed: Some(rows_so_far),
                            bytes_written: Some(writer.bytes_written_so_far()),
                            elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                            percent: pct,
                            ..Default::default()
                        });
                    }
                }
            }

            if !carry.is_empty() {
                check_cancel()?;
                let (safe_chunk, records) = neutralize_csv_copy_chunk(&carry, delim)?;
                carry.clear();
                total_records += records;
                writer.write_all(&safe_chunk).await?;
            }

            Ok::<usize, AppError>(if options.include_headers {
                total_records.saturating_sub(1)
            } else {
                total_records
            })
        };

        let (copy_res, write_res) = tokio::join!(copy_fut, write_fut);
        match copy_res {
            Ok(()) => return write_res,
            Err(AppError::NotSupported(_)) => {
                // Fall back to standard query export below
            }
            Err(e) => return Err(e),
        }
    }

    let chunk_size: usize = 1000;
    let mut total_rows: usize = 0;

    match options.format {
        TransferFormat::Csv => {
            let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(4);
            let stream_fut = conn.stream_query(&query_sql, chunk_size, tx);
            let consume_fut = async {
                let mut headers_written = false;

                while let Some(chunk) = rx.recv().await {
                    if let Err(e) = check_cancel() {
                        drop(rx);
                        return Err(e);
                    }

                    let mut buf = Vec::with_capacity(64 * 1024);
                    {
                        let mut csv_writer = csv::WriterBuilder::new()
                            .delimiter(delim as u8)
                            .from_writer(&mut buf);

                        if !headers_written && options.include_headers && !chunk.columns.is_empty()
                        {
                            let headers: Vec<String> = chunk
                                .columns
                                .iter()
                                .map(|c| neutralize_csv_formula(&c.name))
                                .collect();
                            if let Err(e) = csv_writer.write_record(&headers) {
                                drop(rx);
                                return Err(AppError::Other(format!(
                                    "CSV write header error: {}",
                                    e
                                )));
                            }
                            headers_written = true;
                        }

                        let masked_rows = if options.mask_pii == Some(true) {
                            mask_pii_chunk_rows(
                                &chunk.columns,
                                &chunk.rows,
                                options.mask_rules.as_ref(),
                            )
                        } else {
                            None
                        };
                        let rows_ref = masked_rows.as_deref().unwrap_or(&chunk.rows);
                        for (idx, row) in rows_ref.iter().enumerate() {
                            if idx % 100 == 0 {
                                if let Err(e) = check_cancel() {
                                    drop(rx);
                                    return Err(e);
                                }
                            }
                            let record: Vec<String> = row.iter().map(cell_to_csv_field).collect();
                            if let Err(e) = csv_writer.write_record(&record) {
                                drop(rx);
                                return Err(AppError::Other(format!("CSV write row error: {}", e)));
                            }
                        }

                        csv_writer
                            .flush()
                            .map_err(|e| AppError::Other(format!("CSV flush error: {}", e)))?;
                    }
                    if let Err(e) = writer.write_all(&buf).await {
                        drop(rx);
                        return Err(e);
                    }

                    total_rows += chunk.rows.len();
                    if let Some(ref cb) = on_progress {
                        if throttler.should_emit() {
                            let pct = known_total_rows
                                .filter(|&t| t > 0)
                                .map(|t| ((total_rows as f64 / t as f64) * 100.0).clamp(0.0, 99.0));
                            cb(TransferProgress {
                                current_row: total_rows,
                                total_rows: known_total_rows.map(|t| t.max(total_rows)),
                                status: "exporting".to_string(),
                                job_id: options.job_id.clone(),
                                rows_processed: Some(total_rows),
                                bytes_written: Some(writer.bytes_written_so_far()),
                                elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                                percent: pct,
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
        TransferFormat::Json => {
            let is_ndjson = matches!(options.json_structure, Some(JsonStructure::Ndjson));
            if !is_ndjson {
                writer.write_all(b"[\n").await?;
            }

            let mut first_item = true;
            let mut cached_col_names: Vec<String> = Vec::new();

            let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(4);
            let stream_fut = conn.stream_query(&query_sql, chunk_size, tx);
            let consume_fut = async {
                while let Some(chunk) = rx.recv().await {
                    if let Err(e) = check_cancel() {
                        drop(rx);
                        return Err(e);
                    }

                    if cached_col_names.is_empty() && !chunk.columns.is_empty() {
                        cached_col_names = chunk.columns.iter().map(|c| c.name.clone()).collect();
                    }
                    let col_refs: Vec<&str> = cached_col_names.iter().map(|s| s.as_str()).collect();

                    let masked_rows = if options.mask_pii == Some(true) {
                        mask_pii_chunk_rows(
                            &chunk.columns,
                            &chunk.rows,
                            options.mask_rules.as_ref(),
                        )
                    } else {
                        None
                    };
                    let rows_ref = masked_rows.as_deref().unwrap_or(&chunk.rows);
                    let mut buf = Vec::with_capacity(64 * 1024);
                    for (idx, row) in rows_ref.iter().enumerate() {
                        if idx % 100 == 0 {
                            if let Err(e) = check_cancel() {
                                drop(rx);
                                return Err(e);
                            }
                        }
                        if is_ndjson {
                            if let Err(e) = serde_json::to_writer(
                                &mut buf,
                                &JsonRow {
                                    col_names: &col_refs,
                                    row,
                                },
                            ) {
                                drop(rx);
                                return Err(AppError::Other(format!(
                                    "JSON serialization error: {}",
                                    e
                                )));
                            }
                            buf.push(b'\n');
                        } else {
                            if !first_item {
                                buf.extend_from_slice(b",\n");
                            }
                            first_item = false;
                            if let Err(e) = write_pretty_indented_json_row(&mut buf, &col_refs, row)
                            {
                                drop(rx);
                                return Err(e);
                            }
                        }
                    }

                    if let Err(e) = writer.write_all(&buf).await {
                        drop(rx);
                        return Err(e);
                    }

                    total_rows += chunk.rows.len();
                    if let Some(ref cb) = on_progress {
                        if throttler.should_emit() {
                            let pct = known_total_rows
                                .filter(|&t| t > 0)
                                .map(|t| ((total_rows as f64 / t as f64) * 100.0).clamp(0.0, 99.0));
                            cb(TransferProgress {
                                current_row: total_rows,
                                total_rows: known_total_rows.map(|t| t.max(total_rows)),
                                status: "exporting".to_string(),
                                job_id: options.job_id.clone(),
                                rows_processed: Some(total_rows),
                                bytes_written: Some(writer.bytes_written_so_far()),
                                elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                                percent: pct,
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

            if !is_ndjson {
                if !first_item {
                    writer.write_all(b"\n").await?;
                }
                writer.write_all(b"]\n").await?;
            }
        }
        TransferFormat::Sql => {
            let dialect = match conn.driver_type() {
                Some(crate::models::DatabaseDriver::Postgres) => "postgres",
                Some(crate::models::DatabaseDriver::Mysql) => "mysql",
                Some(crate::models::DatabaseDriver::Mariadb) => "mariadb",
                Some(crate::models::DatabaseDriver::Duckdb) => "duckdb",
                Some(crate::models::DatabaseDriver::Mssql) => "mssql",
                Some(crate::models::DatabaseDriver::Sqlite) | None => "sqlite",
            };
            let sql_dialect = SqlLiteralDialect::from_dialect(dialect);
            let target_table = options
                .table_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("exported_table");
            let target_schema = options
                .schema_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let quoted_table = quote_qualified_table(target_schema, target_table, dialect);

            let mut cached_insert_prefix: Option<String> = None;

            let (tx, mut rx) = tokio::sync::mpsc::channel::<Chunk>(4);
            let stream_fut = conn.stream_query(&query_sql, chunk_size, tx);
            let consume_fut = async {
                while let Some(chunk) = rx.recv().await {
                    if let Err(e) = check_cancel() {
                        drop(rx);
                        return Err(e);
                    }

                    if cached_insert_prefix.is_none() && !chunk.columns.is_empty() {
                        let quoted_cols: Vec<String> = chunk
                            .columns
                            .iter()
                            .map(|c| quote_identifier(&c.name, dialect))
                            .collect();
                        cached_insert_prefix = Some(format!(
                            "INSERT INTO {} ({}) VALUES\n",
                            quoted_table,
                            quoted_cols.join(", ")
                        ));
                    }

                    if !chunk.rows.is_empty() {
                        if let Some(ref insert_prefix) = cached_insert_prefix {
                            let masked_rows = if options.mask_pii == Some(true) {
                                mask_pii_chunk_rows(
                                    &chunk.columns,
                                    &chunk.rows,
                                    options.mask_rules.as_ref(),
                                )
                            } else {
                                None
                            };
                            let rows_ref = masked_rows.as_deref().unwrap_or(&chunk.rows);
                            let stmts = match generate_batch_insert_cells_sql_batches(
                                insert_prefix,
                                rows_ref,
                                sql_dialect,
                                500,
                                1024 * 1024,
                            ) {
                                Ok(s) => s,
                                Err(e) => {
                                    drop(rx);
                                    return Err(e);
                                }
                            };

                            let mut buf = String::new();
                            for stmt in stmts {
                                buf.push_str(&stmt);
                                buf.push_str("\n\n");
                            }
                            if let Err(e) = writer.write_all(buf.as_bytes()).await {
                                drop(rx);
                                return Err(e);
                            }
                        }
                    }

                    total_rows += chunk.rows.len();
                    if let Some(ref cb) = on_progress {
                        if throttler.should_emit() {
                            let pct = known_total_rows
                                .filter(|&t| t > 0)
                                .map(|t| ((total_rows as f64 / t as f64) * 100.0).clamp(0.0, 99.0));
                            cb(TransferProgress {
                                current_row: total_rows,
                                total_rows: known_total_rows.map(|t| t.max(total_rows)),
                                status: "exporting".to_string(),
                                job_id: options.job_id.clone(),
                                rows_processed: Some(total_rows),
                                bytes_written: Some(writer.bytes_written_so_far()),
                                elapsed_ms: Some(start_time.elapsed().as_millis() as u64),
                                percent: pct,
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

    Ok(total_rows)
}
