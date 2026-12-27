// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { GridCellKind } from '@glideapps/glide-data-grid';
import { useTableTabMutations } from './useTableTabMutations';
import { useTableTabStore } from '../../stores/tableTabStore';
import { usePendingChangesStore, buildTableKey } from '../../stores/pendingChangesStore';
import { dbApi } from '../../api/db';
import { showConfirmDialog } from '../../utils/dialog';
import type { ConnectionConfig, Tab } from '../../types/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeQuery: vi.fn(),
  },
}));

vi.mock('../../utils/dialog', () => ({
  showConfirmDialog: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const mockConn: ConnectionConfig = {
  id: 'conn-1',
  name: 'Local PG',
  driver: 'postgres',
  host: 'localhost',
  port: 5432,
  database: 'app',
  user: 'postgres',
};

const mockTab: Tab = {
  id: 'tab-1',
  type: 'table',
  title: 'users',
  connectionId: 'conn-1',
  tableName: 'users',
  schemaName: 'public',
  autoCommit: true,
  queryContent: '',
};

function seedTableState() {
  useTableTabStore.setState({
    tableStates: {
      'tab-1': {
        data: {
          columns: [
            { name: 'id', data_type: 'integer', is_primary_key: true, nullable: false, is_auto_increment: true },
            { name: 'name', data_type: 'text', is_primary_key: false, nullable: false, is_auto_increment: false },
          ],
          rows: [
            [{ Int: 1 }, { Text: 'Alice' }],
            [{ Int: 2 }, { Text: 'Bob' }],
          ],
          execution_time_ms: 1,
        },
        loading: false,
        page: 1,
        pageSize: 100,
        totalRows: 2,
        error: null,
      },
    },
  });
}

describe('useTableTabMutations', () => {
  const setTableStatus = vi.fn();
  const setInsertModalState = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    seedTableState();
    const tableKey = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
      tabId: 'tab-1',
    });
    usePendingChangesStore.getState().discardChanges(tableKey);
    usePendingChangesStore.getState().setAutoCommitMode(tableKey, true);
  });

  it('commits a cell edit immediately in auto-commit mode and rolls back on error', async () => {
    vi.mocked(dbApi.executeQuery).mockResolvedValueOnce({ columns: [], rows: [], execution_time_ms: 1 });

    const { result } = renderHook(() =>
      useTableTabMutations({
        activeTab: mockTab,
        connections: [mockConn],
        setTableStatus,
        insertModalState: null,
        setInsertModalState,
      })
    );

    await act(async () => {
      await result.current.handleCellEdited([1, 0], {
        kind: GridCellKind.Text,
        data: 'Alice Updated',
        displayData: 'Alice Updated',
        allowOverlay: true,
      });
    });

    expect(dbApi.executeQuery).toHaveBeenCalledTimes(1);
    expect(setTableStatus).toHaveBeenCalledWith(
      'tab-1',
      expect.objectContaining({ type: 'success' })
    );

    // Now simulate an error on the next edit -> should rollback row value
    vi.mocked(dbApi.executeQuery).mockRejectedValueOnce(new Error('DB constraint'));
    await act(async () => {
      await result.current.handleCellEdited([1, 0], {
        kind: GridCellKind.Text,
        data: 'Broken',
        displayData: 'Broken',
        allowOverlay: true,
      });
    });

    const rowAfterRollback = useTableTabStore.getState().tableStates['tab-1']?.data?.rows[0];
    expect(rowAfterRollback?.[1]).toEqual({ Text: 'Alice Updated' });
    expect(setTableStatus).toHaveBeenLastCalledWith(
      'tab-1',
      expect.objectContaining({ type: 'error' })
    );
  });

  it('stages a cell edit without executing SQL when auto-commit is off', async () => {
    const tableKey = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
      tabId: 'tab-1',
    });
    usePendingChangesStore.getState().setAutoCommitMode(tableKey, false);

    const { result } = renderHook(() =>
      useTableTabMutations({
        activeTab: mockTab,
        connections: [mockConn],
        setTableStatus,
        insertModalState: null,
        setInsertModalState,
      })
    );

    await act(async () => {
      await result.current.handleCellEdited([1, 0], {
        kind: GridCellKind.Text,
        data: 'Staged Name',
        displayData: 'Staged Name',
        allowOverlay: true,
      });
    });

    expect(dbApi.executeQuery).not.toHaveBeenCalled();
    const pending = usePendingChangesStore.getState().tables[tableKey];
    expect(Object.keys(pending?.cellEdits || {}).length).toBe(1);
  });

  it('confirms row deletion via showConfirmDialog before executing DELETE', async () => {
    vi.mocked(showConfirmDialog).mockResolvedValueOnce(false);

    const { result } = renderHook(() =>
      useTableTabMutations({
        activeTab: mockTab,
        connections: [mockConn],
        setTableStatus,
        insertModalState: null,
        setInsertModalState,
      })
    );

    await act(async () => {
      await result.current.handleRowDelete(0);
    });
    expect(dbApi.executeQuery).not.toHaveBeenCalled();

    vi.mocked(showConfirmDialog).mockResolvedValueOnce(true);
    vi.mocked(dbApi.executeQuery).mockResolvedValueOnce({ columns: [], rows: [], execution_time_ms: 1 });

    await act(async () => {
      await result.current.handleRowDelete(0);
    });

    expect(dbApi.executeQuery).toHaveBeenCalledTimes(1);
    expect(useTableTabStore.getState().tableStates['tab-1']?.data?.rows).toHaveLength(1);
    expect(setTableStatus).toHaveBeenCalledWith(
      'tab-1',
      expect.objectContaining({ type: 'success' })
    );
  });

  it('commits staged changes in a transaction and clears pending store', async () => {
    const tableKey = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
      tabId: 'tab-1',
    });
    usePendingChangesStore.getState().setAutoCommitMode(tableKey, false);
    vi.mocked(dbApi.executeQuery).mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 });

    const { result } = renderHook(() =>
      useTableTabMutations({
        activeTab: mockTab,
        connections: [mockConn],
        setTableStatus,
        insertModalState: null,
        setInsertModalState,
      })
    );

    await act(async () => {
      await result.current.handleCellEdited([1, 0], {
        kind: GridCellKind.Text,
        data: 'Batch Name',
        displayData: 'Batch Name',
        allowOverlay: true,
      });
    });

    await act(async () => {
      await result.current.handleCommitChanges(tableKey);
    });

    expect(dbApi.executeQuery).toHaveBeenCalled();
    expect(usePendingChangesStore.getState().hasPendingChanges(tableKey)).toBe(false);
    expect(setTableStatus).toHaveBeenCalledWith(
      'tab-1',
      expect.objectContaining({ type: 'success' })
    );
  });
});
