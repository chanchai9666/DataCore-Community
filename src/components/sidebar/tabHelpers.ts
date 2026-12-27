import { useTabStore } from '../../stores/tabStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { dbApi } from '../../api/db';

import type { TableFilterState } from '../../types/db';

export interface OpenTableTabParams {
  connectionId: string;
  tableName: string;
  schemaName?: string;
  databaseName?: string;
  viewMode?: 'data' | 'structure';
  filterState?: TableFilterState;
}

export interface OpenTableListTabParams {
  connectionId: string;
  schemaName?: string;
  databaseName?: string;
}

export function openTableListTab({
  connectionId,
  schemaName,
  databaseName,
}: OpenTableListTabParams): void {
  const dbPart = databaseName ? `${databaseName}:` : '';
  const fullId = `tables:${connectionId}:${dbPart}${schemaName || 'default'}`;
  const existingTab = useTabStore.getState().tabs.find((t) => t.id === fullId);

  if (existingTab) {
    useTabStore.getState().setActiveTab(fullId);
    return;
  }

  const titleLabel = schemaName || databaseName;
  const title = titleLabel ? `Tables (${titleLabel})` : 'Tables';

  useTabStore.getState().openTab({
    id: fullId,
    connectionId,
    type: 'table-list',
    title,
    schemaName,
    ...(databaseName ? { databaseName } : {}),
    autoCommit: true,
    queryContent: '',
  });
}

export interface OpenQueryTabParams {
  connectionId: string;
  connectionName?: string;
  schemaName?: string;
  databaseName?: string;
  tableName?: string;
  driver?: string;
  initialQuery?: string;
  savedQueryId?: string;
  tabTitle?: string;
  autoRun?: boolean;
}

export interface OpenSavedQueriesTabParams {
  connectionId?: string;
  schemaName?: string;
}

export function openSavedQueriesTab({
  connectionId = '',
  schemaName,
}: OpenSavedQueriesTabParams = {}): void {
  const fullId = 'saved-queries-hub';
  const existingTab = useTabStore.getState().tabs.find((t) => t.id === fullId);

  if (existingTab) {
    useTabStore.getState().updateTab(fullId, {
      ...(connectionId ? { connectionId } : {}),
      ...(schemaName ? { schemaName } : {}),
    });
    useTabStore.getState().setActiveTab(fullId);
    return;
  }

  useTabStore.getState().openTab({
    id: fullId,
    connectionId,
    type: 'saved-queries',
    title: 'Saved Queries',
    schemaName,
    autoCommit: true,
    queryContent: '',
  });
}

export function openTableTab({
  connectionId,
  tableName,
  schemaName,
  databaseName,
  viewMode,
  filterState,
}: OpenTableTabParams): string {
  const dbPrefix = databaseName ? `${databaseName}-` : '';
  const tableId = `${connectionId}-${dbPrefix}${tableName}`;
  const fullId = 'table-' + tableId;
  const existingTab = useTabStore.getState().tabs.find((t) => t.id === fullId);

  if (existingTab) {
    const updates: Partial<typeof existingTab> = {};
    if (viewMode) updates.viewMode = viewMode;
    if (filterState) updates.filterState = filterState;
    if (Object.keys(updates).length > 0) {
      useTabStore.getState().updateTab(fullId, updates);
    }
    useTabStore.getState().setActiveTab(fullId);
    return fullId;
  }

  useTabStore.getState().openTab({
    id: fullId,
    connectionId,
    type: 'table',
    title: tableName,
    schemaName,
    ...(databaseName ? { databaseName } : {}),
    tableName,
    autoCommit: true,
    queryContent: '',
    viewMode: viewMode || 'data',
    ...(filterState ? { filterState } : {}),
  });
  return fullId;
}

export function openQueryTab({
  connectionId,
  connectionName,
  schemaName,
  databaseName,
  tableName,
  driver,
  initialQuery: customQuery,
  savedQueryId,
  tabTitle,
  autoRun,
}: OpenQueryTabParams): void {
  const isTableOrView = Boolean(tableName);
  const title = connectionName || tableName || 'Query';
  const queryTabId = savedQueryId ? `query-saved-${savedQueryId}` : `query-${Date.now()}`;

  const conn = useConnectionStore
    .getState()
    .connections.find((c) => c.id === connectionId);
  const activeCtx = useSchemaStore.getState().activeContextByConnection[connectionId];
  const resolvedDatabaseName =
    databaseName || activeCtx?.databaseName || (conn?.database ? conn.database : undefined);
  const resolvedSchemaName = schemaName || activeCtx?.schemaName;

  if (savedQueryId) {
    const existing = useTabStore.getState().tabs.find((t) => t.id === queryTabId);
    if (existing) {
      const updates: Partial<typeof existing> = {};
      if (autoRun) updates.autoRun = true;
      if (!existing.databaseName && databaseName) updates.databaseName = databaseName;
      if (!existing.schemaName && schemaName) updates.schemaName = schemaName;
      if (Object.keys(updates).length > 0) {
        useTabStore.getState().updateTab(queryTabId, updates);
      }
      useTabStore.getState().setActiveTab(queryTabId);
      return;
    }
  }

  const resolvedDriver = driver || conn?.driver;

  const quote = (identifier: string) =>
    resolvedDriver === 'mysql' || resolvedDriver === 'mariadb'
      ? `\`${identifier}\``
      : `"${identifier}"`;

  const qualifiedTable = (() => {
    if (!tableName) return '';
    if (!resolvedSchemaName) return quote(tableName);
    if (resolvedDriver === 'mssql' && resolvedSchemaName.includes('.')) {
      const dotIdx = resolvedSchemaName.indexOf('.');
      const dbPart = resolvedSchemaName.slice(0, dotIdx).trim();
      const schPart = resolvedSchemaName.slice(dotIdx + 1).trim();
      if (dbPart && schPart) {
        return `${quote(dbPart)}.${quote(schPart)}.${quote(tableName)}`;
      }
    }
    return `${quote(resolvedSchemaName)}.${quote(tableName)}`;
  })();

  const initialQuery = customQuery !== undefined
    ? customQuery
    : (isTableOrView
      ? `SELECT * FROM ${qualifiedTable} LIMIT 100;\n`
      : '');

  useTabStore.getState().openTab({
    id: queryTabId,
    connectionId,
    type: 'query',
    title: tabTitle || `Query (${title})`,
    savedQueryId,
    autoRun,
    schemaName: resolvedSchemaName,
    ...(resolvedDatabaseName ? { databaseName: resolvedDatabaseName } : {}),
    autoCommit: true,
    queryContent: initialQuery,
  });

  // Eagerly pre-warm session in background
  (resolvedDatabaseName
    ? dbApi.openSession?.(connectionId, queryTabId, resolvedDatabaseName)
    : dbApi.openSession?.(connectionId, queryTabId)
  )?.catch?.((err) => {
    console.debug('Eager session pre-warm failed:', err);
  });
}
