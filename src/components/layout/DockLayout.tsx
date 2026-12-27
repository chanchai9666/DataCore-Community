import React, { useState, useEffect, useCallback, useRef, Suspense, lazy } from 'react';
import { Plus, PanelLeftClose, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTabStore, useTabsWithoutQueryContent } from '../../stores/tabStore';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStore } from '../../stores/connectionStore';
import { useStatusStore } from '../../stores/statusStore';
import { ObjectBrowser } from '../sidebar/ObjectBrowser';
import { dbApi } from '../../api/db';
import { openQueryTab, openTableTab } from '../sidebar/tabHelpers';
import { DisconnectedTableScreen } from '../table/DisconnectedTableScreen';
import { useTableTabData } from './useTableTabData';
import { useTableTabMutations } from './useTableTabMutations';
import { useTableTabStore } from '../../stores/tableTabStore';
import { useQueryTabExecution } from './useQueryTabExecution';
import { DockTabBar } from './DockTabBar';
import { QueryTabPane } from './QueryTabPane';
import { TableTabPane } from './TableTabPane';
import { extractCellValue } from '../grid/gridUtils';
import type { CellValue, ConnectionConfig, QueryResult, Tab, TableFilterState } from '../../types/db';
import { type AppTheme } from '../../types/theme';
import { saveWorkspaceDebounced } from '../../utils/workspacePersistence';
import { AppErrorBoundary } from '../common/AppErrorBoundary';
import { CommunityBadge } from '../common/CommunityBadge';

const InsertRowModal = lazy(() =>
  import('../grid/InsertRowModal').then((m) => ({ default: m.InsertRowModal }))
);
const TableListTab = lazy(() =>
  import('../tablelist/TableListTab').then((m) => ({ default: m.TableListTab }))
);
const SavedQueriesTab = lazy(() =>
  import('../savedqueries/SavedQueriesTab').then((m) => ({ default: m.SavedQueriesTab }))
);

export interface DockLayoutProps {
  theme?: AppTheme;
  onNewConnection?: () => void;
  onEditConnection?: (connection: ConnectionConfig) => void;
  lastSavedConnectionId?: string | null;
}

export const DockLayout: React.FC<DockLayoutProps> = ({
  theme = 'dark',
  onNewConnection,
  onEditConnection,
  lastSavedConnectionId,
}) => {
  const { t } = useTranslation();
  const tabs = useTabsWithoutQueryContent();
  const {
    activeTabId,
    setActiveTab,
    closeTab,
    closeTabs,
    togglePinTab,
    reorderTabs,
    updateTab,
  } = useTabStore(
    useShallow((s) => ({
      activeTabId: s.activeTabId,
      setActiveTab: s.setActiveTab,
      closeTab: s.closeTab,
      closeTabs: s.closeTabs,
      togglePinTab: s.togglePinTab,
      reorderTabs: s.reorderTabs,
      updateTab: s.updateTab,
    }))
  );
  const {
    connections,
    activeConnectionId,
    connectedConnectionIds,
    markConnected,
    setActiveConnection,
  } = useConnectionStore(
    useShallow((s) => ({
      connections: s.connections,
      activeConnectionId: s.activeConnectionId,
      connectedConnectionIds: s.connectedConnectionIds,
      markConnected: s.markConnected,
      setActiveConnection: s.setActiveConnection,
    }))
  );

  // Tab connection loading state for disconnected table tabs
  const [connectingTabIds, setConnectingTabIds] = useState<Record<string, boolean>>({});
  const hasConnectedDatabase = (connectedConnectionIds?.length ?? 0) > 0;

  // Sidebar collapse & resize state with localStorage persistence
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('datacore-sidebar-collapsed');
      if (saved !== null) return saved === 'true';
    }
    return false;
  });

  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    setSidebarCollapsedState(collapsed);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('datacore-sidebar-collapsed', String(collapsed));
    }
    saveWorkspaceDebounced({ sidebarCollapsed: collapsed });
  }, []);

  const handleExpandSidebar = useCallback(() => {
    setSidebarCollapsed(false);
  }, [setSidebarCollapsed]);

  // Listen for global toggle-sidebar keybinding (Cmd+B / Ctrl+B)
  useEffect(() => {
    const handleToggleSidebar = () => {
      setSidebarCollapsedState((prev) => {
        const next = !prev;
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('datacore-sidebar-collapsed', String(next));
        }
        saveWorkspaceDebounced({ sidebarCollapsed: next });
        return next;
      });
    };
    window.addEventListener('datacore:toggle-sidebar', handleToggleSidebar);
    return () => window.removeEventListener('datacore:toggle-sidebar', handleToggleSidebar);
  }, []);

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('datacore-sidebar-width');
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 180 && parsed <= 500) {
          return parsed;
        }
      }
    }
    return 260;
  });
  const isResizingRef = useRef(false);

  // Reset per-tab table state store on unmount (isolates test renders)
  useEffect(() => {
    return () => {
      useTableTabStore.getState().clearAll();
    };
  }, []);

  // Prune stale tableTabStore entries when tabs are closed
  useEffect(() => {
    const openIds = new Set(tabs.map((t) => t.id));
    const storedIds = Object.keys(useTableTabStore.getState().tableStates);
    for (const id of storedIds) {
      if (!openIds.has(id)) {
        useTableTabStore.getState().removeTableState(id);
      }
    }
  }, [tabs]);

  const setTableStatus = useCallback(
    (tabId: string, message: { type: 'success' | 'error'; text: string }) => {
      useTableTabStore.getState().setTableStatusMessage(tabId, message);
      if (message.type !== 'success') return;
      setTimeout(() => {
        if (useTableTabStore.getState().tableStatusMessages[tabId]?.text === message.text) {
          useTableTabStore.getState().setTableStatusMessage(tabId, null);
        }
      }, 4000);
    },
    []
  );

  // Insert row modal state
  const [insertModalState, setInsertModalState] = useState<{
    tabId: string;
    tableName: string;
    schemaName?: string;
    columns: QueryResult['columns'];
  } | null>(null);

  // Per-tab table view mode ('data' | 'structure')
  const [tableTabModes, setTableTabModes] = useState<Record<string, 'data' | 'structure'>>({});

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const activeTableState = useTableTabStore((s) =>
    activeTab ? s.tableStates[activeTab.id] : undefined
  );
  const activeTableStatus = useTableTabStore((s) =>
    activeTab ? s.tableStatusMessages[activeTab.id] : undefined
  );

  // Sync active tab ID with status store for per-tab metrics isolation
  useEffect(() => {
    useStatusStore.getState().setActiveTabId(activeTabId);
  }, [activeTabId]);

  // Ensure active tab session is opened in backend only if connection is active
  useEffect(() => {
    if (activeTab && connectedConnectionIds.includes(activeTab.connectionId)) {
      dbApi.openSession(activeTab.connectionId, activeTab.id, ...(activeTab.databaseName ? [activeTab.databaseName] : [])).catch((err) => {
        console.debug('openSession check:', err);
      });
    }
  }, [activeTab, connectedConnectionIds]);

  const {
    loadTableData,
    handleExactCount,
    loadKeysetPage,
    loadMoreLazyRows,
    handleToggleLazyAll,
    handleConnectTableTab,
  } = useTableTabData({
    activeTab,
    connectedConnectionIds,
    setConnectingTabIds,
    markConnected,
    setActiveConnection,
  });

  const {
    handleCellEdited,
    handleRowDelete,
    handleRowsDelete,
    handleAddRow,
    handleSubmitInsertRow,
    handleCommitChanges,
  } = useTableTabMutations({
    activeTab,
    connections,
    setTableStatus,
    insertModalState,
    setInsertModalState,
  });

  const {
    queryResults,
    queryMultiResults,
    activeResultSubtab,
    setActiveResultSubtab,
    queryLazyStates,
    runningQueryTabs,
    handleLoadMoreQueryRows,
    handleExactCountQuery,
    handleQueryResult,
    handleQueryRunningChange,
  } = useQueryTabExecution(connections);

  const handleSelectResultSubtab = useCallback(
    (tabId: string, subtab: number | 'messages') => {
      setActiveResultSubtab((prev) => ({ ...prev, [tabId]: subtab }));
    },
    [setActiveResultSubtab]
  );

  const handleTableModeChange = useCallback((tabId: string, mode: 'data' | 'structure') => {
    setTableTabModes((prev) => ({ ...prev, [tabId]: mode }));
  }, []);

  const handleNavigateToForeignKey = useCallback(
    (foreignTable: string, foreignColumn: string, value: unknown) => {
      if (!activeTab) return;
      const extracted = extractCellValue(value as CellValue);
      if (extracted.type === 'null' || extracted.rawValue === null || extracted.rawValue === undefined) return;

      let targetSchema = activeTab.schemaName;
      let targetTable = foreignTable;
      if (foreignTable.includes('.')) {
        const dotIdx = foreignTable.indexOf('.');
        targetSchema = foreignTable.slice(0, dotIdx);
        targetTable = foreignTable.slice(dotIdx + 1);
      }

      const nextFilterState: TableFilterState = {
        enabled: true,
        conjunction: 'AND',
        conditions: [
          {
            id: `fk-jump-${Date.now()}`,
            column: foreignColumn,
            operator: '=',
            value: String(extracted.rawValue),
            enabled: true,
          },
        ],
      };

      const targetTabId = openTableTab({
        connectionId: activeTab.connectionId,
        tableName: targetTable,
        schemaName: targetSchema,
        databaseName: activeTab.databaseName,
        viewMode: 'data',
        filterState: nextFilterState,
      });

      const updatedTab = useTabStore.getState().tabs.find((t) => t.id === targetTabId);
      const targetState = useTableTabStore.getState().tableStates[targetTabId];
      if (updatedTab && targetState) {
        const pageSize = targetState.pageSize ?? 100;
        void loadTableData(updatedTab, 1, pageSize, nextFilterState);
      }
    },
    [activeTab, loadTableData]
  );

  const handleTogglePaginationMode = useCallback(
    (tab: Tab) => {
      const currentState = useTableTabStore.getState().tableStates[tab.id];
      const currentMode = currentState?.paginationMode ?? 'offset';
      const nextMode = currentMode === 'keyset' ? 'offset' : 'keyset';
      useTableTabStore.getState().setTableStates((prev) => ({
        ...prev,
        [tab.id]: { ...prev[tab.id], paginationMode: nextMode },
      }));
      const size = currentState?.pageSize ?? 100;
      if (nextMode === 'keyset') {
        loadKeysetPage(tab, 1, size, 'next');
      } else {
        loadTableData(tab, 1, size);
      }
    },
    [loadKeysetPage, loadTableData]
  );

  // Handler for adding a new query tab
  const handleAddNewQueryTab = useCallback(() => {
    if (!connectedConnectionIds || connectedConnectionIds.length === 0) {
      return;
    }

    const currentActiveTab = tabs.find((t) => t.id === activeTabId);
    let targetConnId: string | undefined;

    if (currentActiveTab?.connectionId && connectedConnectionIds.includes(currentActiveTab.connectionId)) {
      targetConnId = currentActiveTab.connectionId;
    } else if (activeConnectionId && connectedConnectionIds.includes(activeConnectionId)) {
      targetConnId = activeConnectionId;
    } else {
      targetConnId = connectedConnectionIds[0];
    }

    const targetConn = connections.find((c) => c.id === targetConnId);
    if (targetConn) {
      openQueryTab({
        connectionId: targetConn.id,
        connectionName: targetConn.name,
      });
    }
  }, [tabs, activeTabId, connections, activeConnectionId, connectedConnectionIds]);

  // Sidebar resize mouse listeners
  const handleMouseDownResize = (e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    let currentWidth = sidebarWidth;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current) return;
      const newWidth = Math.max(180, Math.min(500, moveEvent.clientX));
      currentWidth = newWidth;
      setSidebarWidth(newWidth);
    };

    const handleMouseUp = () => {
      isResizingRef.current = false;
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('datacore-sidebar-width', String(currentWidth));
      }
      saveWorkspaceDebounced({ sidebarWidth: currentWidth });
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  // Ensure listeners are cleaned up if component unmounts
  useEffect(() => {
    return () => {
      isResizingRef.current = false;
    };
  }, []);

  const activeConnection = activeTab
    ? connections.find((c) => c.id === activeTab.connectionId)
    : undefined;

  return (
    <div className="flex-1 flex overflow-hidden bg-panel text-text">
      {/* Sidebar: Object Browser */}
      {!sidebarCollapsed && (
        <aside
          style={{ width: `${sidebarWidth}px` }}
          className="relative flex-shrink-0 flex flex-col h-full border-r bg-sidebar border-line"
        >
          {/* Sidebar Header with collapse button */}
          <div className="flex items-center justify-between px-3 h-7 border-b border-line bg-sidebar text-[11px] font-semibold uppercase tracking-wider text-muted">
            <span>Explorer</span>
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              className="p-0.5 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            >
              <PanelLeftClose className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-hidden">
            <ObjectBrowser
              theme={theme}
              onEditConnection={onEditConnection}
              onNewConnection={onNewConnection}
              lastSavedConnectionId={lastSavedConnectionId}
            />
          </div>

          {/* Resizer Handle */}
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize Sidebar"
            aria-valuenow={sidebarWidth}
            aria-valuemin={180}
            aria-valuemax={500}
            data-testid="sidebar-splitter"
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setSidebarWidth((prev) => {
                  const next = Math.max(180, prev - 10);
                  if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('datacore-sidebar-width', String(next));
                  }
                  return next;
                });
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                setSidebarWidth((prev) => {
                  const next = Math.min(500, prev + 10);
                  if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('datacore-sidebar-width', String(next));
                  }
                  return next;
                });
              }
            }}
            onMouseDown={handleMouseDownResize}
            className="absolute top-0 -right-0.5 w-1 h-full cursor-col-resize hover:bg-blue-500/50 active:bg-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-colors z-20"
          />
        </aside>
      )}

      {/* Main Docking Content Area */}
      <main className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <DockTabBar
          tabs={tabs}
          activeTabId={activeTabId}
          connections={connections}
          connectedConnectionIds={connectedConnectionIds}
          hasConnectedDatabase={hasConnectedDatabase}
          sidebarCollapsed={sidebarCollapsed}
          theme={theme}
          onExpandSidebar={handleExpandSidebar}
          onSelectTab={setActiveTab}
          onCloseTab={closeTab}
          onCloseTabs={closeTabs}
          onTogglePinTab={togglePinTab}
          onReorderTabs={reorderTabs}
          onAddNewQueryTab={handleAddNewQueryTab}
        />

        {/* Tab Body */}
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
          <AppErrorBoundary key={activeTab?.id ?? 'empty'} scopeLabel={activeTab?.title}>
          {!activeTab ? (
            /* Empty State */
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-muted">
              <div className="w-12 h-12 mb-3 rounded-xl border bg-[var(--edition-bg)] border-[var(--edition-border)] text-[var(--edition-text)] flex items-center justify-center">
                <Layers className="w-6 h-6" />
              </div>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-sm font-bold tracking-tight text-text">DataCore</span>
                <CommunityBadge size="sm" showDot testId="empty-community-badge" />
              </div>
              <h3 className="text-base font-semibold mb-1 text-text">
                {hasConnectedDatabase ? t('layout.noOpenTabs', 'No open tabs') : t('layout.noDatabaseConnected', 'No database connected')}
              </h3>
              <p className="text-xs max-w-sm mb-4">
                {hasConnectedDatabase
                  ? t('layout.emptyTabsConnectedHelp', 'Select a table from the Object Browser or click the + button to open a new query tab.')
                  : t('layout.emptyTabsDisconnectedHelp', 'Connect to a database in the Object Browser to start querying or viewing tables.')}
              </p>
              {hasConnectedDatabase ? (
                <button
                  type="button"
                  data-testid="empty-new-query-tab-btn"
                  onClick={handleAddNewQueryTab}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium rounded bg-accent hover:bg-accent-hover text-accent-fg transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('layout.newQueryTab', 'New Query Tab')}</span>
                </button>
              ) : connections.length === 0 && onNewConnection ? (
                <button
                  type="button"
                  data-testid="empty-add-connection-btn"
                  onClick={onNewConnection}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium rounded bg-accent hover:bg-accent-hover text-accent-fg transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('layout.addConnection', 'Add Connection')}</span>
                </button>
              ) : null}
            </div>
          ) : activeTab.type === 'saved-queries' ? (
            /* Saved Queries Hub Tab */
            !hasConnectedDatabase ? (
              (() => {
                const targetConnId = activeTab.connectionId || connections[0]?.id || '';
                const conn = connections.find((c) => c.id === targetConnId);
                return (
                  <DisconnectedTableScreen
                    tableName={activeTab.title || 'Saved Queries'}
                    connectionId={targetConnId}
                    connectionName={conn?.name}
                    schemaName={activeTab.schemaName}
                    driver={conn?.driver}
                    host={conn?.host}
                    port={conn?.port}
                    filepath={conn?.driver === 'sqlite' ? conn?.database : undefined}
                    database={conn?.database}
                    theme={theme}
                    isConnecting={Boolean(connectingTabIds[activeTab.id])}
                    isConnectionActive={false}
                    onConnect={() =>
                      handleConnectTableTab({ ...activeTab, connectionId: targetConnId })
                    }
                    onClose={() => closeTab(activeTab.id)}
                  />
                );
              })()
            ) : (
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                <Suspense fallback={null}>
                  <SavedQueriesTab
                    connectionId={activeTab.connectionId}
                    theme={theme}
                  />
                </Suspense>
              </div>
            )
          ) : activeTab.type === 'table-list' ? (
            /* Table List View Tab */
            (() => {
              const isConnConnected = connectedConnectionIds.includes(activeTab.connectionId);
              const isTabLoaded = Boolean(activeTab.isLoaded);

              if (!isConnConnected || !isTabLoaded) {
                return (
                  <DisconnectedTableScreen
                    tableName={
                      activeTab.schemaName || activeTab.databaseName
                        ? `Tables (${activeTab.schemaName || activeTab.databaseName})`
                        : 'Tables'
                    }
                    connectionId={activeTab.connectionId}
                    connectionName={activeConnection?.name}
                    schemaName={activeTab.schemaName}
                    driver={activeConnection?.driver}
                    host={activeConnection?.host}
                    port={activeConnection?.port}
                    filepath={activeConnection?.driver === 'sqlite' ? activeConnection?.database : undefined}
                    database={activeConnection?.database}
                    theme={theme}
                    isConnecting={Boolean(connectingTabIds[activeTab.id])}
                    isConnectionActive={isConnConnected}
                    onConnect={() => handleConnectTableTab(activeTab)}
                    onClose={() => closeTab(activeTab.id)}
                  />
                );
              }

              return (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <Suspense fallback={null}>
                    <TableListTab
                      key={activeTab.id}
                      connectionId={activeTab.connectionId}
                      databaseName={activeTab.databaseName}
                      schemaName={activeTab.schemaName}
                      driver={activeConnection?.driver}
                      theme={theme}
                      onOpenTable={(tableName: string) => {
                        openTableTab({
                          connectionId: activeTab.connectionId,
                          tableName,
                          schemaName: activeTab.schemaName,
                          databaseName: activeTab.databaseName,
                        });
                      }}
                      onOpenStructure={(tableName: string) => {
                        openTableTab({
                          connectionId: activeTab.connectionId,
                          tableName,
                          schemaName: activeTab.schemaName,
                          databaseName: activeTab.databaseName,
                          viewMode: 'structure',
                        });
                      }}
                    />
                  </Suspense>
                </div>
              );
            })()
          ) : activeTab.type === 'query' ? (
            <QueryTabPane
              activeTab={activeTab}
              connection={activeConnection}
              theme={theme}
              queryResult={queryResults[activeTab.id] || null}
              multiResults={queryMultiResults[activeTab.id]}
              currentSubtab={activeResultSubtab[activeTab.id] ?? 0}
              lazyState={queryLazyStates[activeTab.id]}
              isRunning={Boolean(runningQueryTabs[activeTab.id])}
              onQueryResult={handleQueryResult}
              onQueryRunningChange={handleQueryRunningChange}
              onSelectResultSubtab={handleSelectResultSubtab}
              onLoadMoreQueryRows={handleLoadMoreQueryRows}
              onExactCountQuery={handleExactCountQuery}
              onUpdateTab={updateTab}
            />
          ) : (
            <TableTabPane
              activeTab={activeTab}
              connection={activeConnection}
              isConnected={connectedConnectionIds.includes(activeTab.connectionId)}
              isConnecting={Boolean(connectingTabIds[activeTab.id])}
              theme={theme}
              currentMode={tableTabModes[activeTab.id] ?? activeTab.viewMode ?? 'data'}
              tableState={activeTableState}
              statusMessage={activeTableStatus}
              onModeChange={handleTableModeChange}
              onConnectTab={handleConnectTableTab}
              onCloseTab={closeTab}
              onLoadTableData={loadTableData}
              onExactCount={handleExactCount}
              onLoadKeysetPage={loadKeysetPage}
              onLoadMoreLazyRows={loadMoreLazyRows}
              onToggleLazyAll={handleToggleLazyAll}
              onTogglePaginationMode={handleTogglePaginationMode}
              onCellEdited={handleCellEdited}
              onRowDelete={handleRowDelete}
              onRowsDelete={handleRowsDelete}
              onAddRow={handleAddRow}
              onCommitChanges={handleCommitChanges}
              onUpdateTab={updateTab}
              onNavigateToRecord={handleNavigateToForeignKey}
            />
          )}
          </AppErrorBoundary>
        </div>
      </main>

      {/* Insert Row Modal */}
      {insertModalState && (
        <Suspense fallback={null}>
          <InsertRowModal
            isOpen={true}
            onClose={() => setInsertModalState(null)}
            tableName={insertModalState.tableName}
            schemaName={insertModalState.schemaName}
            columns={insertModalState.columns}
            onSubmit={handleSubmitInsertRow}
            theme={theme}
          />
        </Suspense>
      )}
    </div>
  );
};

export default DockLayout;
