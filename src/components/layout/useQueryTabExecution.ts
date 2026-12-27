import { useState, useRef, useCallback, useEffect } from 'react';
import { dbApi } from '../../api/db';
import { useStatusStore } from '../../stores/statusStore';
import { useTabStore } from '../../stores/tabStore';
import { extractCellValue } from '../grid/gridUtils';
import { applyQueryPagination, buildQueryCountSql } from '../../utils/sqlLimitHelper';
import type { ConnectionConfig, QueryResult, Tab } from '../../types/db';

export type QueryResultWithMeta = QueryResult & {
  statement?: string;
  __lazyMeta?: { baseSql: string; chunkSize: number; hasMore: boolean };
  __countMeta?: { baseSql: string };
};

export interface QueryLazyState {
  isLazy: boolean;
  baseSql: string;
  chunkSize: number;
  hasMore: boolean;
  isLoadingMore: boolean;
  totalCount?: number;
  isCountingExact?: boolean;
}

function bumpSeq(map: Map<string, number>, tabId: string): number {
  const next = (map.get(tabId) ?? 0) + 1;
  map.set(tabId, next);
  return next;
}

function isTabOpen(tabId: string): boolean {
  return useTabStore.getState().tabs.some((t) => t.id === tabId);
}

export function useQueryTabExecution(connections: ConnectionConfig[]) {
  const [queryResults, setQueryResults] = useState<Record<string, QueryResult>>({});
  const [queryMultiResults, setQueryMultiResults] = useState<Record<string, QueryResult[]>>({});
  const [activeResultSubtab, setActiveResultSubtab] = useState<Record<string, number | 'messages'>>({});
  const [queryLazyStates, setQueryLazyStates] = useState<Record<string, QueryLazyState>>({});
  const [runningQueryTabs, setRunningQueryTabs] = useState<Record<string, boolean>>({});
  const queryLazyLoadingRef = useRef<Set<string>>(new Set());
  const queryEpochRef = useRef<Map<string, number>>(new Map());
  const countSeqRef = useRef<Map<string, number>>(new Map());
  const loadMoreSeqRef = useRef<Map<string, number>>(new Map());
  const tabs = useTabStore((s) => s.tabs);
  const prevTabIdsRef = useRef<Set<string>>(new Set(tabs.map((t) => t.id)));

  useEffect(() => {
    const currentIds = new Set(tabs.map((t) => t.id));
    const closedIds: string[] = [];
    for (const id of prevTabIdsRef.current) {
      if (!currentIds.has(id)) {
        closedIds.push(id);
      }
    }
    prevTabIdsRef.current = currentIds;
    if (closedIds.length === 0) return;

    const pruneClosed = <T,>(prev: Record<string, T>): Record<string, T> => {
      let changed = false;
      const next = { ...prev };
      for (const id of closedIds) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    };

    setQueryResults(pruneClosed);
    setQueryMultiResults(pruneClosed);
    setActiveResultSubtab(pruneClosed);
    setQueryLazyStates(pruneClosed);
    setRunningQueryTabs(pruneClosed);
    for (const id of closedIds) {
      queryLazyLoadingRef.current.delete(id);
      queryEpochRef.current.delete(id);
      countSeqRef.current.delete(id);
      loadMoreSeqRef.current.delete(id);
    }
  }, [tabs]);

  const handleQueryRunningChange = useCallback((tabId: string, isRunning: boolean) => {
    if (isRunning) {
      if (!isTabOpen(tabId)) return;
      bumpSeq(queryEpochRef.current, tabId);
      bumpSeq(countSeqRef.current, tabId);
      bumpSeq(loadMoreSeqRef.current, tabId);
      queryLazyLoadingRef.current.delete(tabId);
    }
    setRunningQueryTabs((prev) => {
      if (Boolean(prev[tabId]) === isRunning) return prev;
      if (!isRunning) {
        const next = { ...prev };
        delete next[tabId];
        return next;
      }
      return { ...prev, [tabId]: true };
    });
  }, []);

  const runQueryCountInBackground = useCallback(
    async (tabId: string, connectionId: string, databaseName: string | undefined, baseSql: string) => {
      const conn = connections.find((c) => c.id === connectionId);
      const countSql = buildQueryCountSql(baseSql, conn?.driver);
      if (!countSql || !isTabOpen(tabId)) return;

      const myEpoch = queryEpochRef.current.get(tabId) ?? 0;
      const myCountSeq = bumpSeq(countSeqRef.current, tabId);
      const isStale = () =>
        !isTabOpen(tabId) ||
        (queryEpochRef.current.get(tabId) ?? 0) !== myEpoch ||
        countSeqRef.current.get(tabId) !== myCountSeq;

      setQueryLazyStates((prev) => {
        if (!prev[tabId]) return prev;
        return {
          ...prev,
          [tabId]: { ...prev[tabId], isCountingExact: true },
        };
      });

      try {
        await dbApi.openSession(connectionId, tabId, ...(databaseName ? [databaseName] : []));
        if (isStale()) return;
        const res = await dbApi.executeQuery(tabId, countSql);
        if (isStale()) return;
        const rawVal = res.rows?.[0]?.[0];
        const extracted = rawVal !== undefined ? extractCellValue(rawVal).rawValue : null;
        const parsed = extracted !== null && extracted !== undefined ? Number(extracted) : NaN;
        const totalCount = Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
        setQueryLazyStates((prev) => {
          if (!prev[tabId]) return prev;
          return {
            ...prev,
            [tabId]: { ...prev[tabId], totalCount, isCountingExact: false },
          };
        });
      } catch (err) {
        if (isStale()) return;
        console.warn('Background exact count failed:', err);
        setQueryLazyStates((prev) => {
          if (!prev[tabId]) return prev;
          return {
            ...prev,
            [tabId]: { ...prev[tabId], isCountingExact: false },
          };
        });
      }
    },
    [connections]
  );

  const handleLoadMoreQueryRows = useCallback(
    async (tab: Tab) => {
      const lazy = queryLazyStates[tab.id];
      const currentResult = queryResults[tab.id];
      if (
        !isTabOpen(tab.id) ||
        !lazy ||
        !lazy.hasMore ||
        lazy.isLoadingMore ||
        !currentResult ||
        queryLazyLoadingRef.current.has(tab.id)
      ) {
        return;
      }

      const conn = connections.find((c) => c.id === tab.connectionId);
      const driver = conn?.driver;
      const { modifiedSql, isPaginated } = applyQueryPagination(
        lazy.baseSql,
        lazy.chunkSize,
        currentResult.rows.length,
        driver
      );
      if (!isPaginated) return;

      const myEpoch = queryEpochRef.current.get(tab.id) ?? 0;
      const myLoadSeq = bumpSeq(loadMoreSeqRef.current, tab.id);
      const isStale = () =>
        !isTabOpen(tab.id) ||
        (queryEpochRef.current.get(tab.id) ?? 0) !== myEpoch ||
        loadMoreSeqRef.current.get(tab.id) !== myLoadSeq;

      queryLazyLoadingRef.current.add(tab.id);
      setQueryLazyStates((prev) => {
        if (!prev[tab.id]) return prev;
        return {
          ...prev,
          [tab.id]: { ...prev[tab.id], isLoadingMore: true },
        };
      });

      try {
        await dbApi.openSession(tab.connectionId, tab.id, ...(tab.databaseName ? [tab.databaseName] : []));
        if (isStale()) return;
        const nextRes = await dbApi.executeQuery(tab.id, modifiedSql);
        if (isStale()) return;
        const rawRows = nextRes.rows || [];
        const hasMore = rawRows.length > lazy.chunkSize;
        const rowsToAppend = hasMore ? rawRows.slice(0, lazy.chunkSize) : rawRows;

        setQueryResults((prev) => {
          const cur = prev[tab.id];
          if (!cur) return prev;
          const totalLoaded = cur.rows.length + rowsToAppend.length;
          useStatusStore.getState().setTabStatus(tab.id, {
            rowCount: totalLoaded,
            statusMessage: `Lazy Load: ${totalLoaded.toLocaleString()}${hasMore ? '+' : ''} rows`,
          });
          return {
            ...prev,
            [tab.id]: {
              ...cur,
              rows: [...cur.rows, ...rowsToAppend],
            },
          };
        });
        setQueryLazyStates((prev) => {
          if (!prev[tab.id]) return prev;
          return {
            ...prev,
            [tab.id]: { ...prev[tab.id], hasMore, isLoadingMore: false },
          };
        });
      } catch (err) {
        if (isStale()) return;
        console.warn('Failed to load next query chunk:', err);
        setQueryLazyStates((prev) => {
          if (!prev[tab.id]) return prev;
          return {
            ...prev,
            [tab.id]: { ...prev[tab.id], isLoadingMore: false },
          };
        });
      } finally {
        if (loadMoreSeqRef.current.get(tab.id) === myLoadSeq || !isTabOpen(tab.id)) {
          queryLazyLoadingRef.current.delete(tab.id);
        }
      }
    },
    [queryLazyStates, queryResults, connections]
  );

  const handleExactCountQuery = useCallback(
    async (tab: Tab) => {
      const lazy = queryLazyStates[tab.id];
      if (!lazy || lazy.isCountingExact) return;
      await runQueryCountInBackground(tab.id, tab.connectionId, tab.databaseName, lazy.baseSql);
    },
    [queryLazyStates, runQueryCountInBackground]
  );

  const handleQueryResult = useCallback(
    (activeTab: Tab, result: QueryResult, multiResults?: QueryResult[], resultTabId?: string) => {
      const targetTabId = resultTabId ?? activeTab.id;
      if (!isTabOpen(targetTabId)) return;
      bumpSeq(queryEpochRef.current, targetTabId);
      bumpSeq(countSeqRef.current, targetTabId);
      bumpSeq(loadMoreSeqRef.current, targetTabId);
      queryLazyLoadingRef.current.delete(targetTabId);

      setQueryResults((prev) => ({
        ...prev,
        [targetTabId]: result,
      }));
      const typedResult = result as QueryResultWithMeta;
      const lazyMeta = typedResult.__lazyMeta;
      const countMeta = typedResult.__countMeta;
      if (lazyMeta && (!multiResults || multiResults.length <= 1)) {
        setQueryLazyStates((prev) => ({
          ...prev,
          [targetTabId]: {
            isLazy: true,
            baseSql: lazyMeta.baseSql,
            chunkSize: lazyMeta.chunkSize,
            hasMore: lazyMeta.hasMore,
            isLoadingMore: false,
          },
        }));
        if (lazyMeta.hasMore) {
          void runQueryCountInBackground(
            targetTabId,
            activeTab.connectionId,
            activeTab.databaseName,
            lazyMeta.baseSql
          );
        }
      } else if (countMeta && (!multiResults || multiResults.length <= 1)) {
        setQueryLazyStates((prev) => ({
          ...prev,
          [targetTabId]: {
            isLazy: false,
            baseSql: countMeta.baseSql,
            chunkSize: 0,
            hasMore: false,
            isLoadingMore: false,
          },
        }));
        void runQueryCountInBackground(
          targetTabId,
          activeTab.connectionId,
          activeTab.databaseName,
          countMeta.baseSql
        );
      } else {
        setQueryLazyStates((prev) => {
          if (!(targetTabId in prev)) return prev;
          const next = { ...prev };
          delete next[targetTabId];
          return next;
        });
      }
      if (multiResults && multiResults.length > 1) {
        setQueryMultiResults((prev) => ({
          ...prev,
          [targetTabId]: multiResults,
        }));
        setActiveResultSubtab((prev) => ({
          ...prev,
          [targetTabId]: 0,
        }));
      } else {
        setQueryMultiResults((prev) => {
          const next = { ...prev };
          delete next[targetTabId];
          return next;
        });
      }
    },
    [runQueryCountInBackground]
  );

  return {
    queryResults,
    queryMultiResults,
    activeResultSubtab,
    setActiveResultSubtab,
    queryLazyStates,
    runningQueryTabs,
    handleLoadMoreQueryRows,
    handleExactCountQuery,
    handleQueryResult,
    handleQueryRunningChange,
  };
}
