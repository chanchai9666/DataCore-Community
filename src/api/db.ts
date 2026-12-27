import { invoke } from '@tauri-apps/api/core';
import type {
  CellValue,
  ConnectionConfig,
  DatabaseDriver,
  QueryResult,
  RoutineParameter,
  SchemaNode,
  ServerProfile,
} from '../types/db';
import type {
  TableMetadata,
  SqlExportOptions,
  SqlExportResult,
  SqlImportOptions,
  SqlImportResult,
} from '../types/dataTransfer';
import { hasClientSqlDirective, splitSqlStatements } from './sqlSplitter';

export const testConnection = async (
  config: ConnectionConfig,
  password?: string
): Promise<number> => {
  return invoke<number>('test_connection', {
    config,
    password: password ?? null,
  });
};

const connectionDrivers = new Map<string, DatabaseDriver>();

export const getConnections = async (): Promise<ConnectionConfig[]> => {
  const connections = await invoke<ConnectionConfig[]>('get_connections');
  connectionDrivers.clear();
  for (const conn of connections) {
    connectionDrivers.set(conn.id, conn.driver);
  }
  return connections;
};

export const saveConnection = async (
  config: ConnectionConfig,
  password?: string
): Promise<void> => {
  await invoke<void>('save_connection', {
    config,
    password: password ?? null,
  });
  connectionDrivers.set(config.id, config.driver);
};

export const deleteConnection = async (connectionId: string): Promise<void> => {
  await invoke<void>('delete_connection', {
    connectionId,
  });
  connectionDrivers.delete(connectionId);
};

export const duplicateConnection = async (
  sourceConnectionId: string,
  newName?: string
): Promise<ConnectionConfig> => {
  const duplicated = await invoke<ConnectionConfig>('duplicate_connection', {
    sourceConnectionId,
    newName: newName ?? null,
  });
  connectionDrivers.set(duplicated.id, duplicated.driver);
  return duplicated;
};

const inFlightSessions = new Map<string, Promise<void>>();
const establishedSessions = new Map<string, string>();
let globalSessionEpoch = 0;
const tabSessionEpochs = new Map<string, number>();
const connSessionEpochs = new Map<string, number>();

const snapshotSessionEpochs = (connectionId: string, tabId: string) => ({
  global: globalSessionEpoch,
  tab: tabSessionEpochs.get(tabId) ?? 0,
  conn: connSessionEpochs.get(connectionId) ?? 0,
});

const isSessionEpochStale = (
  connectionId: string,
  tabId: string,
  snap: { global: number; tab: number; conn: number }
): boolean =>
  globalSessionEpoch !== snap.global ||
  (tabSessionEpochs.get(tabId) ?? 0) !== snap.tab ||
  (connSessionEpochs.get(connectionId) ?? 0) !== snap.conn;

export const clearSessionCache = (tabId?: string, connectionId?: string): void => {
  if (tabId) {
    tabSessionEpochs.set(tabId, (tabSessionEpochs.get(tabId) ?? 0) + 1);
    establishedSessions.delete(tabId);
    for (const key of Array.from(inFlightSessions.keys())) {
      if (key.endsWith(`:${tabId}`) || key.includes(`:${tabId}:`)) inFlightSessions.delete(key);
    }
    return;
  }
  if (connectionId) {
    connSessionEpochs.set(connectionId, (connSessionEpochs.get(connectionId) ?? 0) + 1);
    for (const [tabKey, target] of Array.from(establishedSessions.entries())) {
      if (target.startsWith(`${connectionId}:`)) establishedSessions.delete(tabKey);
    }
    for (const key of Array.from(inFlightSessions.keys())) {
      if (key.startsWith(`${connectionId}:`)) inFlightSessions.delete(key);
    }
    return;
  }
  globalSessionEpoch += 1;
  inFlightSessions.clear();
  establishedSessions.clear();
  connectionDrivers.clear();
};

export const openSession = async (
  connectionId: string,
  tabId: string,
  database?: string
): Promise<void> => {
  const sessionTarget = `${connectionId}:${database ?? ''}`;
  if (establishedSessions.get(tabId) === sessionTarget) {
    return;
  }
  const key = database ? `${connectionId}:${tabId}:${database}` : `${connectionId}:${tabId}`;
  const existing = inFlightSessions.get(key);
  if (existing) {
    return existing;
  }

  const epochSnap = snapshotSessionEpochs(connectionId, tabId);
  let promise!: Promise<void>;
  promise = (async () => {
    try {
      await invoke<void>('open_session', {
        connectionId,
        tabId,
        ...(database ? { database } : {}),
      });
      // Guard against closeSession/disconnectConnection/clearSessionCache racing while open_session was in flight
      if (isSessionEpochStale(connectionId, tabId, epochSnap)) {
        const hasActiveSessionForTab =
          Array.from(inFlightSessions.entries()).some(
            ([k, p]) => (k.endsWith(`:${tabId}`) || k.includes(`:${tabId}:`)) && p !== promise
          ) || establishedSessions.has(tabId);
        if (!hasActiveSessionForTab) {
          void invoke<void>('close_session', { tabId }).catch(() => {});
        }
        return;
      }
      establishedSessions.set(tabId, sessionTarget);
    } finally {
      if (inFlightSessions.get(key) === promise) {
        inFlightSessions.delete(key);
      }
    }
  })();

  inFlightSessions.set(key, promise);
  return promise;
};

export const closeSession = async (tabId: string): Promise<void> => {
  clearSessionCache(tabId);
  return invoke<void>('close_session', {
    tabId,
  });
};

export const disconnectConnection = async (connectionId: string): Promise<number> => {
  clearSessionCache(undefined, connectionId);
  return invoke<number>('disconnect_connection', {
    connectionId,
  });
};

export const getServerProfile = async (connectionId: string): Promise<ServerProfile | null> => {
  try {
    return await invoke<ServerProfile | null>('get_server_profile', {
      connectionId,
    });
  } catch (err) {
    console.warn('[db] getServerProfile failed:', err);
    return null;
  }
};

export const getIdleDisconnectMinutes = async (): Promise<number> => {
  return invoke<number>('get_idle_disconnect_minutes');
};

export const setIdleDisconnectMinutes = async (minutes: number): Promise<number> => {
  return invoke<number>('set_idle_disconnect_minutes', { minutes });
};

export const touchSessionActivity = async (): Promise<void> => {
  return invoke<void>('touch_session_activity');
};

export const executeQuery = async (
  tabId: string,
  sql: string,
  maxRows?: number,
  confirmProduction?: string
): Promise<QueryResult> => {
  return invoke<QueryResult>('execute_query', {
    tabId,
    sql,
    ...(maxRows !== undefined ? { maxRows } : {}),
    ...(confirmProduction !== undefined ? { confirmProduction } : {}),
  });
};

export const executeDirectQuery = async (
  connectionId: string,
  sql: string,
  database?: string,
  driver?: DatabaseDriver,
  confirmProduction?: string
): Promise<QueryResult> => {
  const tempTabId = `temp-ddl-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  await (database ? openSession(connectionId, tempTabId, database) : openSession(connectionId, tempTabId));
  try {
    const effectiveDriver = driver ?? connectionDrivers.get(connectionId);
    const statements = splitSqlStatements(sql, effectiveDriver);

    if (statements.length <= 1) {
      const singleSql =
        statements.length === 1 && hasClientSqlDirective(sql, effectiveDriver)
          ? statements[0]
          : sql;
      return await executeQuery(tempTabId, singleSql, undefined, confirmProduction);
    }

    let lastResult: QueryResult = { columns: [], rows: [], execution_time_ms: 0 };
    for (const stmt of statements) {
      lastResult = await executeQuery(tempTabId, `${stmt};`, undefined, confirmProduction);
    }
    return lastResult;
  } finally {
    await closeSession(tempTabId).catch(() => {});
  }
};

export const executeMetadataQuery = async (
  connectionId: string,
  sql: string,
  database?: string
): Promise<QueryResult> => {
  return invoke<QueryResult>('execute_metadata_query', {
    connectionId,
    sql,
    ...(database ? { database } : {}),
  });
};

export const fetchTableData = async (
  tabId: string,
  table: string,
  schema?: string,
  limit: number = 100,
  offset: number = 0,
  filter?: string,
  sortCol?: string,
  sortDir?: 'ASC' | 'DESC',
  sortRules?: Array<{ column: string; direction: 'ASC' | 'DESC' }>
): Promise<QueryResult> => {
  return invoke<QueryResult>('fetch_table_data', {
    tabId,
    schema: schema ?? null,
    table,
    limit,
    offset,
    filter: filter ?? null,
    sortCol: sortCol ?? null,
    sortDir: sortDir ?? null,
    sortRules: sortRules && sortRules.length > 0 ? sortRules : null,
  });
};

export const countTableRows = async (
  tabId: string,
  table: string,
  schema?: string,
  filter?: string,
  driver?: DatabaseDriver
): Promise<number> => {
  return invoke<number>('count_table_rows', {
    tabId,
    schema: schema ?? null,
    table,
    filter: filter ?? null,
    driver: driver ?? null,
  });
};

export const fetchTableDataKeyset = async (
  tabId: string,
  table: string,
  schema?: string,
  limit: number = 100,
  filter?: string,
  keyColumns: string[] = [],
  cursorValues?: CellValue[] | null,
  direction: 'next' | 'prev' = 'next',
  sortDir: 'ASC' | 'DESC' = 'ASC',
  driver?: DatabaseDriver
): Promise<QueryResult> => {
  return invoke<QueryResult>('fetch_table_data_keyset', {
    tabId,
    schema: schema ?? null,
    table,
    limit,
    filter: filter ?? null,
    keyColumns,
    cursorValues: cursorValues ?? null,
    direction,
    sortDir,
    driver: driver ?? null,
  });
};

export const cancelQuery = async (tabId: string): Promise<void> => {
  return invoke<void>('cancel_query', {
    tabId,
  });
};

export const setAutocommit = async (
  tabId: string,
  enabled: boolean
): Promise<void> => {
  return invoke<void>('set_autocommit', {
    tabId,
    enabled,
  });
};

export const commitTransaction = async (tabId: string): Promise<void> => {
  return invoke<void>('commit_transaction', {
    tabId,
  });
};

export const rollbackTransaction = async (tabId: string): Promise<void> => {
  return invoke<void>('rollback_transaction', {
    tabId,
  });
};

export const getSchemaTree = async (
  connectionId: string
): Promise<SchemaNode[]> => {
  return invoke<SchemaNode[]>('get_schema_tree', {
    connectionId,
  });
};

export const fetchDatabaseSchemaTree = async (
  connectionId: string,
  database: string
): Promise<SchemaNode[]> => {
  return invoke<SchemaNode[]>('fetch_database_schema_tree', {
    connectionId,
    database,
  });
};

export const getObjectDdl = async (
  connectionId: string,
  schema: string | null | undefined,
  objectName: string,
  objectType: string,
  database?: string,
  identityArgs?: string
): Promise<string> => {
  return invoke<string>('get_object_ddl', {
    connectionId,
    schema: schema ?? null,
    objectName,
    objectType,
    ...(database ? { database } : {}),
    ...(identityArgs ? { identityArgs } : {}),
  });
};

export const getRoutineParameters = async (
  connectionId: string,
  schema: string | null | undefined,
  name: string,
  routineType: string = 'procedure',
  identityArgs?: string,
  database?: string
): Promise<RoutineParameter[]> => {
  return invoke<RoutineParameter[]>('get_routine_parameters', {
    connectionId,
    schema: schema ?? null,
    name,
    routineType,
    ...(identityArgs ? { identityArgs } : {}),
    ...(database ? { database } : {}),
  });
};

export const hasStoredPassword = async (
  connectionId: string
): Promise<boolean> => {
  return invoke<boolean>('has_stored_password', {
    connectionId,
  });
};

export const deleteStoredPassword = async (
  connectionId: string
): Promise<void> => {
  return invoke<void>('delete_stored_password', {
    connectionId,
  });
};

export const setSessionPassword = async (
  connectionId: string,
  password: string
): Promise<void> => {
  return invoke<void>('set_session_password', {
    connectionId,
    password,
  });
};

export const clearSessionPassword = async (
  connectionId: string
): Promise<void> => {
  return invoke<void>('clear_session_password', {
    connectionId,
  });
};

export const getTableListMetadata = async (
  connectionId: string,
  schema?: string,
  database?: string
): Promise<TableMetadata[]> => {
  return invoke<TableMetadata[]>('get_table_list_metadata', {
    connectionId,
    schema: schema ?? null,
    ...(database ? { database } : {}),
  });
};

export const exportSql = async (
  options: SqlExportOptions
): Promise<SqlExportResult> => {
  return invoke<SqlExportResult>('export_sql', {
    options,
  });
};

export const importSql = async (
  options: SqlImportOptions
): Promise<SqlImportResult> => {
  return invoke<SqlImportResult>('import_sql', {
    options,
  });
};

export const dbApi = {
  testConnection,
  getConnections,
  saveConnection,
  deleteConnection,
  duplicateConnection,
  hasStoredPassword,
  deleteStoredPassword,
  setSessionPassword,
  clearSessionPassword,
  clearSessionCache,
  openSession,
  closeSession,
  disconnectConnection,
  getIdleDisconnectMinutes,
  setIdleDisconnectMinutes,
  touchSessionActivity,
  executeQuery,
  executeDirectQuery,
  executeMetadataQuery,
  fetchTableData,
  countTableRows,
  fetchTableDataKeyset,
  cancelQuery,
  setAutocommit,
  commitTransaction,
  rollbackTransaction,
  getSchemaTree,
  fetchDatabaseSchemaTree,
  getObjectDdl,
  getRoutineParameters,
  getTableListMetadata,
  exportSql,
  importSql,
  getServerProfile,
};
