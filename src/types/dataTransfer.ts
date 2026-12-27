export type TransferFormat = 'csv' | 'json' | 'sql';

export type JsonStructure = 'array' | 'ndjson';

export type ImportErrorPolicy = 'abort' | 'skip';

export type ImportMode = 'atomic' | 'chunked' | 'staging';

export interface ImportPreview {
  detected_delimiter: string;
  headers: string[];
  preview_rows: string[][];
  total_preview_rows: number;
}

export interface ExportOptions {
  format: TransferFormat;
  delimiter?: string;
  include_headers: boolean;
  json_structure?: JsonStructure;
  job_id?: string;
  jobId?: string;
  use_native_copy?: boolean;
  total_rows?: number;
  table_name?: string;
  schema_name?: string;
}

export interface ExportResult {
  total_rows: number;
  file_size_bytes: number;
  elapsed_ms: number;
}

export interface ColumnMapping {
  source_column: string;
  target_column: string;
  target_type?: string;
}

export interface ImportOptions {
  file_path: string;
  format: TransferFormat;
  delimiter?: string;
  has_headers: boolean;
  column_mappings: ColumnMapping[];
  error_policy: ImportErrorPolicy;
  batch_size?: number;
  treat_empty_as_null?: boolean;
  job_id?: string;
  jobId?: string;
  import_mode?: ImportMode;
  chunk_commit_rows?: number;
  resume_from_checkpoint?: boolean;
  use_native_copy?: boolean;
}

export interface ImportResult {
  total_rows: number;
  imported_rows: number;
  skipped_rows: number;
  elapsed_ms: number;
  rejects_file_path?: string;
}

export interface TransferProgress {
  job_id?: string;
  current_row: number;
  rows_processed?: number;
  rows_imported?: number;
  total_rows?: number;
  bytes_written?: number;
  total_bytes?: number;
  elapsed_ms?: number;
  percent?: number;
  current_file?: string;
  current_file_index?: number;
  total_files?: number;
  status: string;
}

export interface TableMetadata {
  name: string;
  approxRowCount: number;
  dataSizeBytes: number;
  indexSizeBytes: number;
  totalSizeBytes: number;
  engine?: string;
  collation?: string;
  comment?: string;
  createdAt?: string;
  deadRows?: number;
  freeSizeBytes?: number;
}

export interface SqlExportOptions {
  connectionId: string;
  database?: string;
  schema?: string;
  tables: string[];
  filePath: string;
  includeDropTable: boolean;
  includeStructure: boolean;
  includeData: boolean;
  batchSize?: number;
  job_id?: string;
  jobId?: string;
}

export interface SqlImportOptions {
  connectionId: string;
  database?: string;
  schema?: string;
  filePath: string;
  errorPolicy: 'abort' | 'continue';
  job_id?: string;
  jobId?: string;
}

export interface SqlExportResult {
  totalTables: number;
  totalRows: number;
  fileSizeBytes: number;
}

export interface SqlImportResult {
  totalStatements: number;
  successfulStatements: number;
  failedStatements: number;
  totalRowsAffected?: number;
}

export type TransferWarningCategory = 'foreign_key' | 'index' | 'other';

export interface TransferWarning {
  category: TransferWarningCategory | string;
  code: string;
  tableName: string;
  objectName?: string;
  referencedTable?: string;
  rawError: string;
}

export type SecurityFindingSeverity = 'blocked' | 'warning';

export interface SecurityFinding {
  severity: SecurityFindingSeverity;
  category: string;
  lineNumber: number;
  fileName?: string;
  snippet: string;
  message: string;
}

export interface SqlSecurityScanReport {
  filesScanned: number;
  totalFindings: number;
  hasBlockedStatements: boolean;
  findings: SecurityFinding[];
  truncatedFindingsCount: number;
}
