export type DatabaseDriver = 'sqlite' | 'postgres' | 'mysql' | 'mariadb' | 'duckdb' | 'mssql';

export interface ConnectionConfig {
  id: string;
  name: string;
  driver: DatabaseDriver;
  host?: string;
  port?: number;
  database: string;
  user?: string;
  folder?: string;
  ssl_mode?: string;
  sslMode?: string;
  timeout_seconds?: number;
  timeoutSeconds?: number;
  query_timeout_seconds?: number | null;
  queryTimeoutSeconds?: number | null;
  auto_reconnect?: boolean;
  autoReconnect?: boolean;
  read_only?: boolean;
  readOnly?: boolean;
  compatibility_preset?: string;
  compatibilityPreset?: string;
  charset?: string;
}

export type ServerDialect =
  | 'mysql'
  | 'mariadb'
  | 'tidb'
  | 'postgres'
  | 'mssql'
  | 'sqlite'
  | 'duckdb'
  | 'unknown';

export interface ServerVersionInfo {
  dialect: ServerDialect;
  major: number;
  minor: number;
  patch: number;
  rawVersion: string;
  isLegacy: boolean;
  probeFailed: boolean;
}

export interface ServerCapabilities {
  hasInformationSchema: boolean;
  hasRoutinesAndTriggers: boolean;
  hasViews: boolean;
  hasPgProkind: boolean;
  hasPgPartitionedTables: boolean;
  hasMssqlSequences: boolean;
  hasOffsetFetch: boolean;
  hasExplainJson: boolean;
  supportsUtf8mb4: boolean;
}

export interface ServerProfile {
  version: ServerVersionInfo;
  capabilities: ServerCapabilities;
  presetApplied?: string | null;
  effectiveCharset?: string | null;
}

export type SchemaNodeType =
  | 'database'
  | 'schema'
  | 'table'
  | 'view'
  | 'materialized_view'
  | 'column'
  | 'index'
  | 'foreign_key'
  | 'foreignkey'
  | 'trigger'
  | 'function'
  | 'procedure'
  | 'sequence'
  | 'custom_type';

export interface RoutineParameter {
  name: string;
  dataType: string;
  mode: 'IN' | 'OUT' | 'INOUT' | string;
  defaultValue?: string | null;
  ordinalPosition: number;
}

export interface SchemaNode {
  id?: string;
  name: string;
  node_type: SchemaNodeType;
  schema?: string;
  schema_name?: string;
  children?: SchemaNode[];
  metadata?: Record<string, string>;
}

export type CellValueRust =
  | 'Null'
  | { Text: string }
  | { Integer: number | string }
  | { Float: number | null }
  | { Boolean: boolean }
  | { Json: unknown }
  | { Bytes: string };

export type CellValue =
  | null
  | string
  | number
  | boolean
  | Record<string, unknown>
  | unknown[]
  | CellValueRust;

export interface ColumnMeta {
  name: string;
  data_type: string;
  nullable: boolean;
  is_primary_key?: boolean;
  is_auto_increment?: boolean;
}

export type TruncationReason = 'RowCapReached' | 'ByteCapReached';

export interface QueryResult {
  columns: ColumnMeta[];
  rows: CellValue[][];
  execution_time_ms: number;
  rows_affected?: number | null;
  truncated?: boolean | null;
  truncation_reason?: TruncationReason | null;
  truncated_bytes?: number | null;
  is_approximate_count?: boolean | null;
  next_cursor?: CellValue[] | null;
  has_more?: boolean | null;
  extra_results?: QueryResult[] | null;
}

export interface SortRule {
  column: string;
  direction: 'ASC' | 'DESC';
}

export type TableSortState = SortRule | SortRule[];

/** Normalizes legacy single-column `SortRule` or `SortRule[]` into a `SortRule[]` list. */
export function normalizeSortState(sortState?: TableSortState | null): SortRule[] {
  if (!sortState) return [];
  return Array.isArray(sortState) ? sortState : [sortState];
}

export interface Tab {
  id: string;
  connectionId: string;
  type: 'query' | 'table' | 'table-list' | 'saved-queries';
  title: string;
  autoCommit: boolean;
  queryContent: string;
  schemaName?: string;
  databaseName?: string;
  tableName?: string;
  viewMode?: 'data' | 'structure';
  savedQueryId?: string;
  autoRun?: boolean;
  filterState?: TableFilterState;
  sortState?: TableSortState;
  columnWidths?: Record<string, number>;
  isLoaded?: boolean;
  pinned?: boolean;
}

export type FilterOperator =
  | '='
  | '!='
  | '>'
  | '<'
  | '>='
  | '<='
  | 'IN'
  | 'NOT IN'
  | 'LIKE'
  | 'LIKE %%'
  | 'NOT LIKE'
  | 'BETWEEN'
  | 'IS NULL'
  | 'IS NOT NULL';

export interface FilterCondition {
  id: string;
  column: string;
  operator: FilterOperator;
  value: string;
  valueTo?: string;
  enabled?: boolean;
  conjunction?: 'AND' | 'OR';
}

export interface TableFilterState {
  enabled: boolean;
  conjunction: 'AND' | 'OR';
  conditions: FilterCondition[];
}
