import { useCallback, useEffect, useRef, useState } from 'react';
import { useConnectionStore } from '../stores/connectionStore';
import { useTabStore } from '../stores/tabStore';
import {
  cancelPendingWorkspaceSave,
  restoreWorkspaceState,
  saveWorkspaceDebounced,
} from '../utils/workspacePersistence';

export function useWorkspaceLifecycle(params: {
  loadConnections: () => void;
}): {
  isWorkspaceReady: boolean;
  bootstrapWorkspace: () => void;
  resetWorkspaceBootstrap: () => void;
} {
  const { loadConnections } = params;
  const [isWorkspaceReady, setIsWorkspaceReady] = useState(false);
  const hasBootstrappedRef = useRef(false);

  const bootstrapWorkspace = useCallback(() => {
    if (hasBootstrappedRef.current) return;
    hasBootstrappedRef.current = true;
    loadConnections();
    Promise.resolve(restoreWorkspaceState())
      .catch(() => {
        // Ignore restore errors in non-Tauri environments
      })
      .finally(() => {
        setIsWorkspaceReady(true);
      });
  }, [loadConnections]);

  const resetWorkspaceBootstrap = useCallback(() => {
    hasBootstrappedRef.current = false;
    setIsWorkspaceReady(false);
    bootstrapWorkspace();
  }, [bootstrapWorkspace]);

  useEffect(() => {
    bootstrapWorkspace();
  }, [bootstrapWorkspace]);

  // Debounced auto-save workspace state after initial workspace restore has completed.
  // Uses imperative store subscriptions so typing SQL does not re-render <App /> (P-04).
  useEffect(() => {
    if (!isWorkspaceReady) {
      cancelPendingWorkspaceSave();
      return;
    }
    const scheduleSave = () => {
      const { tabs: currentTabs, activeTabId: currentActiveTabId } = useTabStore.getState();
      const { activeConnectionId: currentActiveConnId } = useConnectionStore.getState();
      saveWorkspaceDebounced({
        tabs: currentTabs,
        activeTabId: currentActiveTabId,
        activeConnectionId: currentActiveConnId,
      });
    };
    scheduleSave();
    const unsubTabs = useTabStore.subscribe(scheduleSave);
    const unsubConn = useConnectionStore.subscribe((state, prev) => {
      if (state.activeConnectionId !== prev.activeConnectionId) {
        scheduleSave();
      }
    });
    return () => {
      unsubTabs();
      unsubConn();
    };
  }, [isWorkspaceReady]);

  return {
    isWorkspaceReady,
    bootstrapWorkspace,
    resetWorkspaceBootstrap,
  };
}
