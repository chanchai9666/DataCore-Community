import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { EditorView, keymap } from '@codemirror/view';
import type { AppTheme } from '../../types/theme';
import { Prec } from '@codemirror/state';
import { toggleComment } from '@codemirror/commands';
import {
  AlertCircle,
  ShieldAlert,
  Plug,
  Loader2,
  Play,
  Activity,
  AlignLeft,
  FileSpreadsheet,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { EditorToolbar } from './EditorToolbar';
import { useSqlTransactions } from './useSqlTransactions';
import { applySafeLimit, applyQueryPagination, type SafeLimitOption } from '../../utils/sqlLimitHelper';

export const QUERY_LAZY_CHUNK_SIZE = 500;

type QueryResultWithMeta = QueryResult & {
  statement?: string;
  __lazyMeta?: { baseSql: string; chunkSize: number; hasMore: boolean };
  __countMeta?: { baseSql: string };
};
import { SqlEditorModals } from './SqlEditorModals';

const EMPTY_SCHEMA_MAP: Record<string, string[]> = {};
const EMPTY_FOREIGN_KEYS: SchemaForeignKey[] = [];
import { useTabStore } from '../../stores/tabStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useStatusStore } from '../../stores/statusStore';
import { useQueryHistoryStore } from '../../stores/queryHistoryStore';
import { useSnippetStore } from '../../stores/snippetStore';
import { dbApi } from '../../api/db';
import { buildExplainSql } from '../../api/queryBuilder';
import { parseSqlError, type ParsedSqlError } from '../../utils/sqlErrorParser';
import { useSchemaStore, type SchemaForeignKey } from '../../stores/schemaStore';
import {
  resolveEffectiveSchemaName,
  extractReferencedSchemas,
  createSqlEditorExtensions,
  buildRichSchemaCatalog,
  expandSelectStar,
} from './sqlIntelligence';
import { formatSql } from '../../utils/sqlFormatterHelper';
import { extractStatementAtCursor, hasClientSqlDirective, splitSqlStatements } from '../../api/sqlSplitter';
import { buildFileToQuerySql, extractDroppedFilePaths, isSupportedDataFile } from '../../utils/fileToQuery';
import type { QueryResult } from '../../types/db';

import { isWriteQuery } from './sqlReadOnlyAnalyzer';
import {
  setErrorLineEffect,
  errorLineTheme,
  editorFullHeightTheme,
  fixedTooltipsExtension,
  errorLineField,
  warmPaperEditorTheme,
  midnightCassetteEditorTheme,
  terracottaZineEditorTheme,
} from './sqlEditorTheme';
import { SqlErrorCallout } from './SqlErrorCallout';

export { isWriteQuery } from './sqlReadOnlyAnalyzer';
export {
  setErrorLineEffect,
  errorLineTheme,
  editorFullHeightTheme,
  fixedTooltipsExtension,
  errorLineField,
  warmPaperEditorTheme,
  midnightCassetteEditorTheme,
  terracottaZineEditorTheme,
} from './sqlEditorTheme';
export { SqlErrorCallout, type SqlErrorCalloutProps } from './SqlErrorCallout';

export interface SqlEditorProps {
  tabId?: string;
  onQueryResult?: (result: QueryResult, allResults?: QueryResult[], resultTabId?: string) => void;
  onRunningChange?: (isRunning: boolean, tabId?: string) => void;
  onError?: (error: unknown) => void;
  theme?: AppTheme;
  onEditorCreated?: (view: EditorView) => void;
  isReadOnly?: boolean;
  splitDirection?: 'vertical' | 'horizontal';
  onToggleSplit?: (direction: 'vertical' | 'horizontal') => void;
}

export function flattenExtraResults(
  res: QueryResultWithMeta,
  stmt: string
): QueryResultWithMeta[] {
  const extra = res.extra_results;
  if (!extra || extra.length === 0) {
    return [{ ...res, statement: stmt }];
  }
  const primary: QueryResultWithMeta = { ...res, statement: stmt };
  delete primary.extra_results;
  return [
    primary,
    ...extra.map((item, idx) => ({
      ...item,
      statement: `${stmt} (Result #${idx + 2})`,
    })),
  ];
}

export const SqlEditor: React.FC<SqlEditorProps> = ({
  tabId,
  onQueryResult,
  onRunningChange,
  onError,
  theme: themeProp,
  onEditorCreated,
  isReadOnly: isReadOnlyProp,
  splitDirection: splitDirectionProp,
  onToggleSplit: onToggleSplitProp,
}) => {
  const { t } = useTranslation();
  const activeTabId = useTabStore((s) => s.activeTabId);
  const targetTabId = tabId ?? activeTabId;
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === targetTabId));
  const setQueryContent = useTabStore((s) => s.setQueryContent);
  const setAutoCommitStore = useTabStore((s) => s.setAutoCommit);

  const connection = useConnectionStore((s) =>
    s.connections.find((c) => c.id === tab?.connectionId)
  );
  const connectedConnectionIds = useConnectionStore((s) => s.connectedConnectionIds);
  const connId = tab?.connectionId ?? connection?.id;
  const isConnected = Boolean(connId && connectedConnectionIds.includes(connId));
  const [isConnecting, setIsConnecting] = useState(false);

  const isReadOnly = isReadOnlyProp ?? Boolean(connection?.readOnly || connection?.read_only);

  const editorRef = useRef<ReactCodeMirrorRef>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const activeTabIdRef = useRef<string | null>(targetTabId ?? null);
  const mountedRef = useRef(true);
  const runRequestSeqRef = useRef(0);
  const explainRequestSeqRef = useRef(0);
  const connectRequestSeqRef = useRef(0);
  const selectSqlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingContentRef = useRef<{ tabId: string; value: string } | null>(null);

  const cancelPendingEditorChange = useCallback(() => {
    if (contentDebounceTimerRef.current) {
      clearTimeout(contentDebounceTimerRef.current);
      contentDebounceTimerRef.current = null;
    }
    pendingContentRef.current = null;
  }, []);

  const flushPendingEditorChange = useCallback(() => {
    if (contentDebounceTimerRef.current) {
      clearTimeout(contentDebounceTimerRef.current);
      contentDebounceTimerRef.current = null;
    }
    if (pendingContentRef.current) {
      const { tabId: pendingTabId, value } = pendingContentRef.current;
      pendingContentRef.current = null;
      setQueryContent(pendingTabId, value);
    }
  }, [setQueryContent]);

  // Keep activeTabIdRef synchronously aligned with latest targetTabId on every render
  activeTabIdRef.current = targetTabId ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (selectSqlTimerRef.current) {
        clearTimeout(selectSqlTimerRef.current);
        selectSqlTimerRef.current = null;
      }
      flushPendingEditorChange();
    };
  }, [flushPendingEditorChange]);

  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(false);
  const [isDragOverFile, setIsDragOverFile] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [editorContextMenu, setEditorContextMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!editorContextMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditorContextMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editorContextMenu]);
  const [executionTimeMs, setExecutionTimeMs] = useState<number | null>(null);
  const [rowCount, setRowCount] = useState<number | null>(null);
  const [rowsAffected, setRowsAffected] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [parsedError, setParsedError] = useState<ParsedSqlError | null>(null);
  const prevIsConnectedRef = useRef<boolean>(isConnected);
  const [isHistorySnippetsOpen, setIsHistorySnippetsOpen] = useState(false);
  const [historySnippetsTab, setHistorySnippetsTab] = useState<'history' | 'snippets'>('history');
  const [isSaveQueryOpen, setIsSaveQueryOpen] = useState(false);
  const existingSavedQuery = useSnippetStore((s) =>
    tab?.savedQueryId ? s.snippets.find((q) => q.id === tab.savedQueryId) ?? null : null
  );
  const [isPlanOpen, setIsPlanOpen] = useState(false);
  const [planResult, setPlanResult] = useState<QueryResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [explainTargetSql, setExplainTargetSql] = useState('');

  // Safe Limit state
  const [safeLimit, setSafeLimit] = useState<SafeLimitOption>('lazy');
  const [isLimitedActive, setIsLimitedActive] = useState(false);

  // System dark mode detection
  const [systemDark, setSystemDark] = useState(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  // Reset per-tab transient state and invalidate any in-flight async operations when active tab changes
  useEffect(() => {
    flushPendingEditorChange();
    runRequestSeqRef.current += 1;
    explainRequestSeqRef.current += 1;
    connectRequestSeqRef.current += 1;
    if (selectSqlTimerRef.current) {
      clearTimeout(selectSqlTimerRef.current);
      selectSqlTimerRef.current = null;
    }
    isRunningRef.current = false;
    setIsRunning(false);
    setHasSelection(false);
    setEditorContextMenu(null);
    setIsConnecting(false);
    setExecutionTimeMs(null);
    setRowCount(null);
    setRowsAffected(null);
    setIsLimitedActive(false);
    setErrorMessage(null);
    setParsedError(null);
    setIsPlanOpen(false);
    setPlanResult(null);
    const view = editorViewRef.current ?? editorRef.current?.view;
    if (view) {
      view.dispatch({ effects: setErrorLineEffect.of(null) });
    }
  }, [targetTabId, flushPendingEditorChange]);

  // Clear stale connection/query errors when connection transitions to connected
  useEffect(() => {
    const wasConnected = prevIsConnectedRef.current;
    prevIsConnectedRef.current = isConnected;
    if (!wasConnected && isConnected) {
      setErrorMessage(null);
      setParsedError(null);
      const view = editorViewRef.current ?? editorRef.current?.view;
      if (view) {
        view.dispatch({ effects: setErrorLineEffect.of(null) });
      }
    }
  }, [isConnected]);

  const activeTheme = themeProp ?? (systemDark ? 'dark' : 'light');

  // Split Direction state (persisted in localStorage)
  const [internalSplit, setInternalSplit] = useState<'vertical' | 'horizontal'>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('datacore-split-direction');
      if (saved === 'horizontal' || saved === 'vertical') return saved;
    }
    return 'vertical';
  });

  const currentSplitDirection = splitDirectionProp ?? internalSplit;

  const handleToggleSplitDirection = useCallback(() => {
    const nextDir = currentSplitDirection === 'vertical' ? 'horizontal' : 'vertical';
    if (onToggleSplitProp) {
      onToggleSplitProp(nextDir);
    } else {
      setInternalSplit(nextDir);
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('datacore-split-direction', nextDir);
      }
    }
  }, [currentSplitDirection, onToggleSplitProp]);

  // Schema-Aware Autocomplete
  const schemaMap = useSchemaStore((s) => (tab?.connectionId ? s.schemas[tab.connectionId] : undefined)) || EMPTY_SCHEMA_MAP;
  const columnMeta = useSchemaStore((s) => (tab?.connectionId ? s.columnMeta[tab.connectionId] : undefined));
  const foreignKeys =
    useSchemaStore((s) => (tab?.connectionId ? s.foreignKeys[tab.connectionId] : undefined)) ||
    EMPTY_FOREIGN_KEYS;
  const namespaceSchemas = useSchemaStore((s) =>
    tab?.connectionId ? s.namespaceSchemas[tab.connectionId] : undefined
  );
  const namespaceColumnMeta = useSchemaStore((s) =>
    tab?.connectionId ? s.namespaceColumnMeta[tab.connectionId] : undefined
  );
  const activeDbContext = useSchemaStore((s) =>
    tab?.connectionId ? s.activeContextByConnection[tab.connectionId] : undefined
  );
  const schemaTree = useSchemaStore((s) => (tab?.connectionId ? s.schemaTrees[tab.connectionId] : undefined));
  const tableColumnsMap = useSchemaStore((s) => s.tableColumnsMap);
  const snippets = useSnippetStore((s) => s.snippets);
  const queryHistory = useQueryHistoryStore((s) => s.history);

  const effectiveSchemaName = useMemo(
    () =>
      resolveEffectiveSchemaName(
        connection?.driver,
        tab?.schemaName,
        tab?.databaseName,
        activeDbContext,
        connection?.database
      ),
    [
      connection?.driver,
      tab?.schemaName,
      tab?.databaseName,
      activeDbContext,
      connection?.database,
    ]
  );

  useEffect(() => {
    if (tab?.connectionId) {
      useSchemaStore.getState().fetchSchema(tab.connectionId, connection?.driver, effectiveSchemaName);
      if (isConnected) {
        void useSchemaStore.getState().fetchForeignKeys(tab.connectionId, connection?.driver, effectiveSchemaName);
      }
    }
  }, [tab?.connectionId, connection?.driver, effectiveSchemaName, isConnected]);

  useEffect(() => {
    const targetConnId = tab?.connectionId;
    const sqlText = tab?.queryContent;
    if (!targetConnId || !isConnected || !sqlText) return;

    const refSchemas = extractReferencedSchemas(sqlText);
    if (refSchemas.length === 0) return;

    const missingSchemas = refSchemas.filter((s) => {
      const existing = namespaceSchemas?.[s];
      return !existing || Object.keys(existing).length === 0;
    });
    if (missingSchemas.length === 0) return;

    const timer = window.setTimeout(() => {
      for (const schema of missingSchemas) {
        void useSchemaStore.getState().fetchNamespaceSchema(targetConnId, connection?.driver, schema);
      }
    }, 300);

    return () => window.clearTimeout(timer);
  }, [tab?.connectionId, tab?.queryContent, isConnected, connection?.driver, namespaceSchemas]);

  const referencedSchemas = useMemo(
    () => extractReferencedSchemas(tab?.queryContent || ''),
    [tab?.queryContent]
  );

  const effectiveDefaultSchema = useMemo(
    () =>
      effectiveSchemaName ||
      (referencedSchemas.length === 1 ? referencedSchemas[0] : undefined),
    [effectiveSchemaName, referencedSchemas]
  );

  const availableDatabases = useMemo(() => {
    const names = (schemaTree || [])
      .filter((n) => n.node_type === 'database' && Boolean(n.name))
      .map((n) => n.name);
    const current = tab?.databaseName || activeDbContext?.databaseName || connection?.database;
    if (current && !names.includes(current)) {
      names.unshift(current);
    }
    return names;
  }, [schemaTree, tab?.databaseName, activeDbContext?.databaseName, connection?.database]);

  const handleChangeTabDatabase = useCallback(
    (nextDb: string) => {
      if (!connId || !targetTabId || !nextDb) return;
      useTabStore.getState().updateTab(targetTabId, { databaseName: nextDb });
      useSchemaStore.getState().setActiveDbContext(connId, {
        databaseName: nextDb,
        source: 'tab',
      });
      if (isConnected) {
        void dbApi.openSession(connId, targetTabId, nextDb);
      }
      void useSchemaStore.getState().fetchSchema(connId, connection?.driver, nextDb);
    },
    [connId, targetTabId, isConnected, connection?.driver]
  );

  const handleOpenTableFromEditor = useCallback(
    ({ table, schema }: { table: string; schema?: string }) => {
      if (!connId || !table) return;
      const targetSchema = schema || effectiveSchemaName;
      useTabStore.getState().openTab({
        id: `table-${connId}-${targetSchema || ''}-${table}`,
        connectionId: connId,
        type: 'table',
        title: table,
        tableName: table,
        schemaName: targetSchema,
        databaseName: tab?.databaseName,
        autoCommit: true,
        queryContent: '',
      });
    },
    [connId, effectiveSchemaName, tab?.databaseName]
  );

  // SQL Dialect based on active connection driver with schema-aware autocompletion & IDE UX
  const sqlExtensions = useMemo(() => {
    return createSqlEditorExtensions({
      driver: connection?.driver,
      schemaMap,
      columnMeta,
      foreignKeys,
      namespaceSchemas,
      namespaceColumnMeta,
      schemaTree,
      tableColumnsMap,
      connectionId: tab?.connectionId,
      effectiveSchemaName,
      defaultSchema: effectiveDefaultSchema,
      snippets,
      queryHistory,
      onOpenTable: handleOpenTableFromEditor,
    });
  }, [
    connection?.driver,
    schemaMap,
    columnMeta,
    foreignKeys,
    namespaceSchemas,
    namespaceColumnMeta,
    schemaTree,
    tableColumnsMap,
    tab?.connectionId,
    effectiveSchemaName,
    effectiveDefaultSchema,
    snippets,
    queryHistory,
    handleOpenTableFromEditor,
  ]);

  // Connect database on demand
  const handleConnectDatabase = useCallback(async () => {
    if (!connId || !targetTabId) return;
    const reqTabId = targetTabId;
    const reqSeq = ++connectRequestSeqRef.current;
    const isStale = () =>
      !mountedRef.current ||
      activeTabIdRef.current !== reqTabId ||
      connectRequestSeqRef.current !== reqSeq;

    setIsConnecting(true);
    setErrorMessage(null);
    setParsedError(null);
    const activeView = editorViewRef.current ?? editorRef.current?.view;
    if (activeView) {
      activeView.dispatch({ effects: setErrorLineEffect.of(null) });
    }
    try {
      await dbApi.openSession(connId, reqTabId, ...(tab?.databaseName ? [tab.databaseName] : []));
      useConnectionStore.getState().markConnected(connId);
      if (isStale()) return;
      setErrorMessage(null);
      setParsedError(null);
      useConnectionStore.getState().setActiveConnection(connId);
      if (connection?.driver) {
        useSchemaStore.getState().fetchSchema(connId, connection.driver, effectiveSchemaName);
      }
      toast.success(t('status.connectedSuccess', 'Connected to {{name}}', { name: connection?.name || connId }));
    } catch (err: unknown) {
      if (isStale()) return;
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Connection failed: ${msg}`);
      setErrorMessage(msg);
    } finally {
      if (!isStale()) {
        setIsConnecting(false);
      }
    }
  }, [connId, targetTabId, connection?.driver, connection?.name, t]);

  // Ensure database session is ready before any session-dependent operations
  const ensureSession = useCallback(async (tabIdOverride?: string) => {
    const resolvedTabId = tabIdOverride ?? targetTabId;
    const currentTab = useTabStore.getState().tabs.find((t) => t.id === resolvedTabId) ?? tab;
    const resolvedConnId = currentTab?.connectionId || connection?.id;
    if (resolvedConnId && resolvedTabId) {
      await dbApi.openSession(resolvedConnId, resolvedTabId, ...(currentTab?.databaseName ? [currentTab.databaseName] : []));
      useConnectionStore.getState().markConnected(resolvedConnId);
      if (activeTabIdRef.current === resolvedTabId) {
        useConnectionStore.getState().setActiveConnection(resolvedConnId);
      }
    }
  }, [targetTabId, tab, connection?.id]);

  // Execute query handler
  const handleRunQuery = useCallback(
    async (viewParam?: EditorView, runAll = false, runAtCursor = false) => {
      if (!targetTabId || isRunningRef.current) return;
      flushPendingEditorChange();

      if (!isConnected) {
        toast.info(t('editor.connectFirst', 'Please connect to the database first'));
        return;
      }

      const requestTabId = targetTabId;
      const view = viewParam ?? editorViewRef.current ?? editorRef.current?.view;
      const currentTab = useTabStore.getState().tabs.find((t) => t.id === requestTabId) ?? tab;
      let sqlToExecute = '';

      if (runAll) {
        sqlToExecute =
          (currentTab ? currentTab.queryContent.trim() : '') ||
          (view ? view.state.doc.toString().trim() : '');
      } else if (view) {
        const { from, to, head } = view.state.selection.main;
        const selectedText = view.state.sliceDoc(from, to).trim();
        if (selectedText.length > 0) {
          sqlToExecute = selectedText;
        } else {
          const docText = view.state.doc.toString();
          const fullSql = docText.trim().length > 0 ? docText : (currentTab?.queryContent ?? '');
          if (runAtCursor && splitSqlStatements(fullSql, connection?.driver).length > 1) {
            sqlToExecute = extractStatementAtCursor(fullSql, head, connection?.driver);
          } else {
            sqlToExecute = fullSql.trim();
          }
        }
      } else if (currentTab) {
        sqlToExecute = currentTab.queryContent.trim();
      }

      if (!sqlToExecute) return;

      const resolvedSqlToExecute = sqlToExecute;

      if (isReadOnly && isWriteQuery(resolvedSqlToExecute, connection?.driver)) {
        const errorMsg = 'Read-Only Mode: Write query rejected (INSERT, UPDATE, DELETE, DROP, ALTER, TRUNCATE are disabled).';
        const parsed = parseSqlError(errorMsg, resolvedSqlToExecute, connection?.driver);
        setErrorMessage(errorMsg);
        setParsedError(parsed);
        toast.error(errorMsg);
        useStatusStore.getState().setTabStatus(requestTabId, {
          lastQuery: resolvedSqlToExecute,
          statusMessage: `Blocked: ${errorMsg}`,
        });
        onError?.(new Error(errorMsg));
        return;
      }

      const lazyPagination =
        safeLimit === 'lazy'
          ? applyQueryPagination(resolvedSqlToExecute, QUERY_LAZY_CHUNK_SIZE, 0, connection?.driver)
          : null;

      const { modifiedSql, isLimited } = lazyPagination?.isPaginated
        ? { modifiedSql: lazyPagination.modifiedSql, isLimited: false }
        : applySafeLimit(resolvedSqlToExecute, safeLimit, connection?.driver);
      setIsLimitedActive(isLimited);
      const isLazyChunkMode = Boolean(lazyPagination?.isPaginated);

      const executeSql = async (sqlToRun: string, isLim: boolean) => {
        const requestSeq = ++runRequestSeqRef.current;
        const isStale = () =>
          !mountedRef.current ||
          activeTabIdRef.current !== requestTabId ||
          runRequestSeqRef.current !== requestSeq;

        isRunningRef.current = true;
        setIsRunning(true);
        onRunningChange?.(true, requestTabId);
        setErrorMessage(null);
        setParsedError(null);

        // Clear previous error line highlights
        const activeView = editorViewRef.current ?? editorRef.current?.view;
        if (activeView) {
          activeView.dispatch({ effects: setErrorLineEffect.of(null) });
        }

        try {
          await ensureSession(requestTabId);
          if (isStale()) return;

          const statements = splitSqlStatements(sqlToRun, connection?.driver);
          if (statements.length > 1) {
            const allResults: QueryResult[] = [];
            let totalElapsed = 0;
            let totalRows = 0;
            let totalAffected = 0;
            const conn = useConnectionStore.getState().connections.find((c) => c.id === currentTab?.connectionId);

            for (const stmt of statements) {
              if (isStale()) return;
              const res: QueryResultWithMeta = await dbApi.executeQuery(requestTabId, stmt);
              const flattened = flattenExtraResults(res, stmt);
              allResults.push(...flattened);
              totalElapsed += res.execution_time_ms;
              for (const item of flattened) {
                if (item.rows) totalRows += item.rows.length;
                if (item.rows_affected) totalAffected += item.rows_affected;
              }

              // Check schema cache invalidation on DDL
              if (/^\s*(CREATE|ALTER|DROP|TRUNCATE)\b/i.test(stmt) && currentTab?.connectionId) {
                const refreshSchema = resolveEffectiveSchemaName(
                  connection?.driver,
                  currentTab.schemaName,
                  currentTab.databaseName,
                  useSchemaStore.getState().activeContextByConnection[currentTab.connectionId],
                  connection?.database
                );
                useSchemaStore.getState().invalidateSchema(currentTab.connectionId);
                useSchemaStore.getState().fetchSchema(currentTab.connectionId, connection?.driver, refreshSchema);
                void useSchemaStore.getState().fetchSchemaTree(currentTab.connectionId);
              }
            }

            const primaryResult = {
              ...allResults[0],
              execution_time_ms: totalElapsed,
            };

            useStatusStore.getState().setTabStatus(requestTabId, {
              lastQuery: sqlToRun,
              executionTimeMs: totalElapsed,
              rowCount: totalRows,
              statusMessage: isLim ? `Safe Limit: Results capped at ${safeLimit} rows` : null,
            });

            useQueryHistoryStore.getState().addHistoryItem({
              sql: sqlToRun,
              executionTimeMs: totalElapsed,
              rowCount: totalRows,
              rowsAffected: totalAffected > 0 ? totalAffected : null,
              status: 'success',
              connectionId: currentTab?.connectionId,
              connectionName: conn?.name,
              database: conn?.database,
            });

            // Always route completed results to their originating tabId so switching tabs does not
            // silently drop completed results or attach them to the newly active tab.
            if (mountedRef.current) {
              onQueryResult?.(primaryResult, allResults, requestTabId);
            }
            if (isStale()) return;
            setExecutionTimeMs(totalElapsed);
            setRowCount(totalRows);
            setRowsAffected(totalAffected > 0 ? totalAffected : null);
          } else {
            const singleSqlToRun =
              statements.length === 1 && hasClientSqlDirective(sqlToRun, connection?.driver)
                ? statements[0]
                : sqlToRun;
            const rawResult = isLazyChunkMode
              ? await dbApi.executeQuery(requestTabId, singleSqlToRun, QUERY_LAZY_CHUNK_SIZE + 1)
              : await dbApi.executeQuery(requestTabId, singleSqlToRun);
            const hasMoreLazy =
              isLazyChunkMode && Array.isArray(rawResult.rows) && rawResult.rows.length > QUERY_LAZY_CHUNK_SIZE;
            const result: QueryResultWithMeta = hasMoreLazy
              ? { ...rawResult, rows: rawResult.rows.slice(0, QUERY_LAZY_CHUNK_SIZE) }
              : (rawResult as QueryResultWithMeta);
            result.statement = sqlToRun;
            if (isLazyChunkMode) {
              result.__lazyMeta = {
                baseSql: resolvedSqlToExecute,
                chunkSize: QUERY_LAZY_CHUNK_SIZE,
                hasMore: hasMoreLazy,
              };
            } else if (
              (isLim && typeof safeLimit === 'number' && Array.isArray(result.rows) && result.rows.length >= safeLimit) ||
              result.truncated
            ) {
              result.__countMeta = {
                baseSql: resolvedSqlToExecute,
              };
            }

            const loadedCount = result.rows ? result.rows.length : (result.rows_affected ?? 0);
            useStatusStore.getState().setTabStatus(requestTabId, {
              lastQuery: sqlToRun,
              executionTimeMs: result.execution_time_ms,
              rowCount: loadedCount,
              statusMessage: isLazyChunkMode
                ? `Lazy Load: ${loadedCount.toLocaleString()}${hasMoreLazy ? '+' : ''} rows`
                : isLim
                ? `Safe Limit: Results capped at ${safeLimit} rows`
                : null,
            });

            // Record successful query to query history
            const conn = useConnectionStore.getState().connections.find((c) => c.id === currentTab?.connectionId);
            useQueryHistoryStore.getState().addHistoryItem({
              sql: sqlToRun,
              executionTimeMs: result.execution_time_ms,
              rowCount: result.rows ? result.rows.length : undefined,
              rowsAffected: result.rows_affected ?? null,
              status: 'success',
              connectionId: currentTab?.connectionId,
              connectionName: conn?.name,
              database: conn?.database,
            });

            // Invalidate schema cache on DDL
            const isDdlStatement = /^\s*(CREATE|ALTER|DROP|TRUNCATE)\b/i.test(singleSqlToRun);
            if (isDdlStatement && currentTab?.connectionId) {
              const refreshSchema = resolveEffectiveSchemaName(
                connection?.driver,
                currentTab.schemaName,
                currentTab.databaseName,
                useSchemaStore.getState().activeContextByConnection[currentTab.connectionId],
                connection?.database
              );
              useSchemaStore.getState().invalidateSchema(currentTab.connectionId);
              useSchemaStore.getState().fetchSchema(currentTab.connectionId, connection?.driver, refreshSchema);
              void useSchemaStore.getState().fetchSchemaTree(currentTab.connectionId);
            }

            const expandedResults = flattenExtraResults(result, sqlToRun);
            if (mountedRef.current) {
              onQueryResult?.(
                expandedResults[0],
                expandedResults.length > 1 ? expandedResults : undefined,
                requestTabId
              );
            }
            if (isStale()) return;
            const totalResultRows = expandedResults.reduce(
              (sum, item) => sum + (item.rows ? item.rows.length : 0),
              0
            );
            setExecutionTimeMs(result.execution_time_ms);
            setRowCount(totalResultRows);
            setRowsAffected(result.rows_affected ?? null);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          const parsed = parseSqlError(msg, sqlToRun, connection?.driver);
          useStatusStore.getState().setTabStatus(requestTabId, {
            lastQuery: sqlToRun,
            statusMessage: `Error: ${parsed.cleanMessage || msg}`,
          });

          // Record failed query to query history
          const conn = useConnectionStore.getState().connections.find((c) => c.id === currentTab?.connectionId);
          useQueryHistoryStore.getState().addHistoryItem({
            sql: sqlToRun,
            executionTimeMs: 0,
            status: 'error',
            errorMessage: msg,
            connectionId: currentTab?.connectionId,
            connectionName: conn?.name,
            database: conn?.database,
          });

          if (isStale()) return;
          setErrorMessage(msg);
          setParsedError(parsed);

          // Highlight error line in CodeMirror only while still on the originating tab
          const currentView = editorViewRef.current ?? editorRef.current?.view;
          if (currentView && parsed.line) {
            const lineNum = Math.min(Math.max(1, parsed.line), currentView.state.doc.lines);
            const line = currentView.state.doc.line(lineNum);
            const col = parsed.column ? Math.min(Math.max(1, parsed.column), line.length + 1) : 1;
            const targetPos = line.from + col - 1;
            currentView.dispatch({
              effects: [
                setErrorLineEffect.of(lineNum),
                EditorView.scrollIntoView(targetPos, { y: 'center' }),
              ],
              selection: { anchor: targetPos },
            });
          }

          onError?.(err);
        } finally {
          isRunningRef.current = false;
          onRunningChange?.(false, requestTabId);
          if (!isStale()) {
            setIsRunning(false);
          }
        }
      };

      await executeSql(modifiedSql, isLimited);
    },
    [targetTabId, tab, onQueryResult, onRunningChange, onError, safeLimit, connection?.driver, isReadOnly, ensureSession, isConnected, t]
  );

  useEffect(() => {
    if (tab?.autoRun && targetTabId && isConnected) {
      useTabStore.getState().updateTab(targetTabId, { autoRun: false });
      void handleRunQuery();
    }
  }, [tab?.autoRun, targetTabId, isConnected, handleRunQuery]);

  useEffect(() => {
    const handleInsertCollectedSql = (ev: Event) => {
      const activeId = useTabStore.getState().activeTabId;
      if (!targetTabId || activeId !== targetTabId) return;
      const customEv = ev as CustomEvent<{ sql?: string }>;
      const sqlToInsert = customEv.detail?.sql;
      if (!sqlToInsert) return;

      const view = editorViewRef.current ?? editorRef.current?.view;
      if (view) {
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: sqlToInsert },
          selection: { anchor: from + sqlToInsert.length },
        });
        view.focus();
      } else {
        const currentTab = useTabStore.getState().tabs.find((tb) => tb.id === targetTabId);
        const existing = currentTab?.queryContent || '';
        setQueryContent(targetTabId, existing ? `${existing} ${sqlToInsert}` : sqlToInsert);
      }
    };

    window.addEventListener('datacore:collector-insert-sql', handleInsertCollectedSql);
    return () => window.removeEventListener('datacore:collector-insert-sql', handleInsertCollectedSql);
  }, [targetTabId, setQueryContent]);

  useEffect(() => {
    const handleRunQueryEvent = () => {
      const activeId = useTabStore.getState().activeTabId;
      if (!targetTabId || activeId !== targetTabId) return;
      void handleRunQuery();
    };

    window.addEventListener('datacore:run-query', handleRunQueryEvent);
    return () => window.removeEventListener('datacore:run-query', handleRunQueryEvent);
  }, [targetTabId, handleRunQuery]);

  const handleDismissError = useCallback(() => {
    setErrorMessage(null);
    setParsedError(null);
    const view = editorViewRef.current ?? editorRef.current?.view;
    if (view) {
      view.dispatch({ effects: setErrorLineEffect.of(null) });
    }
  }, []);

  const handleJumpToErrorLine = useCallback(
    (lineNum: number, columnNum?: number) => {
      const view = editorViewRef.current ?? editorRef.current?.view;
      if (!view) return;
      const safeLineNum = Math.min(Math.max(1, lineNum), view.state.doc.lines);
      const line = view.state.doc.line(safeLineNum);
      const col = columnNum ? Math.min(Math.max(1, columnNum), line.length + 1) : 1;
      const targetPos = line.from + col - 1;
      view.dispatch({
        effects: [
          setErrorLineEffect.of(safeLineNum),
          EditorView.scrollIntoView(targetPos, { y: 'center' }),
        ],
        selection: { anchor: targetPos },
      });
      view.focus();
    },
    []
  );

  // Format SQL with sql-formatter (supports formatting selected range when text is selected)
  const handleFormatSql = useCallback(async () => {
    if (!targetTabId) return;
    flushPendingEditorChange();
    const currentTab = useTabStore.getState().tabs.find((t) => t.id === targetTabId) ?? tab;
    const view = editorViewRef.current ?? editorRef.current?.view;

    if (view) {
      const { from, to } = view.state.selection.main;
      if (from !== to) {
        const selected = view.state.sliceDoc(from, to);
        if (selected.trim()) {
          try {
            const formattedSel = await formatSql(selected, connection?.driver);
            view.dispatch({
              changes: { from, to, insert: formattedSel },
              selection: { anchor: from, head: from + formattedSel.length },
            });
            setQueryContent(targetTabId, view.state.doc.toString());
            toast.success('Selection formatted');
          } catch (err) {
            console.error('Format SQL selection error:', err);
            toast.error('Failed to format SQL');
          }
          return;
        }
      }
    }

    const rawSql = (currentTab ? currentTab.queryContent : '') || (view ? view.state.doc.toString() : '');
    if (!rawSql.trim()) return;

    try {
      const formatted = await formatSql(rawSql, connection?.driver);
      setQueryContent(targetTabId, formatted);
      if (view) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: formatted },
        });
      }
      toast.success('SQL formatted');
    } catch (err) {
      console.error('Format SQL error:', err);
      toast.error('Failed to format SQL');
    }
  }, [targetTabId, tab, connection?.driver, setQueryContent, flushPendingEditorChange]);

  const handleExpandSelectStar = useCallback(() => {
    if (!targetTabId) return;
    const view = editorViewRef.current ?? editorRef.current?.view;
    if (!view) return;
    const catalog = buildRichSchemaCatalog({
      schemaMap,
      columnMeta,
      foreignKeys,
      namespaceSchemas,
      namespaceColumnMeta,
      schemaTree,
      tableColumnsMap,
      connectionId: tab?.connectionId,
      effectiveSchemaName,
    });
    const docText = view.state.doc.toString();
    const pos = view.state.selection.main.head;
    const expanded = expandSelectStar(docText, pos, catalog, {
      defaultSchema: effectiveDefaultSchema,
      driver: connection?.driver,
    });
    if (!expanded) {
      toast.info('No expandable SELECT * found for current schema');
      return;
    }
    view.dispatch({
      changes: { from: expanded.from, to: expanded.to, insert: expanded.replacement },
    });
    setQueryContent(targetTabId, view.state.doc.toString());
    toast.success('Expanded SELECT *');
  }, [
    targetTabId,
    schemaMap,
    columnMeta,
    foreignKeys,
    namespaceSchemas,
    namespaceColumnMeta,
    schemaTree,
    tableColumnsMap,
    tab?.connectionId,
    effectiveSchemaName,
    effectiveDefaultSchema,
    connection?.driver,
    setQueryContent,
  ]);

  // Keymap extension for Cmd+Enter / Ctrl+Enter, Cmd+Shift+F, and Cmd+/ (Toggle Line Comment)
  const runKeymap = useMemo(() => {
    return Prec.highest(
      keymap.of([
        {
          key: 'Mod-Enter',
          stopPropagation: true,
          run: (view) => {
            handleRunQuery(view, false, true);
            return true;
          },
        },
        {
          key: 'Mod-Shift-Enter',
          stopPropagation: true,
          run: (view) => {
            handleRunQuery(view, true);
            return true;
          },
        },
        {
          key: 'Mod-Shift-f',
          stopPropagation: true,
          run: () => {
            handleFormatSql();
            return true;
          },
        },
        {
          key: 'Mod-s',
          stopPropagation: true,
          run: () => {
            flushPendingEditorChange();
            setIsSaveQueryOpen(true);
            return true;
          },
        },
        {
          key: 'Mod-/',
          run: toggleComment,
        },
      ])
    );
  }, [handleRunQuery, handleFormatSql]);

  // Cancel query handler
  const handleCancel = useCallback(async () => {
    if (!targetTabId) return;
    runRequestSeqRef.current += 1;
    try {
      await dbApi.cancelQuery(targetTabId);
    } catch (err: unknown) {
      console.error('Cancel query failed:', err);
    } finally {
      isRunningRef.current = false;
      setIsRunning(false);
      onRunningChange?.(false, targetTabId);
    }
  }, [targetTabId, onRunningChange]);

  const {
    handleToggleAutoCommit,
    handleCommit,
    handleRollback,
  } = useSqlTransactions({
    targetTabId,
    ensureSession,
    setAutoCommitStore,
    setErrorMessage,
    onError,
  });

  // Explain query handler
  const handleExplain = useCallback(
    async (analyze: boolean) => {
      if (!targetTabId) return;
      flushPendingEditorChange();

      if (!isConnected) {
        toast.info(t('editor.connectFirst', 'Please connect to the database first'));
        return;
      }

      const view = editorViewRef.current ?? editorRef.current?.view;
      const currentTab = useTabStore.getState().tabs.find((t) => t.id === targetTabId) ?? tab;
      let sqlToExplain = '';

      if (view) {
        const { from, to } = view.state.selection.main;
        const selectedText = view.state.sliceDoc(from, to).trim();
        if (selectedText.length > 0) {
          sqlToExplain = selectedText;
        } else {
          sqlToExplain =
            (currentTab ? currentTab.queryContent.trim() : '') || view.state.doc.toString().trim();
        }
      } else if (currentTab) {
        sqlToExplain = currentTab.queryContent.trim();
      }

      if (!sqlToExplain) {
        toast.info('Please enter a query to explain');
        return;
      }

      const resolvedSqlToExplain = sqlToExplain;

      const serverProfile = connection?.id
        ? useConnectionStore.getState().serverProfiles[connection.id]
        : undefined;
      const explainSql = buildExplainSql({
        sql: resolvedSqlToExplain,
        driver: connection?.driver,
        analyze,
        supportsExplainJson: serverProfile?.capabilities.hasExplainJson ?? true,
      });

      if (isReadOnly && (analyze || isWriteQuery(explainSql, connection?.driver))) {
        const errorMsg =
          'Read-Only Mode: EXPLAIN ANALYZE and write queries are rejected because they execute statements on the database.';
        const parsed = parseSqlError(errorMsg, explainSql, connection?.driver);
        setErrorMessage(errorMsg);
        setParsedError(parsed);
        toast.error(errorMsg);
        useStatusStore.getState().setTabStatus(targetTabId, {
          lastQuery: explainSql,
          statusMessage: `Blocked: ${errorMsg}`,
        });
        onError?.(new Error(errorMsg));
        return;
      }

      const runExplainSql = async () => {
        const reqTabId = targetTabId;
        const reqSeq = ++explainRequestSeqRef.current;
        const isStale = () =>
          !mountedRef.current ||
          activeTabIdRef.current !== reqTabId ||
          explainRequestSeqRef.current !== reqSeq;

        setIsRunning(true);
        setErrorMessage(null);

        try {
          await ensureSession(reqTabId);
          if (isStale()) return;
          const result = await dbApi.executeQuery(reqTabId, explainSql);
          if (isStale()) return;
          setPlanResult(result);
          setIsAnalyzing(analyze);
          setExplainTargetSql(sqlToExplain);
          setIsPlanOpen(true);
        } catch (err: unknown) {
          if (isStale()) return;
          const msg = err instanceof Error ? err.message : String(err);
          setErrorMessage(msg);
          toast.error(`Explain failed: ${msg}`);
          onError?.(err);
        } finally {
          if (!isStale()) {
            setIsRunning(false);
          }
        }
      };

      await runExplainSql();
    },
    [targetTabId, tab, connection?.driver, isReadOnly, onError, ensureSession, isConnected, t]
  );

  const handleEditorChange = useCallback(
    (value: string) => {
      if (!targetTabId) return;
      pendingContentRef.current = { tabId: targetTabId, value };
      if (contentDebounceTimerRef.current) {
        clearTimeout(contentDebounceTimerRef.current);
      }
      contentDebounceTimerRef.current = setTimeout(() => {
        contentDebounceTimerRef.current = null;
        if (pendingContentRef.current) {
          const { tabId: pendingTabId, value: pendingVal } = pendingContentRef.current;
          pendingContentRef.current = null;
          setQueryContent(pendingTabId, pendingVal);
        }
      }, 250);
    },
    [targetTabId, setQueryContent]
  );

  const handleSelectSql = useCallback(
    (sql: string, mode: 'insert' | 'replace' | 'run') => {
      if (!targetTabId) return;
      const capturedTabId = targetTabId;

      if (mode === 'insert') {
        flushPendingEditorChange();
        const view = editorViewRef.current ?? editorRef.current?.view;
        const currentTab = useTabStore.getState().tabs.find((t) => t.id === capturedTabId) ?? tab;
        const currentDoc = view ? view.state.doc.toString() : currentTab ? currentTab.queryContent : '';
        const newContent = currentDoc.trim() ? `${currentDoc.trim()}\n\n${sql}` : sql;
        cancelPendingEditorChange();
        setQueryContent(capturedTabId, newContent);
      } else {
        // replace or run: discard any queued debounce edit so it cannot overwrite the new SQL
        cancelPendingEditorChange();
        setQueryContent(capturedTabId, sql);
        if (mode === 'run') {
          if (selectSqlTimerRef.current) {
            clearTimeout(selectSqlTimerRef.current);
          }
          selectSqlTimerRef.current = setTimeout(() => {
            selectSqlTimerRef.current = null;
            if (mountedRef.current && activeTabIdRef.current === capturedTabId) {
              void handleRunQuery();
            }
          }, 50);
        }
      }
    },
    [targetTabId, tab, setQueryContent, handleRunQuery, flushPendingEditorChange, cancelPendingEditorChange]
  );

  const handleDroppedDataFiles = useCallback(
    async (paths: string[]) => {
      if (!targetTabId || paths.length === 0) return;
      const targetPath = paths.find((p) => isSupportedDataFile(p));
      if (!targetPath) {
        toast.info(
          t(
            'editor.unsupportedDropFile',
            'Drop a .csv, .tsv, .parquet, or .json/.ndjson file to query it with DuckDB.'
          )
        );
        return;
      }

      const generated = buildFileToQuerySql(targetPath, connection?.driver);
      if (!generated) return;

      flushPendingEditorChange();
      const currentTab = useTabStore.getState().tabs.find((tb) => tb.id === targetTabId) ?? tab;
      const view = editorViewRef.current ?? editorRef.current?.view;
      const existingDoc = view ? view.state.doc.toString() : currentTab?.queryContent || '';
      const trimmedExisting = existingDoc.trim();

      const nextContent = trimmedExisting
        ? `${trimmedExisting}\n\n${generated.sql}`
        : generated.sql;
      const insertFrom = trimmedExisting ? trimmedExisting.length + 2 : 0;
      const insertTo = nextContent.length;

      cancelPendingEditorChange();
      setQueryContent(targetTabId, nextContent);
      if (view) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: nextContent },
          selection: { anchor: insertFrom, head: insertTo },
        });
      }

      if (generated.isDuckdbNative) {
        toast.success(
          t('editor.dropFileLoaded', 'Loaded DuckDB query for {{file}}', {
            file: generated.fileName,
          })
        );
        if (isConnected) {
          void handleRunQuery(view ?? undefined);
        }
      } else {
        toast.info(
          t(
            'editor.dropFileDuckdbHint',
            'Generated DuckDB query for {{file}}. Connect to a DuckDB database to run it.',
            { file: generated.fileName }
          )
        );
      }
    },
    [targetTabId, tab, connection?.driver, isConnected, setQueryContent, handleRunQuery, t]
  );

  // Listen for native Tauri OS file drag-and-drop events when running inside desktop WebView
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    ) {
      return;
    }
    let unlisten: (() => void) | undefined;
    let active = true;
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onDragDropEvent((event) => {
          if (!active || activeTabIdRef.current !== targetTabId) return;
          if (event.payload.type === 'enter' || event.payload.type === 'over') {
            setIsDragOverFile(true);
          } else if (event.payload.type === 'leave') {
            setIsDragOverFile(false);
          } else if (event.payload.type === 'drop') {
            setIsDragOverFile(false);
            if (event.payload.paths && event.payload.paths.length > 0) {
              void handleDroppedDataFiles(event.payload.paths);
            }
          }
        })
      )
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [targetTabId, handleDroppedDataFiles]);

  const selectionUpdateListener = useMemo(
    () =>
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          const { from, to } = update.state.selection.main;
          const nextSelected = update.state.sliceDoc(from, to).trim();
          const nextHasSel = nextSelected.length > 0;
          setHasSelection((prev) => (prev === nextHasSel ? prev : nextHasSel));
        }
      }),
    []
  );

  const editorExtensions = useMemo(
    () => [
      ...sqlExtensions,
      runKeymap,
      errorLineField,
      errorLineTheme,
      editorFullHeightTheme,
      fixedTooltipsExtension,
      selectionUpdateListener,
    ],
    [sqlExtensions, runKeymap, selectionUpdateListener]
  );

  if (!tab) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          color: '#6b7280',
          fontSize: '14px',
        }}
      >
        No query tab selected
      </div>
    );
  }

  return (
    <div
      className="sql-editor-container"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        backgroundColor:
          activeTheme === 'dark'
            ? '#1e1e1e'
            : activeTheme === 'midnight-cassette'
              ? '#211a30'
              : activeTheme === 'warm-paper'
                ? '#faf6ef'
                : activeTheme === 'terracotta-zine'
                  ? '#fbf8f2'
                  : '#ffffff',
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return;
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'f' || e.key === 'F')) {
          e.preventDefault();
          handleFormatSql();
        } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
          e.preventDefault();
          flushPendingEditorChange();
          setIsSaveQueryOpen(true);
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          handleRunQuery();
        }
      }}
    >
      <EditorToolbar
        isRunning={isRunning}
        autoCommit={tab.autoCommit}
        isConnected={isConnected}
        isConnecting={isConnecting}
        safeLimit={safeLimit}
        onChangeSafeLimit={setSafeLimit}
        isLimitedActive={isLimitedActive}
        executionTimeMs={executionTimeMs}
        rowCount={rowCount}
        rowsAffected={rowsAffected}
        errorMessage={parsedError ? null : errorMessage}
        onRun={() => handleRunQuery()}
        onRunAll={() => handleRunQuery(undefined, true)}
        hasSelection={hasSelection}
        databaseName={tab.databaseName || activeDbContext?.databaseName || connection?.database || undefined}
        availableDatabases={availableDatabases}
        onChangeDatabase={handleChangeTabDatabase}
        onCancel={handleCancel}
        onToggleAutoCommit={handleToggleAutoCommit}
        onCommit={handleCommit}
        onRollback={handleRollback}
        onSaveQuery={() => {
          flushPendingEditorChange();
          setIsSaveQueryOpen(true);
        }}
        isSavedQuery={Boolean(existingSavedQuery)}
        onOpenHistory={() => {
          setHistorySnippetsTab('history');
          setIsHistorySnippetsOpen(true);
        }}
        onOpenSnippets={() => {
          setHistorySnippetsTab('snippets');
          setIsHistorySnippetsOpen(true);
        }}
        onExplain={handleExplain}
        onFormat={handleFormatSql}
        splitDirection={currentSplitDirection}
        onToggleSplit={handleToggleSplitDirection}
      />

      {/* Disconnected Warning Banner */}
      {!isConnected && (
        <div
          data-testid="editor-disconnected-banner"
          className="flex items-center justify-between px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-600 dark:text-amber-400 select-none flex-shrink-0"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-500" />
            <span>
              {t('editor.disconnectedFromDatabase', 'ไม่ได้เชื่อมต่อกับฐานข้อมูล')}
              {connection?.name ? ` "${connection.name}"` : ''}
            </span>
          </div>
          <button
            type="button"
            data-testid="editor-banner-connect-btn"
            onClick={handleConnectDatabase}
            disabled={isConnecting}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-accent-fg font-medium text-xs shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
          >
            {isConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />}
            <span>{isConnecting ? t('status.connecting', 'กำลังเชื่อมต่อ...') : t('common.connect', 'เชื่อมต่อ')}</span>
          </button>
        </div>
      )}

      {isReadOnly && (
        <div
          data-testid="sql-readonly-banner"
          className="flex items-center justify-between px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs select-none shrink-0"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert size={14} className="text-amber-700 dark:text-amber-400 shrink-0" />
            <span className="font-medium">
              Read-Only Mode Active: Write queries (INSERT, UPDATE, DELETE, DROP, ALTER, TRUNCATE) are blocked.
            </span>
          </div>
          <span className="text-[10px] uppercase font-bold tracking-wider bg-amber-500/20 text-amber-900 dark:text-amber-300 px-1.5 py-0.5 rounded border border-amber-500/40">
            Read-Only
          </span>
        </div>
      )}

      {parsedError && (
        <SqlErrorCallout
          error={parsedError}
          theme={activeTheme}
          onDismiss={handleDismissError}
          onJumpToLine={handleJumpToErrorLine}
        />
      )}

      <div
        data-testid="sql-editor-container"
        style={{
          flex: 1,
          overflow: 'auto',
          minHeight: 0,
          cursor: 'text',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
        onClick={() => {
          setEditorContextMenu(null);
          const view = editorViewRef.current ?? editorRef.current?.view;
          if (view && !view.hasFocus) {
            view.focus();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setEditorContextMenu({ x: e.clientX, y: e.clientY });
        }}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files') || (e.dataTransfer?.files?.length ?? 0) > 0) {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
            if (!isDragOverFile) setIsDragOverFile(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDragOverFile(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOverFile(false);
          const paths = extractDroppedFilePaths(e.dataTransfer);
          if (paths.length > 0) {
            void handleDroppedDataFiles(paths);
          }
        }}
      >
        <CodeMirror
          ref={editorRef}
          value={tab.queryContent}
          theme={
            activeTheme === 'warm-paper'
              ? warmPaperEditorTheme
              : activeTheme === 'midnight-cassette'
                ? midnightCassetteEditorTheme
                : activeTheme === 'terracotta-zine'
                  ? terracottaZineEditorTheme
                  : activeTheme
          }
          height="100%"
          extensions={editorExtensions}
          onChange={handleEditorChange}
          onBlur={flushPendingEditorChange}
          onCreateEditor={(view) => {
            editorViewRef.current = view;
            onEditorCreated?.(view);
          }}
          basicSetup={{
            lineNumbers: true,
            highlightActiveLineGutter: true,
            highlightActiveLine: true,
            foldGutter: true,
            autocompletion: true,
            bracketMatching: true,
            closeBrackets: true,
          }}
        />

        {isDragOverFile && (
          <div
            data-testid="sql-editor-drop-overlay"
            className="absolute inset-2 z-50 rounded-lg border-2 border-dashed border-blue-500 bg-blue-500/10 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 pointer-events-none select-none"
          >
            <FileSpreadsheet className="w-8 h-8 text-blue-500" />
            <p className="text-xs font-semibold text-blue-600 dark:text-blue-300">
              {t(
                'editor.dropFileOverlay',
                'Drop .csv, .tsv, .parquet, or .json file to query with DuckDB'
              )}
            </p>
          </div>
        )}

        {editorContextMenu && (
          <div
            role="menu"
            data-testid="sql-editor-context-menu"
            style={{
              position: 'fixed',
              top: Math.max(8, Math.min(editorContextMenu.y, typeof window !== 'undefined' ? window.innerHeight - 260 : editorContextMenu.y)),
              left: Math.max(8, Math.min(editorContextMenu.x, typeof window !== 'undefined' ? window.innerWidth - 230 : editorContextMenu.x)),
              zIndex: 60,
            }}
            className="min-w-[210px] rounded-lg border border-line bg-panel text-text shadow-[var(--shadow-popover)] py-1 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            {hasSelection && (
              <button
                type="button"
                data-testid="ctx-run-selected-sql"
                disabled={!isConnected || isRunning}
                onClick={() => {
                  setEditorContextMenu(null);
                  void handleRunQuery();
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none font-medium text-blue-600 dark:text-blue-400"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{t('editorToolbar.runSelectedContext', 'Run Selected SQL')}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="ctx-run-all-sql"
              disabled={!isConnected || isRunning}
              onClick={() => {
                setEditorContextMenu(null);
                void handleRunQuery(undefined, true);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none"
            >
              <Play className="w-3.5 h-3.5 text-emerald-500" />
              <span>{t('editorToolbar.runAll', 'Run All')}</span>
            </button>
            {hasSelection && (
              <button
                type="button"
                data-testid="ctx-explain-selected-sql"
                disabled={!isConnected || isRunning}
                onClick={() => {
                  setEditorContextMenu(null);
                  void handleExplain(false);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none"
              >
                <Activity className="w-3.5 h-3.5 text-blue-500" />
                <span>{t('editorToolbar.explainSelectedContext', 'Explain Selected SQL')}</span>
              </button>
            )}
            <div className="my-1 h-px bg-line/60" />
            <button
              type="button"
              data-testid="ctx-format-sql"
              disabled={isRunning}
              onClick={() => {
                setEditorContextMenu(null);
                handleFormatSql();
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none"
            >
              <AlignLeft className="w-3.5 h-3.5 text-purple-500" />
              <span>{t('editorToolbar.format', 'Format')}</span>
            </button>
            <button
              type="button"
              data-testid="ctx-expand-select-star"
              disabled={isRunning}
              onClick={() => {
                setEditorContextMenu(null);
                handleExpandSelectStar();
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none"
            >
              <AlignLeft className="w-3.5 h-3.5 text-sky-500" />
              <span>{t('editorToolbar.expandSelectStar', 'Expand SELECT *')}</span>
            </button>
          </div>
        )}
      </div>

      <SqlEditorModals
        targetTabId={targetTabId}
        connectionId={tab.connectionId}
        connectionName={connection?.name}
        connectionDatabase={connection?.database}
        driver={connection?.driver}
        tabDatabaseName={tab.databaseName}
        activeDbName={activeDbContext?.databaseName}
        queryContent={tab.queryContent}
        isHistorySnippetsOpen={isHistorySnippetsOpen}
        onCloseHistorySnippets={() => setIsHistorySnippetsOpen(false)}
        historySnippetsTab={historySnippetsTab}
        onSelectSql={handleSelectSql}
        isSaveQueryOpen={isSaveQueryOpen}
        onCloseSaveQuery={() => setIsSaveQueryOpen(false)}
        existingSavedQuery={existingSavedQuery}
        isPlanOpen={isPlanOpen}
        onClosePlan={() => setIsPlanOpen(false)}
        explainTargetSql={explainTargetSql}
        planResult={planResult}
        isAnalyzing={isAnalyzing}
      />
    </div>
  );
};
