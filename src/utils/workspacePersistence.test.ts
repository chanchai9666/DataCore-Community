// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  saveWorkspaceDebounced,
  cancelPendingWorkspaceSave,
  restoreWorkspaceState,
  getCurrentWorkspaceSnapshot,
  clearWorkspaceFallbackStorage,
} from './workspacePersistence';
import { workspaceApi } from '../api/workspaceApi';
import { useTabStore } from '../stores/tabStore';
import { useConnectionStore } from '../stores/connectionStore';

vi.mock('../api/workspaceApi', () => ({
  workspaceApi: {
    getWorkspaceState: vi.fn(),
    saveWorkspaceState: vi.fn(),
    clearWorkspaceState: vi.fn(),
  },
}));

describe('workspacePersistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    localStorage.clear();
    useTabStore.setState({ tabs: [], activeTabId: null });
    useConnectionStore.setState({ connections: [], activeConnectionId: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('collects current workspace snapshot accurately', () => {
    localStorage.setItem('datacore-sidebar-width', '320');
    localStorage.setItem('datacore-sidebar-collapsed', 'true');
    useConnectionStore.setState({ activeConnectionId: 'conn-alpha' });
    useTabStore.setState({
      tabs: [{ id: 't1', title: 'Query 1', type: 'sql' } as any],
      activeTabId: 't1',
    });

    const snapshot = getCurrentWorkspaceSnapshot();
    expect(snapshot.activeConnectionId).toBe('conn-alpha');
    expect(snapshot.activeTabId).toBe('t1');
    expect(snapshot.sidebarWidth).toBe(320);
    expect(snapshot.sidebarCollapsed).toBe(true);
    expect(snapshot.tabs?.length).toBe(1);
  });

  it('debounces auto-save calls and triggers workspaceApi.saveWorkspaceState', async () => {
    useConnectionStore.setState({ activeConnectionId: 'conn-beta' });
    saveWorkspaceDebounced({ sidebarWidth: 350 });

    // Not yet called immediately
    expect(workspaceApi.saveWorkspaceState).not.toHaveBeenCalled();

    // Advance timer past debounce threshold
    vi.advanceTimersByTime(600);
    await vi.runAllTimersAsync();

    expect(workspaceApi.saveWorkspaceState).toHaveBeenCalledTimes(1);
    expect(workspaceApi.saveWorkspaceState).toHaveBeenCalledWith(
      expect.objectContaining({
        activeConnectionId: 'conn-beta',
        sidebarWidth: 350,
      })
    );
    expect(localStorage.getItem('datacore-sidebar-width')).toBe('350');
  });

  it('restores workspace state into stores and localStorage', async () => {
    const savedState = {
      activeConnectionId: 'conn-restored',
      tabs: [{ id: 'tab-sql-saved', title: 'Draft SQL', type: 'sql', queryContent: 'SELECT 1;' }],
      activeTabId: 'tab-sql-saved',
      sidebarWidth: 290,
      sidebarCollapsed: false,
      sqlEditorRatio: null,
      customSettings: null,
    };
    vi.mocked(workspaceApi.getWorkspaceState).mockResolvedValueOnce(savedState as any);

    const result = await restoreWorkspaceState();
    expect(result).toEqual(savedState);

    expect(useConnectionStore.getState().activeConnectionId).toBe('conn-restored');
    expect(useTabStore.getState().tabs.length).toBe(1);
    expect(useTabStore.getState().tabs[0].id).toBe('tab-sql-saved');
    expect(useTabStore.getState().activeTabId).toBe('tab-sql-saved');
    expect(localStorage.getItem('datacore-sidebar-width')).toBe('290');
    expect(localStorage.getItem('datacore-sidebar-collapsed')).toBe('false');
  });

  it('persists sanitized tabs to localStorage fallback and restores them when backend returns null', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 't-query',
          connectionId: 'c1',
          type: 'query',
          title: 'Query 1',
          autoCommit: true,
          queryContent: "CREATE USER bob IDENTIFIED BY 'super_secret'; SELECT 1;",
        },
        {
          id: 't-table',
          connectionId: 'c1',
          type: 'table',
          title: 'users',
          tableName: 'users',
          autoCommit: true,
          queryContent: '',
          isLoaded: true,
        },
      ],
      activeTabId: 't-query',
    });

    vi.mocked(workspaceApi.saveWorkspaceState).mockRejectedValueOnce(new Error('No backend'));
    saveWorkspaceDebounced();
    vi.advanceTimersByTime(600);
    await vi.runAllTimersAsync();

    // Reset stores to simulate cold restart
    useTabStore.setState({ tabs: [], activeTabId: null });
    vi.mocked(workspaceApi.getWorkspaceState).mockResolvedValueOnce(null);

    await restoreWorkspaceState();
    const restoredTabs = useTabStore.getState().tabs;
    expect(restoredTabs).toHaveLength(2);
    expect(restoredTabs[0].queryContent).not.toContain('super_secret');
    expect(restoredTabs[1].isLoaded).toBe(false);
    expect(useTabStore.getState().activeTabId).toBe('t-query');
  });

  it('clears localStorage fallback keys so tabs do not resurrect after wipe', async () => {
    localStorage.setItem(
      'datacore-workspace-tabs',
      JSON.stringify({ tabs: [{ id: 't1', title: 'Secret', type: 'query' }], activeTabId: 't1' })
    );
    localStorage.setItem('datacore-active-connection-id', 'conn-1');
    localStorage.setItem('datacore_tabs', JSON.stringify({ tabs: [{ id: 't2' }] }));

    clearWorkspaceFallbackStorage();

    expect(localStorage.getItem('datacore-workspace-tabs')).toBeNull();
    expect(localStorage.getItem('datacore-active-connection-id')).toBeNull();
    expect(localStorage.getItem('datacore_tabs')).toBeNull();

    vi.mocked(workspaceApi.getWorkspaceState).mockResolvedValueOnce(null);
    await restoreWorkspaceState();
    expect(useTabStore.getState().tabs).toEqual([]);
    expect(useConnectionStore.getState().activeConnectionId).toBeNull();
  });

  it('prevents pending debounced save from running after cancelPendingWorkspaceSave', async () => {
    useConnectionStore.setState({ activeConnectionId: 'conn-cancel' });
    saveWorkspaceDebounced({ sidebarWidth: 333 });

    cancelPendingWorkspaceSave();
    vi.advanceTimersByTime(600);
    await vi.runAllTimersAsync();

    expect(workspaceApi.saveWorkspaceState).not.toHaveBeenCalled();
  });

  it('only persists the latest snapshot when saveWorkspaceDebounced is called rapidly', async () => {
    useConnectionStore.setState({ activeConnectionId: 'conn-first' });
    saveWorkspaceDebounced({ sidebarWidth: 301 });
    vi.advanceTimersByTime(200);

    useConnectionStore.setState({ activeConnectionId: 'conn-second' });
    saveWorkspaceDebounced({ sidebarWidth: 399 });
    vi.advanceTimersByTime(600);
    await vi.runAllTimersAsync();

    expect(workspaceApi.saveWorkspaceState).toHaveBeenCalledTimes(1);
    expect(workspaceApi.saveWorkspaceState).toHaveBeenCalledWith(
      expect.objectContaining({
        activeConnectionId: 'conn-second',
        sidebarWidth: 399,
      })
    );
  });
});
