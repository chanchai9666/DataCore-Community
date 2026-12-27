import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { useStatusStore } from '../../stores/statusStore';
import { useTabStore } from '../../stores/tabStore';
import { useTableTabStore } from '../../stores/tableTabStore';
import { normalizeSortState, type CellValue, type QueryResult, type Tab, type TableFilterState, type TableSortState } from '../../types/db';
import { buildSqlWhereClause } from '../grid/filterUtils';
import { getFetchColumnsSql, parseColumnsFromQueryResult } from '../structure/tableStructureHelpers';
import {
  getFetchForeignKeysSql,
  parseForeignKeysFromQueryResult,
  type TableForeignKeyStructure,
} from '../structure/tableManagementHelpers';

export interface TableTabState {
  data: QueryResult | null;
  loading: boolean;
  page: number;
  pageSize: number;
  totalRows: number;
  error: string | null;
  isApproximateCount?: boolean;
  isCountingExact?: boolean;
  paginationMode?: 'offset' | 'keyset';
  keyColumns?: string[];
  hasMoreKeyset?: boolean;
  lazyAll?: boolean;
  hasMoreLazy?: boolean;
  isLoadingMore?: boolean;
  foreignKeys?: TableForeignKeyStructure[];
}

export const LAZY_ALL_CHUNK_SIZE = 500;

export interface UseTableTabDataParams {
  activeTab: Tab | null | undefined;
  connectedConnectionIds: string[];
  setConnectingTabIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  markConnected: (connectionId: string) => void;
  setActiveConnection: (connectionId: string | null) => void;
}

function bumpSeq(map: Map<string, number>, tabId: string): number {
  const next = (map.get(tabId) ?? 0) + 1;
  map.set(tabId, next);
  return next;
}

function isTabOpen(tabId: string): boolean {
  return useTabStore.getState().tabs.some((t) => t.id === tabId);
}

/** Manages table tab data fetching, exact count, keyset/offset pagination, and lazy-all chunk loading. */
export function useTableTabData({
  activeTab,
  connectedConnectionIds,
  setConnectingTabIds,
  markConnected,
  setActiveConnection,
}: UseTableTabDataParams) {
  const setTableStates = useTableTabStore((s) => s.setTableStates);
  const hasActiveTableState = useTableTabStore((s) =>
    Boolean(activeTab && s.tableStates[activeTab.id])
  );
  const lazyLoadingTabsRef = useRef<Set<string>>(new Set());
  const dataReqSeqRef = useRef<Map<string, number>>(new Map());
  const countReqSeqRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    let prevIds = new Set(useTabStore.getState().tabs.map((t) => t.id));
    return useTabStore.subscribe((state) => {
      const currentIds = new Set(state.tabs.map((t) => t.id));
      for (const id of prevIds) {
        if (!currentIds.has(id)) {
          dataReqSeqRef.current.delete(id);
          countReqSeqRef.current.delete(id);
          lazyLoadingTabsRef.current.delete(id);
          useTableTabStore.getState().removeTableState(id);
        }
      }
      prevIds = currentIds;
    });
  }, []);

  const loadTableData = useCallback(
    async (
      tab: Tab,
      page = 1,
      pageSize = 100,
      customFilter?: TableFilterState | null,
      customSort?: TableSortState | null
    ) => {
      const tabId = tab.id;
      const tableName = tab.tableName;
      if (!tableName || !isTabOpen(tabId)) return;

      const reqSeq = bumpSeq(dataReqSeqRef.current, tabId);
      bumpSeq(countReqSeqRef.current, tabId);
      lazyLoadingTabsRef.current.delete(tabId);
      const isStale = () => !isTabOpen(tabId) || dataReqSeqRef.current.get(tabId) !== reqSeq;

      const currentFilter = customFilter !== undefined ? customFilter : tab.filterState;
      const currentSort = customSort !== undefined ? customSort : tab.sortState;
      const currentConnections = useConnectionStore.getState().connections;
      const conn = currentConnections.find((c) => c.id === tab.connectionId);
      const driver = conn?.driver ?? 'postgres';

      let sqlFilter: string | undefined = undefined;
      if (currentFilter && currentFilter.enabled && currentFilter.conditions.length > 0) {
        const clause = buildSqlWhereClause(currentFilter.conditions, currentFilter.conjunction, driver);
        if (clause) {
          sqlFilter = clause;
        }
      }

      const sortRules = normalizeSortState(currentSort);
      const sortCol = sortRules[0]?.column;
      const sortDir = sortRules[0]?.direction;

      setTableStates((prev) => ({
        ...prev,
        [tabId]: {
          data: prev[tabId]?.data ?? null,
          loading: true,
          page,
          pageSize,
          totalRows: prev[tabId]?.totalRows ?? 0,
          error: null,
        },
      }));

      try {
        await dbApi.openSession(tab.connectionId, tabId, ...(tab.databaseName ? [tab.databaseName] : []));
        if (isStale()) return;
        const offset = (page - 1) * pageSize;
        const result =
          sortRules.length > 0
            ? await dbApi.fetchTableData(
                tabId,
                tableName,
                tab.schemaName,
                pageSize,
                offset,
                sqlFilter,
                sortCol,
                sortDir,
                sortRules
              )
            : sqlFilter
            ? await dbApi.fetchTableData(
                tabId,
                tableName,
                tab.schemaName,
                pageSize,
                offset,
                sqlFilter
              )
            : await dbApi.fetchTableData(
                tabId,
                tableName,
                tab.schemaName,
                pageSize,
                offset
              );
        if (isStale()) return;

        const rowCount = result.rows ? result.rows.length : 0;
        const isExactFromPage = rowCount < pageSize && (offset === 0 || rowCount > 0);
        const isApproxCount = !isExactFromPage && Boolean(result.is_approximate_count);
        const total = isExactFromPage
          ? offset + rowCount
          : isApproxCount
          ? Math.max(result.rows_affected ?? 0, offset + rowCount)
          : (result.rows_affected ?? rowCount);

        if (result.columns.length === 0) {
          try {
            const latestConnections = useConnectionStore.getState().connections;
            const latestConn = latestConnections.find((c) => c.id === tab.connectionId);
            const latestDriver = latestConn?.driver ?? 'postgres';
            const sql = getFetchColumnsSql(latestDriver, tableName, tab.schemaName);
            const structRes = await dbApi.executeQuery(tabId, sql);
            if (isStale()) return;
            const parsed = parseColumnsFromQueryResult(structRes, latestDriver);
            if (parsed.length > 0) {
              result.columns = parsed.map((p) => ({
                name: p.name,
                data_type: p.dataType,
                nullable: p.isNullable,
                is_primary_key: p.isPrimaryKey,
              }));
            }
          } catch (colErr) {
            console.warn('Failed to fallback columns in loadTableData:', colErr);
          }
        }
        if (isStale()) return;

        const fullTableName = tab.schemaName ? `${tab.schemaName}.${tableName}` : tableName;
        const orderSql =
          sortRules.length > 0
            ? ` ORDER BY ${sortRules.map((r) => `${r.column} ${r.direction || 'ASC'}`).join(', ')}`
            : '';
        const displaySql = `SELECT * FROM ${fullTableName}${sqlFilter ? ` WHERE ${sqlFilter}` : ''}${orderSql} LIMIT ${pageSize} OFFSET ${offset};`;

        useStatusStore.getState().setTabStatus(tabId, {
          lastQuery: displaySql,
          executionTimeMs: result.execution_time_ms,
          rowCount: total,
          statusMessage: null,
        });

        const detectedKeys = (result.columns ?? [])
          .filter((c) => c.is_primary_key)
          .map((c) => c.name);

        setTableStates((prev) => ({
          ...prev,
          [tabId]: {
            data: result,
            loading: false,
            page,
            pageSize,
            totalRows: total,
            error: null,
            isApproximateCount: isApproxCount,
            isCountingExact: false,
            paginationMode: prev[tabId]?.paginationMode ?? 'offset',
            keyColumns: detectedKeys.length > 0 ? detectedKeys : prev[tabId]?.keyColumns,
            hasMoreKeyset: Boolean(result.has_more),
            lazyAll: prev[tabId]?.lazyAll,
            hasMoreLazy: Boolean(result.has_more ?? result.rows.length >= pageSize),
            isLoadingMore: false,
            foreignKeys: prev[tabId]?.foreignKeys,
          },
        }));

        if (useTableTabStore.getState().tableStates[tabId]?.foreignKeys === undefined) {
          const fkSql = getFetchForeignKeysSql(driver, tableName, tab.schemaName);
          dbApi
            .executeQuery(tabId, fkSql)
            .then((fkRes) => {
              if (isStale()) return;
              const fks = parseForeignKeysFromQueryResult(fkRes, driver);
              setTableStates((prev) => {
                const cur = prev[tabId];
                if (!cur) return prev;
                return { ...prev, [tabId]: { ...cur, foreignKeys: fks } };
              });
            })
            .catch(() => {
              // Non-fatal: FK metadata is optional enhancement
            });
        }
      } catch (err: unknown) {
        if (isStale()) return;
        const msg = err instanceof Error ? err.message : String(err);
        const fullTableName = tab.schemaName ? `${tab.schemaName}.${tableName}` : tableName;
        useStatusStore.getState().setTabStatus(tabId, {
          lastQuery: `SELECT * FROM ${fullTableName};`,
          statusMessage: `Error: ${msg}`,
        });

        setTableStates((prev) => ({
          ...prev,
          [tabId]: {
            data: prev[tabId]?.data ?? null,
            loading: false,
            page,
            pageSize,
            totalRows: prev[tabId]?.totalRows ?? 0,
            error: msg,
          },
        }));
      }
    },
    [setTableStates]
  );

  const handleExactCount = useCallback(
    async (tab: Tab) => {
      const tabId = tab.id;
      const tableName = tab.tableName;
      if (!tableName || !isTabOpen(tabId)) return;

      const countSeq = bumpSeq(countReqSeqRef.current, tabId);
      const dataSeq = dataReqSeqRef.current.get(tabId);
      const isStale = () =>
        !isTabOpen(tabId) ||
        countReqSeqRef.current.get(tabId) !== countSeq ||
        dataReqSeqRef.current.get(tabId) !== dataSeq;

      const conn = useConnectionStore.getState().connections.find((c) => c.id === tab.connectionId);
      const driver = conn?.driver ?? 'postgres';
      let sqlFilter: string | undefined = undefined;
      if (tab.filterState && tab.filterState.enabled && tab.filterState.conditions.length > 0) {
        const clause = buildSqlWhereClause(tab.filterState.conditions, tab.filterState.conjunction, driver);
        if (clause) sqlFilter = clause;
      }

      setTableStates((prev) => {
        if (!prev[tabId]) return prev;
        return {
          ...prev,
          [tabId]: { ...prev[tabId], isCountingExact: true },
        };
      });

      try {
        await dbApi.openSession(tab.connectionId, tabId, ...(tab.databaseName ? [tab.databaseName] : []));
        if (isStale()) return;
        const exactCount = await dbApi.countTableRows(tabId, tableName, tab.schemaName, sqlFilter, driver);
        if (isStale()) return;
        useStatusStore.getState().setTabStatus(tabId, { rowCount: exactCount });
        setTableStates((prev) => {
          if (!prev[tabId]) return prev;
          return {
            ...prev,
            [tabId]: {
              ...prev[tabId],
              totalRows: exactCount,
              isApproximateCount: false,
              isCountingExact: false,
            },
          };
        });
      } catch {
        if (isStale()) return;
        setTableStates((prev) => {
          if (!prev[tabId]) return prev;
          return {
            ...prev,
            [tabId]: { ...prev[tabId], isCountingExact: false },
          };
        });
      }
    },
    [setTableStates]
  );

  const loadKeysetPage = useCallback(
    async (tab: Tab, nextPage: number, pageSize: number, direction: 'next' | 'prev') => {
      const state = useTableTabStore.getState().tableStates[tab.id];
      const tableName = tab.tableName;
      if (!tableName || !state?.keyColumns?.length) {
        return loadTableData(tab, nextPage, pageSize);
      }
      if (!isTabOpen(tab.id)) return;

      const reqSeq = bumpSeq(dataReqSeqRef.current, tab.id);
      lazyLoadingTabsRef.current.delete(tab.id);
      const isStale = () => !isTabOpen(tab.id) || dataReqSeqRef.current.get(tab.id) !== reqSeq;

      const conn = useConnectionStore.getState().connections.find((c) => c.id === tab.connectionId);
      const driver = conn?.driver ?? 'postgres';
      let sqlFilter: string | undefined = undefined;
      if (tab.filterState && tab.filterState.enabled && tab.filterState.conditions.length > 0) {
        const clause = buildSqlWhereClause(tab.filterState.conditions, tab.filterState.conjunction, driver);
        if (clause) sqlFilter = clause;
      }

      let cursorValues: CellValue[] | null = null;
      if (nextPage > 1 && state.data && state.data.rows.length > 0) {
        const refRow =
          direction === 'prev'
            ? state.data.rows[0]
            : state.data.rows[state.data.rows.length - 1];
        cursorValues = state.keyColumns.map((col) => {
          const idx = state.data!.columns.findIndex((c) => c.name === col);
          return idx >= 0 ? refRow[idx] : null;
        });
      }

      setTableStates((prev) => {
        if (!prev[tab.id]) return prev;
        return {
          ...prev,
          [tab.id]: { ...prev[tab.id], loading: true, error: null },
        };
      });

      try {
        await dbApi.openSession(tab.connectionId, tab.id, ...(tab.databaseName ? [tab.databaseName] : []));
        if (isStale()) return;
        const result = await dbApi.fetchTableDataKeyset(
          tab.id,
          tableName,
          tab.schemaName,
          pageSize,
          sqlFilter,
          state.keyColumns,
          cursorValues,
          direction,
          normalizeSortState(tab.sortState)[0]?.direction ?? 'ASC',
          driver
        );
        if (isStale()) return;
        setTableStates((prev) => {
          if (!prev[tab.id]) return prev;
          const prevCols = prev[tab.id]?.data?.columns;
          const mergedColumns = prevCols
            ? result.columns.map((c) => {
                const existing = prevCols.find((p) => p.name === c.name);
                return existing
                  ? {
                      ...c,
                      is_primary_key: c.is_primary_key ?? existing.is_primary_key,
                      is_auto_increment: c.is_auto_increment ?? existing.is_auto_increment,
                    }
                  : c;
              })
            : result.columns;
          return {
            ...prev,
            [tab.id]: {
              ...prev[tab.id],
              data: { ...result, columns: mergedColumns },
              loading: false,
              page: nextPage,
              pageSize,
              hasMoreKeyset: Boolean(result.has_more),
              hasMoreLazy: Boolean(result.has_more ?? result.rows.length >= pageSize),
              isLoadingMore: false,
              error: null,
            },
          };
        });
      } catch (err: unknown) {
        if (isStale()) return;
        const msg = err instanceof Error ? err.message : String(err);
        setTableStates((prev) => {
          if (!prev[tab.id]) return prev;
          return {
            ...prev,
            [tab.id]: { ...prev[tab.id], loading: false, error: msg },
          };
        });
      }
    },
    [loadTableData, setTableStates]
  );

  const loadMoreLazyRows = useCallback(
    async (tab: Tab) => {
      const state = useTableTabStore.getState().tableStates[tab.id];
      const tableName = tab.tableName;
      if (
        !isTabOpen(tab.id) ||
        !tableName ||
        !state?.lazyAll ||
        !state.hasMoreLazy ||
        state.isLoadingMore ||
        !state.data ||
        lazyLoadingTabsRef.current.has(tab.id)
      ) {
        return;
      }

      const reqSeq = bumpSeq(dataReqSeqRef.current, tab.id);
      const isStale = () => !isTabOpen(tab.id) || dataReqSeqRef.current.get(tab.id) !== reqSeq;

      lazyLoadingTabsRef.current.add(tab.id);
      setTableStates((prev) => {
        if (!prev[tab.id]) return prev;
        return {
          ...prev,
          [tab.id]: { ...prev[tab.id], isLoadingMore: true },
        };
      });

      const conn = useConnectionStore.getState().connections.find((c) => c.id === tab.connectionId);
      const driver = conn?.driver ?? 'postgres';
      let sqlFilter: string | undefined = undefined;
      if (tab.filterState && tab.filterState.enabled && tab.filterState.conditions.length > 0) {
        const clause = buildSqlWhereClause(tab.filterState.conditions, tab.filterState.conjunction, driver);
        if (clause) sqlFilter = clause;
      }

      const sortRules = normalizeSortState(tab.sortState);
      const sortCol = sortRules[0]?.column;
      const sortDir = sortRules[0]?.direction;

      try {
        await dbApi.openSession(
          tab.connectionId,
          tab.id,
          ...(tab.databaseName ? [tab.databaseName] : [])
        );
        if (isStale()) return;

        let result: QueryResult;
        if (state.keyColumns?.length && state.data.rows.length > 0) {
          const lastRow = state.data.rows[state.data.rows.length - 1];
          const cursorValues = state.keyColumns.map((col) => {
            const idx = state.data!.columns.findIndex((c) => c.name === col);
            return idx >= 0 ? lastRow[idx] : null;
          });
          result = await dbApi.fetchTableDataKeyset(
            tab.id,
            tableName,
            tab.schemaName,
            LAZY_ALL_CHUNK_SIZE,
            sqlFilter,
            state.keyColumns,
            cursorValues,
            'next',
            sortDir ?? 'ASC',
            driver
          );
        } else {
          result = await dbApi.fetchTableData(
            tab.id,
            tableName,
            tab.schemaName,
            LAZY_ALL_CHUNK_SIZE,
            state.data.rows.length,
            sqlFilter,
            sortCol,
            sortDir,
            sortRules
          );
        }
        if (isStale()) return;

        const hasMore = Boolean(result.has_more ?? result.rows.length >= LAZY_ALL_CHUNK_SIZE);
        setTableStates((prev) => {
          const current = prev[tab.id];
          if (!current?.data) return prev;
          return {
            ...prev,
            [tab.id]: {
              ...current,
              data: {
                ...current.data,
                rows: [...current.data.rows, ...result.rows],
                next_cursor: result.next_cursor,
                has_more: hasMore,
              },
              hasMoreLazy: hasMore,
              isLoadingMore: false,
            },
          };
        });
      } catch (err: unknown) {
        if (isStale()) return;
        const msg = err instanceof Error ? err.message : String(err);
        setTableStates((prev) => {
          if (!prev[tab.id]) return prev;
          return {
            ...prev,
            [tab.id]: { ...prev[tab.id], isLoadingMore: false, error: msg },
          };
        });
      } finally {
        if (dataReqSeqRef.current.get(tab.id) === reqSeq || !isTabOpen(tab.id)) {
          lazyLoadingTabsRef.current.delete(tab.id);
        }
      }
    },
    [setTableStates]
  );

  const handleToggleLazyAll = useCallback(
    (tab: Tab, enabled: boolean) => {
      const st = useTableTabStore.getState().tableStates[tab.id];
      setTableStates((prev) => ({
        ...prev,
        [tab.id]: {
          ...prev[tab.id],
          lazyAll: enabled,
          hasMoreLazy: enabled,
          isLoadingMore: false,
        },
      }));
      if (enabled) {
        if (st?.keyColumns?.length) {
          void loadKeysetPage(tab, 1, LAZY_ALL_CHUNK_SIZE, 'next');
        } else {
          void loadTableData(tab, 1, LAZY_ALL_CHUNK_SIZE);
        }
      } else {
        const normalSize = st?.pageSize && st.pageSize > 0 ? st.pageSize : 100;
        void loadTableData(tab, 1, normalSize);
      }
    },
    [loadKeysetPage, loadTableData, setTableStates]
  );

  useEffect(() => {
    if (activeTab && activeTab.type === 'table') {
      const isConnected = connectedConnectionIds.includes(activeTab.connectionId);
      const isLoaded = Boolean(activeTab.isLoaded);
      if (isConnected && isLoaded && !hasActiveTableState) {
        loadTableData(activeTab, 1, 100);
      }
    }
  }, [activeTab, hasActiveTableState, loadTableData, connectedConnectionIds]);

  const handleConnectTableTab = useCallback(
    async (tab: Tab) => {
      if (!isTabOpen(tab.id)) return;
      setConnectingTabIds((prev) => ({ ...prev, [tab.id]: true }));
      try {
        await dbApi.openSession(tab.connectionId, tab.id, ...(tab.databaseName ? [tab.databaseName] : []));
        if (!isTabOpen(tab.id)) return;
        markConnected(tab.connectionId);
        setActiveConnection(tab.connectionId);
        useTabStore.getState().updateTab(tab.id, { isLoaded: true });
        if (tab.type === 'table') {
          await loadTableData(tab, 1, 100);
        }
      } catch (err) {
        if (!isTabOpen(tab.id)) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`Failed to connect table tab ${tab.id}:`, err);
        toast.error(msg);
      } finally {
        setConnectingTabIds((prev) => {
          if (!(tab.id in prev)) return prev;
          if (!isTabOpen(tab.id)) {
            const next = { ...prev };
            delete next[tab.id];
            return next;
          }
          return { ...prev, [tab.id]: false };
        });
      }
    },
    [markConnected, setActiveConnection, loadTableData, setConnectingTabIds]
  );

  useEffect(() => {
    const handleRefreshActiveTab = () => {
      if (activeTab?.type === 'table') {
        const st = useTableTabStore.getState().tableStates[activeTab.id];
        const size = st?.pageSize ?? 100;
        const currentPage = st?.page ?? 1;
        if (st?.paginationMode === 'keyset') {
          loadKeysetPage(activeTab, currentPage, size, 'next');
        } else {
          loadTableData(activeTab, currentPage, size);
        }
      }
    };
    window.addEventListener('datacore:refresh-active-tab', handleRefreshActiveTab);
    return () => window.removeEventListener('datacore:refresh-active-tab', handleRefreshActiveTab);
  }, [activeTab, loadTableData, loadKeysetPage]);

  return {
    loadTableData,
    handleExactCount,
    loadKeysetPage,
    loadMoreLazyRows,
    handleToggleLazyAll,
    handleConnectTableTab,
  };
}
