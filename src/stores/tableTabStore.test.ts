import { describe, it, expect, beforeEach } from 'vitest';
import { useTableTabStore } from './tableTabStore';
import type { TableTabState } from '../components/layout/useTableTabData';

const makeState = (page = 1): TableTabState => ({
  data: { columns: [], rows: [], execution_time_ms: 5 },
  loading: false,
  page,
  pageSize: 100,
  totalRows: 0,
  error: null,
});

describe('tableTabStore', () => {
  beforeEach(() => {
    useTableTabStore.getState().clearAll();
  });

  it('updates tableStates via functional updater and isolates tabs', () => {
    useTableTabStore.getState().setTableStates((prev) => ({
      ...prev,
      'tab-1': makeState(1),
    }));
    useTableTabStore.getState().setTableStates((prev) => ({
      ...prev,
      'tab-2': makeState(2),
    }));

    expect(useTableTabStore.getState().tableStates['tab-1']?.page).toBe(1);
    expect(useTableTabStore.getState().tableStates['tab-2']?.page).toBe(2);

    useTableTabStore.getState().removeTableState('tab-1');
    expect(useTableTabStore.getState().tableStates['tab-1']).toBeUndefined();
    expect(useTableTabStore.getState().tableStates['tab-2']?.page).toBe(2);
  });

  it('sets and clears tableStatusMessages per tab', () => {
    useTableTabStore.getState().setTableStatusMessage('tab-1', {
      type: 'success',
      text: 'Saved',
    });
    expect(useTableTabStore.getState().tableStatusMessages['tab-1']?.text).toBe('Saved');

    useTableTabStore.getState().setTableStatusMessage('tab-1', null);
    expect(useTableTabStore.getState().tableStatusMessages['tab-1']).toBeUndefined();
  });
});
