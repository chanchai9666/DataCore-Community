// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useQueryTabExecution, type QueryResultWithMeta } from './useQueryTabExecution';
import { useTabStore } from '../../stores/tabStore';
import { useStatusStore } from '../../stores/statusStore';
import { dbApi } from '../../api/db';
import type { ConnectionConfig, QueryResult, Tab } from '../../types/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    openSession: vi.fn().mockResolvedValue(undefined),
    executeQuery: vi.fn(),
  },
}));

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const connections: ConnectionConfig[] = [
  { id: 'conn-1', name: 'Local PG', driver: 'postgres', database: 'app' },
];

const makeQueryTab = (id: string): Tab => ({
  id,
  connectionId: 'conn-1',
  type: 'query',
  title: `Query ${id}`,
  autoCommit: true,
  queryContent: 'SELECT * FROM items',
});

describe('useQueryTabExecution async race & closed-tab guards (#14-FE)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(dbApi.openSession).mockResolvedValue(undefined);
    useTabStore.setState({ tabs: [], activeTabId: null });
    useStatusStore.getState().reset();
  });

  it('ignores stale load-more rows when a newer query result commits on the same tab', async () => {
    const tab = makeQueryTab('tab-q1');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });

    const countDef = deferred<QueryResult>();
    const loadMoreDef = deferred<QueryResult>();

    vi.mocked(dbApi.executeQuery).mockImplementation((_tabId, sql) =>
      sql.toUpperCase().includes('COUNT(') ? countDef.promise : loadMoreDef.promise
    );

    const { result } = renderHook(() => useQueryTabExecution(connections));

    const queryAResult: QueryResultWithMeta = {
      columns: [{ name: 'id', data_type: 'int', nullable: false }],
      rows: [[{ Integer: 1 }]],
      execution_time_ms: 5,
      __lazyMeta: { baseSql: 'SELECT id FROM a', chunkSize: 1, hasMore: true },
    };

    act(() => {
      result.current.handleQueryResult(tab, queryAResult);
    });

    // Kick off lazy load-more for Query A and let it reach executeQuery
    let loadMorePromise!: Promise<void>;
    await act(async () => {
      loadMorePromise = result.current.handleLoadMoreQueryRows(tab);
      await Promise.resolve();
    });

    // While Query A's load-more is still in flight, Query B completes
    const queryBResult: QueryResult = {
      columns: [{ name: 'name', data_type: 'text', nullable: false }],
      rows: [[{ Text: 'fresh-b' }]],
      execution_time_ms: 3,
    };

    act(() => {
      result.current.handleQueryResult(tab, queryBResult);
    });

    // Now Query A's slow load-more resolves with stale rows
    await act(async () => {
      loadMoreDef.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 2 }]],
        execution_time_ms: 50,
      });
      countDef.resolve({
        columns: [{ name: 'cnt', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 999 }]],
        execution_time_ms: 50,
      });
      await loadMorePromise;
    });

    // Query B's rows must NOT have Query A's rows appended, and Query A's lazy state must NOT reappear
    expect(result.current.queryResults[tab.id]).toEqual(queryBResult);
    expect(result.current.queryLazyStates[tab.id]).toBeUndefined();
  });

  it('ignores slower earlier background exact count after a newer query count resolves', async () => {
    const tab = makeQueryTab('tab-q2');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });

    const slowCountA = deferred<QueryResult>();
    const fastCountB = deferred<QueryResult>();

    vi.mocked(dbApi.executeQuery).mockImplementation((_tabId, sql) =>
      sql.includes('old_tbl') ? slowCountA.promise : fastCountB.promise
    );

    const { result } = renderHook(() => useQueryTabExecution(connections));

    const resA: QueryResultWithMeta = {
      columns: [{ name: 'id', data_type: 'int', nullable: false }],
      rows: [[{ Integer: 1 }]],
      execution_time_ms: 4,
      __countMeta: { baseSql: 'SELECT id FROM old_tbl' },
    };
    const resB: QueryResultWithMeta = {
      columns: [{ name: 'id', data_type: 'int', nullable: false }],
      rows: [[{ Integer: 10 }]],
      execution_time_ms: 4,
      __countMeta: { baseSql: 'SELECT id FROM new_tbl' },
    };

    await act(async () => {
      result.current.handleQueryResult(tab, resA);
      await Promise.resolve();
    });
    await act(async () => {
      result.current.handleQueryResult(tab, resB);
      await Promise.resolve();
    });

    // Newer count resolves first with 42
    await act(async () => {
      fastCountB.resolve({
        columns: [{ name: 'c', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 42 }]],
        execution_time_ms: 2,
      });
      await Promise.resolve();
    });

    expect(result.current.queryLazyStates[tab.id]?.totalCount).toBe(42);

    // Older count resolves late with 9999 — must NOT clobber 42
    await act(async () => {
      slowCountA.resolve({
        columns: [{ name: 'c', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 9999 }]],
        execution_time_ms: 200,
      });
      await Promise.resolve();
    });

    expect(result.current.queryLazyStates[tab.id]?.totalCount).toBe(42);
  });

  it('does not re-insert query results or lazy state after tab is closed', async () => {
    const tab = makeQueryTab('tab-closed');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });

    const countDef = deferred<QueryResult>();
    const loadMoreDef = deferred<QueryResult>();
    vi.mocked(dbApi.executeQuery).mockImplementation((_tabId, sql) =>
      sql.toUpperCase().includes('COUNT(') ? countDef.promise : loadMoreDef.promise
    );

    const { result } = renderHook(() => useQueryTabExecution(connections));

    const resA: QueryResultWithMeta = {
      columns: [{ name: 'id', data_type: 'int', nullable: false }],
      rows: [[{ Integer: 1 }]],
      execution_time_ms: 2,
      __lazyMeta: { baseSql: 'SELECT id FROM items', chunkSize: 1, hasMore: true },
    };

    await act(async () => {
      result.current.handleQueryResult(tab, resA);
      await Promise.resolve();
    });

    let loadMorePromise!: Promise<void>;
    await act(async () => {
      loadMorePromise = result.current.handleLoadMoreQueryRows(tab);
      await Promise.resolve();
    });

    // Close the tab before async operations settle
    act(() => {
      useTabStore.setState({ tabs: [], activeTabId: null });
    });

    await act(async () => {
      countDef.resolve({
        columns: [{ name: 'c', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 100 }]],
        execution_time_ms: 10,
      });
      loadMoreDef.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 2 }]],
        execution_time_ms: 10,
      });
      await loadMorePromise;
    });

    // Also simulate a main query resolving after the tab already closed
    act(() => {
      result.current.handleQueryResult(tab, {
        columns: [{ name: 'id', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 3 }]],
        execution_time_ms: 5,
      });
    });

    expect(result.current.queryResults[tab.id]).toBeUndefined();
    expect(result.current.queryLazyStates[tab.id]).toBeUndefined();
    expect(result.current.queryMultiResults[tab.id]).toBeUndefined();
  });
});
