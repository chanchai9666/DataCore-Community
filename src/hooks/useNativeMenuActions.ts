import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useConnectionStore } from '../stores/connectionStore';
import { useTabStore } from '../stores/tabStore';
import { useSchemaStore } from '../stores/schemaStore';
import { openQueryTab } from '../components/sidebar/tabHelpers';
import type { ConnectionConfig, SchemaNode } from '../types/db';

type ResolveTableListTarget = (params: {
  connectionId: string;
  connection?: Pick<ConnectionConfig, 'driver' | 'database'>;
  activeDbContext?: {
    databaseName?: string;
    schemaName?: string;
  };
  activeTab?: {
    connectionId?: string;
    databaseName?: string;
    schemaName?: string;
  };
  schemaTree?: SchemaNode[];
}) => { connectionId: string; databaseName?: string; schemaName?: string };

export function useNativeMenuActions(params: {
  resolveOpenTableListTarget: ResolveTableListTarget;
  onNewConnection: () => void;
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
  onOpenUpdateChecker: () => void;
  onOpenAbout: () => void;
}): void {
  const callbacksRef = useRef(params);
  callbacksRef.current = params;

  // Native macOS Menu Bar action listener (menu://action)
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let mounted = true;
    listen<string>('menu://action', ({ payload }) => {
      if (!mounted) return;
      const cb = callbacksRef.current;
      switch (payload) {
        case 'new-connection':
          cb.onNewConnection();
          break;
        case 'new-query': {
          const {
            activeConnectionId: liveConnId,
            connectedConnectionIds: liveConnectedIds,
            connections: liveConns,
          } = useConnectionStore.getState();
          if (liveConnId && liveConnectedIds.includes(liveConnId)) {
            const { tabs: liveTabs, activeTabId: liveActiveTabId } = useTabStore.getState();
            const liveActiveTab = liveTabs.find((t) => t.id === liveActiveTabId);
            const target = cb.resolveOpenTableListTarget({
              connectionId: liveConnId,
              connection: liveConns.find((c) => c.id === liveConnId),
              activeDbContext: useSchemaStore.getState().activeContextByConnection[liveConnId],
              activeTab: liveActiveTab,
              schemaTree: useSchemaStore.getState().schemaTrees[liveConnId],
            });
            openQueryTab({
              connectionId: liveConnId,
              ...(target.databaseName ? { databaseName: target.databaseName } : {}),
              ...(target.schemaName ? { schemaName: target.schemaName } : {}),
            });
          }
          break;
        }
        case 'close-tab': {
          const currentActiveId = useTabStore.getState().activeTabId;
          if (currentActiveId) {
            useTabStore.getState().closeTab(currentActiveId);
          }
          break;
        }
        case 'refresh-schema': {
          const activeTab = useTabStore
            .getState()
            .tabs.find((t) => t.id === useTabStore.getState().activeTabId);
          const connId = activeTab?.connectionId ?? useConnectionStore.getState().activeConnectionId;
          const conn = useConnectionStore.getState().connections.find((c) => c.id === connId);
          if (connId && conn) {
            const activeCtx = useSchemaStore.getState().activeContextByConnection[connId];
            const isMySqlLike = conn.driver === 'mysql' || conn.driver === 'mariadb';
            const effectiveSchema =
              activeTab?.schemaName ||
              activeCtx?.schemaName ||
              (isMySqlLike
                ? activeTab?.databaseName || activeCtx?.databaseName || conn.database
                : undefined);
            useSchemaStore.getState().fetchSchema(connId, conn.driver, effectiveSchema);
          }
          break;
        }
        case 'toggle-theme':
          cb.onToggleTheme();
          break;
        case 'command-palette':
          cb.onOpenCommandPalette();
          break;
        case 'keyboard-shortcuts':
          cb.onOpenShortcuts();
          break;
        case 'check-updates':
          cb.onOpenUpdateChecker();
          break;
        case 'about':
          cb.onOpenAbout();
          break;
        default:
          break;
      }
    })
      .then((fn) => {
        if (mounted) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        // Ignore in non-Tauri test environments
      });
    return () => {
      mounted = false;
      if (unlisten) unlisten();
    };
  }, []);
}
