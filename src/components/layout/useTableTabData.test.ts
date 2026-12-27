// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTableTabData } from './useTableTabData';
import { useTabStore } from '../../stores/tabStore';
import { useTableTabStore } from '../../stores/tableTabStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useStatusStore } from '../../stores/statusStore';
import { dbApi } from '../../api/db';
import type { QueryResult, Tab } from '../../types/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    openSession: vi.fn().mockResolvedValue(undefined),
    fetchTableData: vi.fn(),
    fetchTableDataKeyset: vi.fn(),
    countTableRows: vi.fn(),
    executeQuery: vi.fn().mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 }),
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

const makeTableTab = (id: string, tableName = 'users'): Tab => ({
  id,
  connectionId: 'conn-1',
  type: 'table',
  title: tableName,
  tableName,
  autoCommit: true,
  queryContent: '',
  isLoaded: true,
});

describe('useTableTabData async race & closed-tab guards (#14-FE)', () => {
  const setConnectingTabIds = vi.fn();
  const markConnected = vi.fn();
  const setActiveConnection = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(dbApi.openSession).mockResolvedValue(undefined);
    vi.mocked(dbApi.executeQuery).mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 });
    useConnectionStore.setState({
      connections: [{ id: 'conn-1', name: 'PG', driver: 'postgres', database: 'app' }],
      activeConnectionId: 'conn-1',
      connectedConnectionIds: ['conn-1'],
    });
    useTabStore.setState({ tabs: [], activeTabId: null });
    useTableTabStore.getState().clearAll();
    useStatusStore.getState().reset();
  });

  it('prevents an older slower loadTableData call from overwriting a newer page/filter result', async () => {
    const tab = makeTableTab('tab-t1');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });

    const req1 = deferred<QueryResult>();
    const req2 = deferred<QueryResult>();
    vi.mocked(dbApi.fetchTableData).mockImplementation((_tabId, _table, _schema, _limit, offset) =>
      offset === 0 ? req1.promise : req2.promise
    );

    const { result } = renderHook(() =>
      useTableTabData({
        activeTab: null,
        connectedConnectionIds: ['conn-1'],
        setConnectingTabIds,
        markConnected,
        setActiveConnection,
      })
    );

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    await act(async () => {
      p1 = result.current.loadTableData(tab, 1, 100);
      await Promise.resolve();
      p2 = result.current.loadTableData(tab, 2, 100);
      await Promise.resolve();
    });

    // Newer request (page 2) finishes first
    await act(async () => {
      req2.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false, is_primary_key: true }],
        rows: [[{ Integer: 200 }]],
        rows_affected: 201,
        execution_time_ms: 5,
      });
      await p2;
    });

    expect(useTableTabStore.getState().tableStates[tab.id]?.page).toBe(2);
    expect(useTableTabStore.getState().tableStates[tab.id]?.data?.rows).toEqual([[{ Integer: 200 }]]);

    // Older request (page 1) finishes late — MUST be ignored
    await act(async () => {
      req1.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false, is_primary_key: true }],
        rows: [[{ Integer: 1 }]],
        rows_affected: 201,
        execution_time_ms: 90,
      });
      await p1;
    });

    expect(useTableTabStore.getState().tableStates[tab.id]?.page).toBe(2);
    expect(useTableTabStore.getState().tableStates[tab.id]?.data?.rows).toEqual([[{ Integer: 200 }]]);
  });

  it('prevents a stale loadMoreLazyRows chunk from appending onto freshly refreshed table rows', async () => {
    const tab = makeTableTab('tab-t2');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });
    useTableTabStore.getState().setTableStates({
      [tab.id]: {
        data: {
          columns: [{ name: 'id', data_type: 'int', nullable: false }],
          rows: [[{ Integer: 1 }]],
          execution_time_ms: 2,
        },
        loading: false,
        page: 1,
        pageSize: 500,
        totalRows: 1000,
        error: null,
        lazyAll: true,
        hasMoreLazy: true,
        isLoadingMore: false,
      },
    });

    const staleChunk = deferred<QueryResult>();
    const freshReload = deferred<QueryResult>();
    vi.mocked(dbApi.fetchTableData).mockImplementation((_tabId, _table, _schema, _limit, offset) =>
      (offset ?? 0) > 0 ? staleChunk.promise : freshReload.promise
    );

    const { result } = renderHook(() =>
      useTableTabData({
        activeTab: null,
        connectedConnectionIds: ['conn-1'],
        setConnectingTabIds,
        markConnected,
        setActiveConnection,
      })
    );

    let lazyPromise!: Promise<void>;
    let reloadPromise!: Promise<void>;
    await act(async () => {
      lazyPromise = result.current.loadMoreLazyRows(tab);
      await Promise.resolve();
      reloadPromise = result.current.loadTableData(tab, 1, 100);
      await Promise.resolve();
    });

    await act(async () => {
      freshReload.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 99 }]],
        rows_affected: 1,
        execution_time_ms: 3,
      });
      await reloadPromise;
    });

    // Stale lazy chunk resolves late — must NOT append row 2 onto row 99
    await act(async () => {
      staleChunk.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 2 }]],
        execution_time_ms: 50,
      });
      await lazyPromise;
    });

    expect(useTableTabStore.getState().tableStates[tab.id]?.data?.rows).toEqual([[{ Integer: 99 }]]);
  });

  it('prevents a stale exact count from overwriting totalRows after a new filter reload', async () => {
    const tab = makeTableTab('tab-t3');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });
    useTableTabStore.getState().setTableStates({
      [tab.id]: {
        data: { columns: [{ name: 'id', data_type: 'int', nullable: false }], rows: [], execution_time_ms: 1 },
        loading: false,
        page: 1,
        pageSize: 100,
        totalRows: 500,
        error: null,
        isApproximateCount: true,
      },
    });

    const staleCount = deferred<number>();
    vi.mocked(dbApi.countTableRows).mockImplementation(() => staleCount.promise);
    vi.mocked(dbApi.fetchTableData).mockResolvedValue({
      columns: [{ name: 'id', data_type: 'int', nullable: false }],
      rows: [[{ Integer: 1 }]],
      rows_affected: 1,
      execution_time_ms: 2,
    });

    const { result } = renderHook(() =>
      useTableTabData({
        activeTab: null,
        connectedConnectionIds: ['conn-1'],
        setConnectingTabIds,
        markConnected,
        setActiveConnection,
      })
    );

    let countPromise!: Promise<void>;
    let reloadPromise!: Promise<void>;
    await act(async () => {
      countPromise = result.current.handleExactCount(tab);
      await Promise.resolve();
      reloadPromise = result.current.loadTableData(tab, 1, 100);
      await Promise.resolve();
    });

    await act(async () => {
      await reloadPromise;
    });
    expect(useTableTabStore.getState().tableStates[tab.id]?.totalRows).toBe(1);

    await act(async () => {
      staleCount.resolve(99999);
      await countPromise;
    });

    expect(useTableTabStore.getState().tableStates[tab.id]?.totalRows).toBe(1);
  });

  it('does not re-insert table state when an in-flight fetch settles after tab close', async () => {
    const tab = makeTableTab('tab-closed-table');
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id });

    const pendingFetch = deferred<QueryResult>();
    vi.mocked(dbApi.fetchTableData).mockImplementation(() => pendingFetch.promise);

    const { result } = renderHook(() =>
      useTableTabData({
        activeTab: null,
        connectedConnectionIds: ['conn-1'],
        setConnectingTabIds,
        markConnected,
        setActiveConnection,
      })
    );

    let fetchPromise!: Promise<void>;
    await act(async () => {
      fetchPromise = result.current.loadTableData(tab, 1, 100);
      await Promise.resolve();
    });

    // Close the tab while fetch is still pending
    act(() => {
      useTabStore.setState({ tabs: [], activeTabId: null });
    });

    await act(async () => {
      pendingFetch.resolve({
        columns: [{ name: 'id', data_type: 'int', nullable: false }],
        rows: [[{ Integer: 77 }]],
        rows_affected: 1,
        execution_time_ms: 20,
      });
      await fetchPromise;
    });

    expect(useTableTabStore.getState().tableStates[tab.id]).toBeUndefined();
  });
});
