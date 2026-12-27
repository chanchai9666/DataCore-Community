// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTabStore } from './tabStore';
import { dbApi } from '../api/db';
import type { Tab } from '../types/db';

vi.mock('../api/db', () => ({
  dbApi: {
    closeSession: vi.fn().mockResolvedValue(undefined),
    disconnectConnection: vi.fn().mockResolvedValue(0),
  },
}));

describe('tabStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTabStore.setState({ tabs: [], activeTabId: null });
  });

  it('should open a new tab and make it active', () => {
    const tab: Tab = {
      id: 'tab-1',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query 1',
      autoCommit: true,
      queryContent: 'SELECT 1;',
    };

    useTabStore.getState().openTab(tab);

    const state = useTabStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toEqual({ ...tab, isLoaded: true });
    expect(state.activeTabId).toBe('tab-1');
  });

  it('should switch active tab', () => {
    const tab1: Tab = {
      id: 'tab-1',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query 1',
      autoCommit: true,
      queryContent: 'SELECT 1;',
    };
    const tab2: Tab = {
      id: 'tab-2',
      connectionId: 'conn-1',
      type: 'table',
      title: 'users',
      autoCommit: true,
      queryContent: '',
      tableName: 'users',
    };

    useTabStore.getState().openTab(tab1);
    useTabStore.getState().openTab(tab2);

    expect(useTabStore.getState().activeTabId).toBe('tab-2');

    useTabStore.getState().setActiveTab('tab-1');
    expect(useTabStore.getState().activeTabId).toBe('tab-1');
  });

  it('should close tab and call dbApi.closeSession', async () => {
    const tab1: Tab = {
      id: 'tab-1',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query 1',
      autoCommit: true,
      queryContent: 'SELECT 1;',
    };
    const tab2: Tab = {
      id: 'tab-2',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query 2',
      autoCommit: true,
      queryContent: 'SELECT 2;',
    };

    useTabStore.getState().openTab(tab1);
    useTabStore.getState().openTab(tab2);

    await useTabStore.getState().closeTab('tab-2');

    expect(dbApi.closeSession).toHaveBeenCalledWith('tab-2');
    const state = useTabStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].id).toBe('tab-1');
    expect(state.activeTabId).toBe('tab-1');
  });

  it('should update queryContent and autoCommit', () => {
    const tab: Tab = {
      id: 'tab-1',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query 1',
      autoCommit: true,
      queryContent: 'SELECT 1;',
    };

    useTabStore.getState().openTab(tab);
    useTabStore.getState().setQueryContent('tab-1', 'SELECT * FROM users;');
    useTabStore.getState().setAutoCommit('tab-1', false);

    const state = useTabStore.getState();
    expect(state.tabs[0].queryContent).toBe('SELECT * FROM users;');
    expect(state.tabs[0].autoCommit).toBe(false);
  });

  it('should close all tabs and trigger disconnectConnection for a specific connectionId', async () => {
    vi.spyOn(dbApi, 'disconnectConnection').mockResolvedValue(2);

    const tab1: Tab = {
      id: 'tab-1',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query 1',
      autoCommit: true,
      queryContent: '',
    };
    const tab2: Tab = {
      id: 'tab-2',
      connectionId: 'conn-1',
      type: 'table',
      title: 'Table 1',
      autoCommit: true,
      queryContent: '',
    };
    const tab3: Tab = {
      id: 'tab-3',
      connectionId: 'conn-2',
      type: 'query',
      title: 'Query 3',
      autoCommit: true,
      queryContent: '',
    };

    useTabStore.getState().openTab(tab1);
    useTabStore.getState().openTab(tab2);
    useTabStore.getState().openTab(tab3);

    expect(useTabStore.getState().tabs).toHaveLength(3);

    await useTabStore.getState().closeTabsForConnection('conn-1');

    expect(dbApi.disconnectConnection).toHaveBeenCalledWith('conn-1');
    const state = useTabStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].id).toBe('tab-3');
    expect(state.activeTabId).toBe('tab-3');
  });

  it('does not write datacore_tabs synchronously to localStorage (handled by workspacePersistence)', () => {
    localStorage.removeItem('datacore_tabs');
    const tab: Tab = {
      id: 'tab-persist-1',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Persistent Query',
      autoCommit: true,
      queryContent: 'SELECT * FROM persistent_table;',
    };

    useTabStore.getState().openTab(tab);
    useTabStore.getState().setQueryContent('tab-persist-1', 'SELECT 2;');

    expect(localStorage.getItem('datacore_tabs')).toBeNull();
  });

  it('sets isLoaded true for opened table tab', () => {
    const tableTab: Tab = {
      id: 'tab-table-persist',
      connectionId: 'conn-1',
      type: 'table',
      title: 'Products',
      tableName: 'products',
      schemaName: 'public',
      autoCommit: true,
      queryContent: '',
    };

    useTabStore.getState().openTab(tableTab);
    expect(useTabStore.getState().tabs.find((t) => t.id === 'tab-table-persist')?.isLoaded).toBe(true);
  });

  it('sets isLoaded true for opened query tab', () => {
    const queryTab: Tab = {
      id: 'tab-query-loaded',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Query (GCP)',
      autoCommit: true,
      queryContent: 'SELECT 1;',
    };

    useTabStore.getState().openTab(queryTab);
    expect(useTabStore.getState().tabs.find((t) => t.id === 'tab-query-loaded')?.isLoaded).toBe(true);
  });

  it('does not overwrite tabs opened concurrently while closeTabs awaits closeSession (#293)', async () => {
    let resolveClose: () => void = () => {};
    vi.mocked(dbApi.closeSession).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveClose = resolve;
        })
    );

    const tab1: Tab = {
      id: 'tab-closing',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Closing',
      autoCommit: true,
      queryContent: 'SELECT 1;',
    };
    const tab2: Tab = {
      id: 'tab-new',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Opened While Closing',
      autoCommit: true,
      queryContent: 'SELECT 2;',
    };

    useTabStore.getState().openTab(tab1);
    const closePromise = useTabStore.getState().closeTab('tab-closing');

    // Open a new tab before closeSession settles
    useTabStore.getState().openTab(tab2);
    resolveClose();
    await closePromise;

    const state = useTabStore.getState();
    expect(state.tabs.map((t) => t.id)).toEqual(['tab-new']);
    expect(state.activeTabId).toBe('tab-new');
  });

  it('does not persist raw or redacted secrets to localStorage datacore_tabs', () => {
    localStorage.removeItem('datacore_tabs');
    const tab: Tab = {
      id: 'tab-secret-persist',
      connectionId: 'conn-1',
      type: 'query',
      title: 'Secret Query',
      autoCommit: true,
      queryContent: "CREATE USER bob IDENTIFIED BY 'TopSecret!2026'; PRAGMA key = 'VaultPass';",
    };

    useTabStore.getState().openTab(tab);
    expect(localStorage.getItem('datacore_tabs')).toBeNull();
  });

  describe('reorderTabs', () => {
    const makeTab = (id: string, pinned = false): Tab => ({
      id,
      connectionId: 'conn-1',
      type: 'query',
      title: `Tab ${id}`,
      autoCommit: true,
      queryContent: '',
      pinned,
    });

    it('reorders unpinned tabs before or after a target tab and preserves activeTabId', () => {
      useTabStore.setState({
        tabs: [makeTab('t1'), makeTab('t2'), makeTab('t3')],
        activeTabId: 't1',
      });

      useTabStore.getState().reorderTabs('t3', 't1', 'before');
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(['t3', 't1', 't2']);
      expect(useTabStore.getState().activeTabId).toBe('t1');

      useTabStore.getState().reorderTabs('t3', 't2', 'after');
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
    });

    it('reorders pinned tabs within the pinned group', () => {
      useTabStore.setState({
        tabs: [makeTab('p1', true), makeTab('p2', true), makeTab('u1', false)],
        activeTabId: 'p1',
      });

      useTabStore.getState().reorderTabs('p2', 'p1', 'before');
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(['p2', 'p1', 'u1']);
    });

    it('prevents unpinned tabs from moving into the pinned group and pinned tabs from moving into unpinned', () => {
      useTabStore.setState({
        tabs: [makeTab('p1', true), makeTab('p2', true), makeTab('u1', false), makeTab('u2', false)],
        activeTabId: 'u2',
      });

      // Unpinned u2 dragged before pinned p1 -> clamped to start of unpinned (after p2)
      useTabStore.getState().reorderTabs('u2', 'p1', 'before');
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(['p1', 'p2', 'u2', 'u1']);

      // Pinned p1 dragged after unpinned u1 -> clamped to end of pinned (after p2)
      useTabStore.getState().reorderTabs('p1', 'u1', 'after');
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(['p2', 'p1', 'u2', 'u1']);
    });
  });
});
