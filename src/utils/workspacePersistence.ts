import { workspaceApi } from '../api/workspaceApi';
import type { WorkspaceState } from '../types/bindings';
import type { Tab } from '../types/db';
import { useTabStore } from '../stores/tabStore';
import { useConnectionStore } from '../stores/connectionStore';
import { redactSensitiveSql } from './sqlSanitizer';

let saveTimeout: ReturnType<typeof setTimeout> | null = null;
let saveSeq = 0;
const DEBOUNCE_MS = 500;

export interface WorkspaceSnapshot {
  activeConnectionId?: string | null;
  tabs?: Tab[];
  activeTabId?: string | null;
  sidebarWidth?: number | null;
  sidebarCollapsed?: boolean | null;
  sqlEditorRatio?: number | null;
}

/**
 * Builds the current workspace state snapshot from active stores and local layout settings.
 */
export function getCurrentWorkspaceSnapshot(): WorkspaceSnapshot {
  const tabStore = useTabStore.getState();
  const connectionStore = useConnectionStore.getState();

  const sidebarWidthRaw = localStorage.getItem('datacore-sidebar-width');
  const sidebarCollapsedRaw = localStorage.getItem('datacore-sidebar-collapsed');

  return {
    activeConnectionId: connectionStore.activeConnectionId,
    tabs: tabStore.tabs,
    activeTabId: tabStore.activeTabId,
    sidebarWidth: sidebarWidthRaw ? Number(sidebarWidthRaw) : 280,
    sidebarCollapsed: sidebarCollapsedRaw === 'true',
  };
}

/**
 * Cancels any pending debounced workspace save timer (e.g. when the app locks).
 */
export function cancelPendingWorkspaceSave(): void {
  saveSeq += 1;
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
}

const WORKSPACE_TABS_FALLBACK_KEY = 'datacore-workspace-tabs';

/**
 * Removes localStorage fallback workspace keys (e.g. during Forgot-PIN reset wipe).
 */
export function clearWorkspaceFallbackStorage(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(WORKSPACE_TABS_FALLBACK_KEY);
  localStorage.removeItem('datacore_tabs');
  localStorage.removeItem('datacore-active-connection-id');
}

function sanitizeTabsForPersistence(tabs: Tab[]): Tab[] {
  return tabs.map((t) => ({
    ...t,
    ...(typeof t?.queryContent === 'string'
      ? { queryContent: redactSensitiveSql(t.queryContent) }
      : {}),
  }));
}

function normalizeRestoredTabs(tabs: Tab[]): Tab[] {
  return sanitizeTabsForPersistence(tabs).map((t) =>
    t?.type === 'table' || t?.type === 'table-list'
      ? { ...t, isLoaded: false }
      : t
  );
}

/**
 * Debounced auto-save for workspace state.
 * Saves to backend `~/.datacore/workspace_state.json` and updates localStorage fallback.
 */
export function saveWorkspaceDebounced(override?: Partial<WorkspaceSnapshot>): void {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
  }
  const seq = ++saveSeq;

  saveTimeout = setTimeout(async () => {
    try {
      const current = getCurrentWorkspaceSnapshot();
      const rawTabs = (override?.tabs !== undefined ? override.tabs : current.tabs) ?? [];
      const sanitizedTabs = sanitizeTabsForPersistence(rawTabs);
      const payload: WorkspaceState = {
        activeConnectionId:
          override?.activeConnectionId !== undefined
            ? override.activeConnectionId
            : current.activeConnectionId ?? null,
        tabs: sanitizedTabs as unknown as WorkspaceState['tabs'],
        activeTabId:
          override?.activeTabId !== undefined
            ? override.activeTabId
            : current.activeTabId ?? null,
        sidebarWidth:
          override?.sidebarWidth !== undefined
            ? override.sidebarWidth
            : current.sidebarWidth ?? 280,
        sidebarCollapsed:
          override?.sidebarCollapsed !== undefined
            ? override.sidebarCollapsed
            : current.sidebarCollapsed ?? false,
        sqlEditorRatio: override?.sqlEditorRatio ?? null,
        customSettings: null,
      };

      if (seq !== saveSeq) return;

      if (typeof localStorage !== 'undefined') {
        if (payload.sidebarWidth) {
          localStorage.setItem('datacore-sidebar-width', String(payload.sidebarWidth));
        }
        if (payload.sidebarCollapsed !== null && payload.sidebarCollapsed !== undefined) {
          localStorage.setItem('datacore-sidebar-collapsed', String(payload.sidebarCollapsed));
        }
        if (payload.activeConnectionId) {
          localStorage.setItem('datacore-active-connection-id', payload.activeConnectionId);
        }
        localStorage.setItem(
          WORKSPACE_TABS_FALLBACK_KEY,
          JSON.stringify({
            tabs: sanitizedTabs as unknown as WorkspaceState['tabs'],
            activeTabId: payload.activeTabId,
          })
        );
      }

      if (seq !== saveSeq) return;

      // 1. Save to native backend file (~/.datacore/workspace_state.json)
      await workspaceApi.saveWorkspaceState(payload);
    } catch (err) {
      console.error('Failed to auto-save workspace state:', err);
    }
  }, DEBOUNCE_MS);
}

/**
 * Restores the saved workspace state into tabs and connection stores.
 */
export async function restoreWorkspaceState(): Promise<WorkspaceState | null> {
  const restoreLocalFallbackTabs = (): { tabs: Tab[]; activeTabId: string | null } | null => {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(WORKSPACE_TABS_FALLBACK_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.tabs) && parsed.tabs.length > 0) {
        const normalized = normalizeRestoredTabs(parsed.tabs);
        return {
          tabs: normalized,
          activeTabId: parsed.activeTabId || normalized[0]?.id || null,
        };
      }
    } catch {
      // Ignore malformed localStorage fallback data
    }
    return null;
  };

  // One-time migration from legacy localStorage 'datacore_tabs' if backend workspace has no tabs
  const migrateLegacyTabs = (): { tabs: Tab[]; activeTabId: string | null } | null => {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem('datacore_tabs');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const legacyState = parsed?.state ?? parsed;
      localStorage.removeItem('datacore_tabs');
      if (Array.isArray(legacyState?.tabs) && legacyState.tabs.length > 0) {
        const sanitizedTabs = normalizeRestoredTabs(legacyState.tabs);
        return {
          tabs: sanitizedTabs,
          activeTabId: legacyState.activeTabId || sanitizedTabs[0]?.id || null,
        };
      }
    } catch {
      // Ignore malformed legacy localStorage data
    }
    return null;
  };

  try {
    const saved = await workspaceApi.getWorkspaceState();

    if (!saved) {
      // Fallback: check localStorage for active connection, fallback tabs, and legacy tabs
      const cachedConnId =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem('datacore-active-connection-id')
          : null;
      if (cachedConnId) {
        useConnectionStore.getState().setActiveConnection(cachedConnId);
      }
      if (useTabStore.getState().tabs.length === 0) {
        const fallback = restoreLocalFallbackTabs() ?? migrateLegacyTabs();
        if (fallback) {
          useTabStore.setState({
            tabs: fallback.tabs,
            activeTabId: fallback.activeTabId,
          });
        }
      }
      return null;
    }

    // 1. Restore Active Connection
    if (saved.activeConnectionId) {
      useConnectionStore.getState().setActiveConnection(saved.activeConnectionId);
    }

    // 2. Restore Tabs if not already populated
    const currentTabs = useTabStore.getState().tabs;
    if (currentTabs.length === 0) {
      if (saved.tabs && saved.tabs.length > 0) {
        const normalized = normalizeRestoredTabs(saved.tabs as unknown as Tab[]);
        useTabStore.setState({
          tabs: normalized,
          activeTabId: saved.activeTabId || normalized[0]?.id || null,
        });
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('datacore_tabs');
        }
      } else {
        const fallback = restoreLocalFallbackTabs() ?? migrateLegacyTabs();
        if (fallback) {
          useTabStore.setState({
            tabs: fallback.tabs,
            activeTabId: fallback.activeTabId,
          });
        }
      }
    }

    // 3. Restore layout settings
    if (saved.sidebarWidth) {
      localStorage.setItem('datacore-sidebar-width', String(saved.sidebarWidth));
    }
    if (saved.sidebarCollapsed !== null && saved.sidebarCollapsed !== undefined) {
      localStorage.setItem('datacore-sidebar-collapsed', String(saved.sidebarCollapsed));
    }

    return saved;
  } catch (err) {
    console.error('Failed to restore workspace state:', err);
    if (useTabStore.getState().tabs.length === 0) {
      const fallback = restoreLocalFallbackTabs() ?? migrateLegacyTabs();
      if (fallback) {
        useTabStore.setState({
          tabs: fallback.tabs,
          activeTabId: fallback.activeTabId,
        });
      }
    }
    return null;
  }
}
