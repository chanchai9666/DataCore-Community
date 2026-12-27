import { useState, useEffect, Suspense, lazy } from 'react';
import { Toaster, toast } from 'sonner';
import { MainToolbar } from './components/chrome/MainToolbar';
import { StatusBar } from './components/chrome/StatusBar';
import { DockLayout } from './components/layout/DockLayout';
import { ConnectionDialog } from './components/dialogs/ConnectionDialog';
import { TransferModalHost } from './components/transfer/TransferModalHost';
import { useTranslation } from 'react-i18next';
import { useAppThemeSync } from './hooks/useAppThemeSync';
import { useAppGlobalEvents } from './hooks/useAppGlobalEvents';
import { useIdleAutoDisconnect } from './hooks/useIdleAutoDisconnect';
import { useNativeMenuActions } from './hooks/useNativeMenuActions';
import { useWorkspaceLifecycle } from './hooks/useWorkspaceLifecycle';

const HistorySnippetsDrawer = lazy(() =>
  import('./components/editor/HistorySnippetsDrawer').then((m) => ({
    default: m.HistorySnippetsDrawer,
  }))
);
const TransferMonitorModal = lazy(() =>
  import('./components/monitor/TransferMonitorModal').then((m) => ({
    default: m.TransferMonitorModal,
  }))
);
const KeyboardShortcutsModal = lazy(() =>
  import('./components/dialogs/KeyboardShortcutsModal').then((m) => ({
    default: m.KeyboardShortcutsModal,
  }))
);
const CommandPaletteModal = lazy(() =>
  import('./components/palette/CommandPaletteModal').then((m) => ({
    default: m.CommandPaletteModal,
  }))
);
const UpdateCheckerModal = lazy(() =>
  import('./components/dialogs/UpdateCheckerModal').then((m) => ({
    default: m.UpdateCheckerModal,
  }))
);
const AboutModal = lazy(() =>
  import('./components/dialogs/AboutModal').then((m) => ({ default: m.AboutModal }))
);
const IdleDisconnectModal = lazy(() =>
  import('./components/dialogs/IdleDisconnectModal').then((m) => ({
    default: m.IdleDisconnectModal,
  }))
);
import {
  type AppDensity,
  type AppTheme,
  type ThemePreference,
  DENSITY_STORAGE_KEY,
  getSystemPrefersDark,
  isDarkTheme,
  normalizeDensity,
  normalizeThemePreference,
  resolveTheme,
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
} from './types/theme';
import { useConnectionStore } from './stores/connectionStore';
import { useTabStore } from './stores/tabStore';
import { useShallow } from 'zustand/react/shallow';
import { useSchemaStore } from './stores/schemaStore';
import { useTransferMonitorStore } from './stores/transferMonitorStore';
import { useModalStore } from './stores/modalStore';
import { onTransferProgress } from './api/dataTransferApi';
import {
  openQueryTab,
  openTableListTab,
  openTableTab,
  openSavedQueriesTab,
} from './components/sidebar/tabHelpers';
import { useShortcuts } from './hooks/useShortcuts';
import type { ConnectionConfig, SchemaNode } from './types/db';

const SYSTEM_SCHEMAS_FOR_TABLE_LIST = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
  'pg_catalog',
  'pg_toast',
  'pg_temp_1',
  'pg_toast_temp_1',
]);

export function resolveOpenTableListTarget(params: {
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
}): { connectionId: string; databaseName?: string; schemaName?: string } {
  const { connectionId, connection, activeDbContext, activeTab, schemaTree } = params;
  const driver = (connection?.driver || '').toLowerCase();
  const isSqliteOrDuckdb = driver === 'sqlite' || driver === 'duckdb';
  const isMysqlLike = driver === 'mysql' || driver === 'mariadb';

  if (isSqliteOrDuckdb) {
    return { connectionId };
  }

  let databaseName =
    activeDbContext?.databaseName ||
    (activeTab?.connectionId === connectionId ? activeTab.databaseName : undefined);
  let schemaName =
    activeDbContext?.schemaName ||
    (activeTab?.connectionId === connectionId ? activeTab.schemaName : undefined);

  if (!databaseName && connection?.database?.trim()) {
    databaseName = connection.database.trim();
  }

  if (!databaseName && schemaTree && schemaTree.length > 0) {
    const dbNodes = schemaTree.filter((n) => n.node_type === 'database');
    const firstUserDb =
      dbNodes.find((n) => !SYSTEM_SCHEMAS_FOR_TABLE_LIST.has(n.name.toLowerCase())) || dbNodes[0];
    if (firstUserDb) {
      databaseName = firstUserDb.name;
    }
  }

  if (isMysqlLike && !schemaName && databaseName) {
    schemaName = databaseName;
  }

  if (!isMysqlLike && !schemaName && schemaTree && schemaTree.length > 0) {
    const targetDbNode = databaseName
      ? schemaTree.find((n) => n.node_type === 'database' && n.name === databaseName)
      : schemaTree.find((n) => n.node_type === 'database');
    const schemaNodes = (targetDbNode?.children || schemaTree).filter(
      (n) => n.node_type === 'schema'
    );
    const preferredSchema =
      schemaNodes.find(
        (n) => n.name.toLowerCase() === 'public' || n.name.toLowerCase() === 'dbo'
      ) ||
      schemaNodes.find((n) => !SYSTEM_SCHEMAS_FOR_TABLE_LIST.has(n.name.toLowerCase())) ||
      schemaNodes[0];
    if (preferredSchema) {
      schemaName = preferredSchema.name;
    }
  }

  return {
    connectionId,
    ...(databaseName ? { databaseName } : {}),
    ...(schemaName ? { schemaName } : {}),
  };
}

export function App() {
  const { t } = useTranslation();
  const { loadConnections, setActiveConnection, activeConnectionId, connectedConnectionIds, connections } =
    useConnectionStore(
      useShallow((s) => ({
        loadConnections: s.loadConnections,
        setActiveConnection: s.setActiveConnection,
        activeConnectionId: s.activeConnectionId,
        connectedConnectionIds: s.connectedConnectionIds,
        connections: s.connections,
      }))
    );
  const activeTab = useTabStore(
    useShallow((s) => {
      const t = s.tabs.find((tab) => tab.id === s.activeTabId);
      return t
        ? {
            id: t.id,
            type: t.type,
            connectionId: t.connectionId,
            tableName: t.tableName,
            databaseName: t.databaseName,
            schemaName: t.schemaName,
          }
        : undefined;
    })
  );
  const {
    isDashboardOpen: isTransferDashboardOpen,
    openDashboard: openTransferDashboard,
    closeDashboard: closeTransferDashboard,
  } = useTransferMonitorStore(
    useShallow((s) => ({
      isDashboardOpen: s.isDashboardOpen,
      openDashboard: s.openDashboard,
      closeDashboard: s.closeDashboard,
    }))
  );
  const [isConnectionDialogOpen, setIsConnectionDialogOpen] = useState(false);
  const [connectionToEdit, setConnectionToEdit] = useState<ConnectionConfig | null>(null);
  const [lastSavedConnectionId, setLastSavedConnectionId] = useState<string | null>(null);

  // Global Tools & Diagnostics Modals / Drawers
  const [isHistoryDrawerOpen, setIsHistoryDrawerOpen] = useState(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [connectionSwitcherToggleSignal, setConnectionSwitcherToggleSignal] = useState(0);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isUpdateCheckerOpen, setIsUpdateCheckerOpen] = useState(false);
  const [isAboutModalOpen, setIsAboutModalOpen] = useState(false);
  const [isIdleDisconnectOpen, setIsIdleDisconnectOpen] = useState(false);

  const resolvedConnectionId = activeTab?.connectionId ?? activeConnectionId;
  const isDbConnected = Boolean(
    resolvedConnectionId && connectedConnectionIds.includes(resolvedConnectionId)
  );
  const activeConnection = connections.find((c) => c.id === resolvedConnectionId);

  // Global subscription to backend transfer://progress events
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let mounted = true;
    onTransferProgress((progress) => {
      if (mounted) {
        useTransferMonitorStore.getState().handleProgress(progress);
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

  useNativeMenuActions({
    resolveOpenTableListTarget,
    onNewConnection: () => handleOpenNewConnection(),
    onToggleTheme: () => handleToggleTheme(),
    onOpenCommandPalette: () => setIsCommandPaletteOpen(true),
    onOpenShortcuts: () => setIsShortcutsModalOpen(true),
    onOpenUpdateChecker: () => setIsUpdateCheckerOpen(true),
    onOpenAbout: () => setIsAboutModalOpen(true),
  });

  // Theme initialization: restore from localStorage or follow system appearance
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = normalizeThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
      if (saved) return saved;
    }
    return 'system';
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const theme: AppTheme = resolveTheme(themePreference, systemPrefersDark);

  const [density, setDensity] = useState<AppDensity>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = normalizeDensity(localStorage.getItem(DENSITY_STORAGE_KEY));
      if (saved) return saved;
    }
    return 'compact';
  });

  useAppThemeSync(setSystemPrefersDark);

  useWorkspaceLifecycle({
    loadConnections,
  });

  const { idleDisconnectMinutes, setIdleDisconnectMinutes } = useIdleAutoDisconnect({
    connectedConnectionCount: connectedConnectionIds.length,
    t,
  });

  // Sync dark class, data-theme, and data-density on document root / body
  useEffect(() => {
    if (typeof document !== 'undefined') {
      if (isDarkTheme(theme)) {
        document.documentElement.classList.add('dark');
        document.body.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
        document.body.classList.remove('dark');
      }

      if (theme === 'warm-paper' || theme === 'midnight-cassette' || theme === 'terracotta-zine') {
        document.documentElement.setAttribute('data-theme', theme);
        document.body.setAttribute('data-theme', theme);
      } else {
        document.documentElement.removeAttribute('data-theme');
        document.body.removeAttribute('data-theme');
      }
    }
  }, [theme]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-density', density);
    }
  }, [density]);

  useAppGlobalEvents({
    t,
    onToggleConnectionSwitcher: () => setConnectionSwitcherToggleSignal((n) => n + 1),
  });

  const handleSelectTheme = (next: ThemePreference) => {
    setThemePreference(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    }
  };

  const handleToggleTheme = () => {
    setThemePreference((prev) => {
      const idx = THEME_OPTIONS.findIndex((opt) => opt.id === prev);
      const next: ThemePreference = THEME_OPTIONS[(idx + 1) % THEME_OPTIONS.length]?.id ?? 'dark';
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      }
      return next;
    });
  };

  const handleSelectDensity = (next: AppDensity) => {
    setDensity(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DENSITY_STORAGE_KEY, next);
    }
  };

  const handleOpenNewConnection = () => {
    setConnectionToEdit(null);
    setIsConnectionDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setIsConnectionDialogOpen(false);
    setConnectionToEdit(null);
  };

  const handleSavedConnection = (saved: ConnectionConfig, autoConnect = true) => {
    setActiveConnection(saved.id);
    setLastSavedConnectionId(`${saved.id}-${autoConnect ? 'connect' : 'noconnect'}-${Date.now()}`);
    if (autoConnect) {
      openQueryTab({
        connectionId: saved.id,
        connectionName: saved.name,
      });
    }
  };

  useEffect(() => {
    if (
      activeTab?.connectionId &&
      (activeTab.databaseName || activeTab.schemaName)
    ) {
      useSchemaStore.getState().setActiveDbContext(activeTab.connectionId, {
        ...(activeTab.databaseName ? { databaseName: activeTab.databaseName } : {}),
        ...(activeTab.schemaName ? { schemaName: activeTab.schemaName } : {}),
        source: 'tab',
      });
    }
  }, [activeTab?.id, activeTab?.connectionId, activeTab?.databaseName, activeTab?.schemaName]);

  const handleNewQuery = () => {
    if (activeConnectionId && connectedConnectionIds.includes(activeConnectionId)) {
      const target = resolveOpenTableListTarget({
        connectionId: activeConnectionId,
        connection: connections.find((c) => c.id === activeConnectionId),
        activeDbContext: useSchemaStore.getState().activeContextByConnection[activeConnectionId],
        activeTab,
        schemaTree: useSchemaStore.getState().schemaTrees[activeConnectionId],
      });
      openQueryTab({
        connectionId: activeConnectionId,
        ...(target.databaseName ? { databaseName: target.databaseName } : {}),
        ...(target.schemaName ? { schemaName: target.schemaName } : {}),
      });
    }
  };

  const handleOpenTable = () => {
    if (activeConnectionId && connectedConnectionIds.includes(activeConnectionId)) {
      const target = resolveOpenTableListTarget({
        connectionId: activeConnectionId,
        connection: connections.find((c) => c.id === activeConnectionId),
        activeDbContext: useSchemaStore.getState().activeContextByConnection[activeConnectionId],
        activeTab,
        schemaTree: useSchemaStore.getState().schemaTrees[activeConnectionId],
      });
      openTableListTab(target);
    }
  };

  const openGlobalExportSqlModal = () => {
    if (activeConnectionId && connectedConnectionIds.includes(activeConnectionId)) {
      const activeConnDriver = connections.find((c) => c.id === activeConnectionId)?.driver;
      useModalStore.getState().openTransferModal({
        type: 'exportSql',
        connectionId: activeConnectionId,
        databaseName: activeTab?.databaseName,
        schemaName: activeConnDriver === 'sqlite' ? undefined : activeTab?.schemaName,
        tableName: activeTab?.type === 'table' ? activeTab.tableName : undefined,
      });
    }
  };

  const handleBackup = () => {
    openGlobalExportSqlModal();
  };

  const handleImportSql = () => {
    if (activeConnectionId && connectedConnectionIds.includes(activeConnectionId)) {
      const activeConnDriver = connections.find((c) => c.id === activeConnectionId)?.driver;
      useModalStore.getState().openTransferModal({
        type: 'importSql',
        connectionId: activeConnectionId,
        databaseName: activeTab?.databaseName,
        schemaName: activeConnDriver === 'sqlite' ? undefined : activeTab?.schemaName,
      });
    }
  };

  const handleImportData = () => {
    if (resolvedConnectionId && connectedConnectionIds.includes(resolvedConnectionId)) {
      if (activeTab?.type === 'table' && activeTab.tableName) {
        useModalStore.getState().openTransferModal({
          type: 'import',
          connectionId: resolvedConnectionId,
          tableName: activeTab.tableName,
          databaseName: activeTab.databaseName,
          tableColumns: [],
        });
      } else {
        toast.info(t('common.openTableFirst', 'Please open a table first to import data.'));
      }
    } else {
      toast.info(t('common.connectDatabaseFirst', 'Please connect to a database first.'));
    }
  };

  const handleExportSql = () => {
    openGlobalExportSqlModal();
  };

  const handleExportData = () => {
    if (resolvedConnectionId && connectedConnectionIds.includes(resolvedConnectionId)) {
      const tabState = useTabStore.getState();
      const liveActiveTab = tabState.tabs.find((t) => t.id === tabState.activeTabId);
      const isQueryTab = liveActiveTab?.type === 'query';
      const queryFileName =
        liveActiveTab?.title
          ?.replace(/[^a-zA-Z0-9_\-\u0E00-\u0E7F]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'query_result';
      useModalStore.getState().openTransferModal({
        type: 'export',
        connectionId: resolvedConnectionId,
        tableName: isQueryTab ? queryFileName : activeTab?.tableName || 'export_data',
        databaseName: activeTab?.databaseName,
        schemaName: activeTab?.schemaName,
        driver: activeConnection?.driver,
        initialQuery: isQueryTab ? liveActiveTab.queryContent : undefined,
      });
    } else {
      toast.info(t('common.connectDatabaseFirst', 'Please connect to a database first.'));
    }
  };



  useShortcuts({
    onNewConnection: handleOpenNewConnection,
    onToggleTheme: handleToggleTheme,
    onOpenShortcuts: () => setIsShortcutsModalOpen((prev) => !prev),
    onOpenCommandPalette: () => setIsCommandPaletteOpen((prev) => !prev),
    onEscape: () => {
      if (isCommandPaletteOpen) {
        setIsCommandPaletteOpen(false);
      } else if (isShortcutsModalOpen) {
        setIsShortcutsModalOpen(false);
      }
    },
  });

  return (
    <div
      className={`flex flex-col h-screen w-screen overflow-hidden select-none ${
        isDarkTheme(theme) ? 'dark bg-panel text-text' : 'bg-panel text-text'
      }`}
    >
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Top Main Desktop Toolbar (56px) with traffic light clearance */}
      <MainToolbar
        theme={theme}
        connectionSwitcherToggleSignal={connectionSwitcherToggleSignal}
        themePreference={themePreference}
        density={density}
        onSelectDensity={handleSelectDensity}
        onToggleTheme={handleToggleTheme}
        onSelectTheme={handleSelectTheme}
        onNewConnection={handleOpenNewConnection}
        onConnect={handleOpenNewConnection}
        onNewQuery={handleNewQuery}
        onOpenTable={handleOpenTable}
        onBackup={handleBackup}
        onImportSql={handleImportSql}
        onImportData={handleImportData}
        onExportSql={handleExportSql}
        onExportData={handleExportData}
        onOpenSavedQueries={() => {
          if (isDbConnected) {
            openSavedQueriesTab({ connectionId: resolvedConnectionId || undefined });
          }
        }}
        onOpenHistory={() => setIsHistoryDrawerOpen(true)}
        onOpenTransferMonitor={openTransferDashboard}
        onOpenShortcuts={() => setIsShortcutsModalOpen(true)}
        onCheckUpdates={() => setIsUpdateCheckerOpen(true)}
        idleDisconnectMinutes={idleDisconnectMinutes}
        onOpenIdleDisconnectSettings={() => setIsIdleDisconnectOpen(true)}
        onOpenAbout={() => setIsAboutModalOpen(true)}
        onEditConnection={(conn) => {
          setConnectionToEdit(conn);
          setIsConnectionDialogOpen(true);
        }}
      />

      {/* Main Workspace (Sidebar + Docking Tabs) */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        <DockLayout
          theme={theme}
          onNewConnection={handleOpenNewConnection}
          onEditConnection={(conn) => {
            setConnectionToEdit(conn);
            setIsConnectionDialogOpen(true);
          }}
          lastSavedConnectionId={lastSavedConnectionId}
        />
      </div>

      {/* Bottom Global Status Bar (22px) */}
      <StatusBar />

      {/* Connection Modal Dialog */}
      <ConnectionDialog
        isOpen={isConnectionDialogOpen}
        initialConnection={connectionToEdit}
        onClose={handleCloseDialog}
        onSaved={handleSavedConnection}
      />

      {/* Centralized Transfer Modal Host (R-09) */}
      <TransferModalHost />

      <Suspense fallback={null}>
        {/* Global Real-Time Transfer Monitor Dashboard */}
        {isTransferDashboardOpen && (
          <TransferMonitorModal
            isOpen={true}
            onClose={closeTransferDashboard}
          />
        )}

        {/* Global History & Snippets Drawer */}
        {isHistoryDrawerOpen && (
          <HistorySnippetsDrawer
            isOpen={true}
            onClose={() => setIsHistoryDrawerOpen(false)}
            currentConnectionId={resolvedConnectionId || undefined}
            currentConnectionName={activeConnection?.name}
            currentDatabase={activeConnection?.database}
            onSelectSql={(sql) => {
              setIsHistoryDrawerOpen(false);
              if (isDbConnected && resolvedConnectionId) {
                openQueryTab({
                  connectionId: resolvedConnectionId,
                  connectionName: activeConnection?.name,
                  initialQuery: sql,
                });
              } else {
                toast.info(t('toolbar.selectConnectionFirst', 'Connect to a database first'));
              }
            }}
          />
        )}

        {/* Global Keyboard Shortcuts Cheat Sheet Modal */}
        {isShortcutsModalOpen && (
          <KeyboardShortcutsModal
            isOpen={true}
            onClose={() => setIsShortcutsModalOpen(false)}
          />
        )}

        {/* Global Command Palette (⌘K / ⌘P) */}
        {isCommandPaletteOpen && (
          <CommandPaletteModal
            isOpen={true}
            onClose={() => setIsCommandPaletteOpen(false)}
            onNewConnection={handleOpenNewConnection}
            onNewQuery={handleNewQuery}
            onOpenTable={(tableName, schemaName) => {
              if (isDbConnected && resolvedConnectionId) {
                openTableTab({
                  connectionId: resolvedConnectionId,
                  tableName,
                  schemaName,
                });
              }
            }}
            onOpenTableList={handleOpenTable}
            onOpenShortcuts={() => setIsShortcutsModalOpen(true)}
            onToggleTheme={handleToggleTheme}
            onToggleSidebar={() => {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('datacore:toggle-sidebar'));
              }
            }}
            onDuplicateTab={() => {
              const { tabs: currentTabs, activeTabId: currentActiveId, openTab } = useTabStore.getState();
              if (currentActiveId) {
                const tabToCopy = currentTabs.find((t) => t.id === currentActiveId);
                if (tabToCopy) {
                  openTab({
                    ...tabToCopy,
                    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    title: `${tabToCopy.title} (Copy)`,
                  });
                }
              }
            }}
            onExportData={handleExportData}
            onImportData={handleImportData}
            onExportSql={handleExportSql}
            onImportSql={handleImportSql}
            onOpenHistory={() => setIsHistoryDrawerOpen(true)}
            onOpenTransferMonitor={openTransferDashboard}
            onCheckUpdates={() => setIsUpdateCheckerOpen(true)}
            onOpenAbout={() => setIsAboutModalOpen(true)}
            onSelectConnection={(connId) => {
              setActiveConnection(connId);
            }}
          />
        )}

        {/* Auto-Updater Dialog */}
        {isUpdateCheckerOpen && (
          <UpdateCheckerModal
            isOpen={true}
            onClose={() => setIsUpdateCheckerOpen(false)}
          />
        )}

        {/* About DataCore Modal */}
        {isAboutModalOpen && (
          <AboutModal
            isOpen={true}
            onClose={() => setIsAboutModalOpen(false)}
            onCheckUpdates={() => {
              setIsAboutModalOpen(false);
              setIsUpdateCheckerOpen(true);
            }}
          />
        )}

        {/* Global Idle Auto-Disconnect Settings Modal */}
        {isIdleDisconnectOpen && (
          <IdleDisconnectModal
            isOpen={true}
            currentMinutes={idleDisconnectMinutes}
            onUpdated={setIdleDisconnectMinutes}
            onClose={() => setIsIdleDisconnectOpen(false)}
          />
        )}
      </Suspense>
      </div>

      {/* Global Toast Notifications */}
      <Toaster
        richColors
        closeButton
        offset={{ top: 64, right: 12 }}
        theme={isDarkTheme(theme) ? 'dark' : 'light'}
        position="top-right"
        toastOptions={{
          classNames: {
            content: 'max-h-40 overflow-y-auto break-words',
          },
        }}
      />
    </div>
  );
}

export default App;
