import { useRef } from 'react';
import { create } from 'zustand';
import type { Tab } from '../types/db';
import { dbApi } from '../api/db';
import { useStatusStore } from './statusStore';

function areTabsEqualIgnoringQueryContent(a: Tab[], b: Tab[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ta = a[i];
    const tb = b[i];
    if (ta === tb) continue;
    if (
      ta.id !== tb.id ||
      ta.connectionId !== tb.connectionId ||
      ta.type !== tb.type ||
      ta.title !== tb.title ||
      ta.autoCommit !== tb.autoCommit ||
      ta.schemaName !== tb.schemaName ||
      ta.tableName !== tb.tableName ||
      ta.viewMode !== tb.viewMode ||
      ta.savedQueryId !== tb.savedQueryId ||
      ta.autoRun !== tb.autoRun ||
      ta.filterState !== tb.filterState ||
      ta.sortState !== tb.sortState ||
      ta.columnWidths !== tb.columnWidths ||
      ta.isLoaded !== tb.isLoaded ||
      ta.pinned !== tb.pinned
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Selects the tabs list without triggering re-renders when only a tab's
 * `queryContent` changes during SQL editing.
 */
export function useTabsWithoutQueryContent(): Tab[] {
  const prevRef = useRef<Tab[] | null>(null);
  return useTabStore((s) => {
    if (prevRef.current && areTabsEqualIgnoringQueryContent(prevRef.current, s.tabs)) {
      return prevRef.current;
    }
    prevRef.current = s.tabs;
    return s.tabs;
  });
}

export interface TabStoreState {
  tabs: Tab[];
  activeTabId: string | null;
  openTab: (tab: Tab) => void;
  closeTab: (tabId: string) => Promise<void>;
  closeTabs: (tabIds: string[]) => Promise<void>;
  closeTabsForConnection: (connectionId: string) => Promise<void>;
  togglePinTab: (tabId: string) => void;
  reorderTabs: (sourceTabId: string, targetTabId: string, position?: 'before' | 'after') => void;
  setActiveTab: (tabId: string | null) => void;
  setAutoCommit: (tabId: string, autoCommit: boolean) => void;
  setQueryContent: (tabId: string, queryContent: string) => void;
  updateTab: (tabId: string, updates: Partial<Tab>) => void;
}

export const useTabStore = create<TabStoreState>()((set, get) => ({
      tabs: [],
      activeTabId: null,

      openTab: (tab: Tab) => {
        set((state) => {
          const existingIndex = state.tabs.findIndex((t) => t.id === tab.id);
          if (existingIndex >= 0) {
            return { activeTabId: tab.id };
          }
          const tabToOpen: Tab = { ...tab, isLoaded: tab.isLoaded ?? true };
          return {
            tabs: [...state.tabs, tabToOpen],
            activeTabId: tab.id,
          };
        });
        useStatusStore.getState().setActiveTabId(tab.id);
      },

      closeTab: async (tabId: string) => {
        await get().closeTabs([tabId]);
      },

      closeTabs: async (tabIds: string[]) => {
        if (tabIds.length === 0) return;
        const idSet = new Set(tabIds);
        let nextActiveId: string | null = null;

        // Apply state removal atomically BEFORE awaiting backend closeSession so concurrent
        // openTab/closeTab calls during IPC teardown can never be clobbered by stale snapshots.
        set((state) => {
          const remainingTabs = state.tabs.filter((t) => !idSet.has(t.id));
          nextActiveId = state.activeTabId;
          if (state.activeTabId && idSet.has(state.activeTabId)) {
            if (remainingTabs.length > 0) {
              const firstClosedIndex = state.tabs.findIndex((t) => idSet.has(t.id));
              const newIndex = Math.min(Math.max(0, firstClosedIndex), remainingTabs.length - 1);
              nextActiveId = remainingTabs[newIndex].id;
            } else {
              nextActiveId = null;
            }
          }
          return {
            tabs: remainingTabs,
            activeTabId: nextActiveId,
          };
        });

        for (const id of tabIds) {
          useStatusStore.getState().removeTabStatus(id);
        }
        useStatusStore.getState().setActiveTabId(nextActiveId);

        await Promise.allSettled(
          tabIds.map((id) =>
            dbApi.closeSession(id).catch((err) => {
              console.error(`Failed to close session for tab ${id}:`, err);
            })
          )
        );
      },

      togglePinTab: (tabId: string) => {
        set((state) => {
          const target = state.tabs.find((t) => t.id === tabId);
          if (!target) return state;
          const nextPinned = !target.pinned;
          const updated = { ...target, pinned: nextPinned };
          const others = state.tabs.filter((t) => t.id !== tabId);
          const pinnedOthers = others.filter((t) => t.pinned);
          const unpinnedOthers = others.filter((t) => !t.pinned);
          const nextTabs = [...pinnedOthers, updated, ...unpinnedOthers];
          return { tabs: nextTabs };
        });
      },

      reorderTabs: (sourceTabId: string, targetTabId: string, position: 'before' | 'after' = 'before') => {
        if (!sourceTabId || !targetTabId || sourceTabId === targetTabId) return;
        set((state) => {
          const sourceTab = state.tabs.find((t) => t.id === sourceTabId);
          const targetTab = state.tabs.find((t) => t.id === targetTabId);
          if (!sourceTab || !targetTab) return state;

          // Normalize remaining tabs so all pinned tabs precede unpinned tabs
          const remaining = state.tabs.filter((t) => t.id !== sourceTabId);
          const pinnedRemaining = remaining.filter((t) => Boolean(t.pinned));
          const unpinnedRemaining = remaining.filter((t) => !t.pinned);
          const normalized = [...pinnedRemaining, ...unpinnedRemaining];
          const pinnedCount = pinnedRemaining.length;

          const targetIndex = normalized.findIndex((t) => t.id === targetTabId);
          if (targetIndex < 0) return state;

          let insertIndex = position === 'after' ? targetIndex + 1 : targetIndex;
          if (sourceTab.pinned) {
            insertIndex = Math.max(0, Math.min(insertIndex, pinnedCount));
          } else {
            insertIndex = Math.max(pinnedCount, Math.min(insertIndex, normalized.length));
          }

          const nextTabs = [...normalized];
          nextTabs.splice(insertIndex, 0, sourceTab);
          return { tabs: nextTabs };
        });
      },

      closeTabsForConnection: async (connectionId: string) => {
        let closedIds: string[] = [];
        let nextActiveId: string | null = null;

        set((state) => {
          closedIds = state.tabs
            .filter((t) => t.connectionId === connectionId)
            .map((t) => t.id);
          const remainingTabs = state.tabs.filter((t) => t.connectionId !== connectionId);
          nextActiveId = state.activeTabId;
          if (state.activeTabId && !remainingTabs.some((t) => t.id === state.activeTabId)) {
            nextActiveId = remainingTabs.length > 0 ? remainingTabs[0].id : null;
          }
          return {
            tabs: remainingTabs,
            activeTabId: nextActiveId,
          };
        });

        for (const id of closedIds) {
          useStatusStore.getState().removeTabStatus(id);
        }
        useStatusStore.getState().setActiveTabId(nextActiveId);

        try {
          await dbApi.disconnectConnection(connectionId);
        } catch (err) {
          console.error(`Failed to disconnect sessions for connection ${connectionId}:`, err);
        }
      },

      setActiveTab: (tabId: string | null) => {
        set({ activeTabId: tabId });
        useStatusStore.getState().setActiveTabId(tabId);
      },

      setAutoCommit: (tabId: string, autoCommit: boolean) => {
        get().updateTab(tabId, { autoCommit });
      },

      setQueryContent: (tabId: string, queryContent: string) => {
        get().updateTab(tabId, { queryContent });
      },

      updateTab: (tabId: string, updates: Partial<Tab>) => {
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === tabId ? { ...tab, ...updates } : tab
          ),
        }));
      },
    })
);
