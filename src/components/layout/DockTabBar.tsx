import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  FileCode,
  Table,
  Database,
  Plus,
  X,
  PanelLeftOpen,
  Layers,
  Bookmark,
  ChevronDown,
  Search,
  Check,
  Pin,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTabDragAndDrop } from './useTabDragAndDrop';
import { TabContextMenu, type TabContextMenuState } from './TabContextMenu';
import type { ConnectionConfig, Tab } from '../../types/db';
import { type AppTheme } from '../../types/theme';

interface DockTabBarProps {
  tabs: Tab[];
  activeTabId: string | null;
  connections: ConnectionConfig[];
  connectedConnectionIds: string[];
  hasConnectedDatabase: boolean;
  sidebarCollapsed: boolean;
  theme: AppTheme;
  onExpandSidebar: () => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseTabs: (tabIds: string[]) => void;
  onTogglePinTab: (tabId: string) => void;
  onReorderTabs: (sourceId: string, targetId: string, position: 'before' | 'after') => void;
  onAddNewQueryTab: () => void;
}

export const DockTabBar: React.FC<DockTabBarProps> = React.memo(function DockTabBar({
  tabs,
  activeTabId,
  connections,
  connectedConnectionIds,
  hasConnectedDatabase,
  sidebarCollapsed,
  theme,
  onExpandSidebar,
  onSelectTab,
  onCloseTab,
  onCloseTabs,
  onTogglePinTab,
  onReorderTabs,
  onAddNewQueryTab,
}) {
  const { t } = useTranslation();
  const tabRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const tabSwitcherRef = useRef<HTMLDivElement>(null);
  const tabSearchInputRef = useRef<HTMLInputElement>(null);

  const [tabSwitcherOpen, setTabSwitcherOpen] = useState(false);
  const [tabSearchQuery, setTabSearchQuery] = useState('');
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);

  const handleDragStart = useCallback(() => {
    setTabContextMenu(null);
    setTabSwitcherOpen(false);
  }, []);

  const handleDismissContextMenu = useCallback(() => {
    setTabContextMenu(null);
  }, []);

  const {
    draggedTabId,
    dropIndicator,
    handleTabPointerDown,
    consumeSuppressedClick,
  } = useTabDragAndDrop({
    tabs,
    tabRefs,
    reorderTabs: onReorderTabs,
    onDragStart: handleDragStart,
  });

  // Auto-scroll active tab into view when activeTabId changes
  useEffect(() => {
    if (!activeTabId) return;
    const el = tabRefs.current[activeTabId];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeTabId]);

  // Dismiss open tabs switcher on outside click or Escape
  useEffect(() => {
    if (!tabSwitcherOpen) return;
    const timer = setTimeout(() => {
      tabSearchInputRef.current?.focus();
    }, 0);
    const handlePointerDown = (e: MouseEvent) => {
      if (tabSwitcherRef.current && !tabSwitcherRef.current.contains(e.target as Node)) {
        setTabSwitcherOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTabSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [tabSwitcherOpen]);

  const hasActiveTab = tabs.some((tb) => tb.id === activeTabId);

  return (
    <>
      <div
        role="tablist"
        className="relative flex items-center h-[var(--h-tab,32px)] border-b select-none bg-toolbar border-line"
      >
        {sidebarCollapsed && (
          <button
            type="button"
            onClick={onExpandSidebar}
            aria-label={t('layout.expandSidebar', 'Expand sidebar')}
            title={t('layout.expandSidebar', 'Expand sidebar')}
            className="p-2 border-r border-line text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        )}

        {/* Tabs */}
        <div className={`flex items-center flex-1 overflow-x-auto min-w-0 ${theme === 'warm-paper' || theme === 'terracotta-zine' ? 'gap-1.5 px-2.5' : ''}`}>
          {tabs.map((tab, idx) => {
            const isActive = tab.id === activeTabId;
            const isTabFocused = isActive || (!hasActiveTab && idx === 0);
            const isPillTheme = theme === 'warm-paper' || theme === 'terracotta-zine';
            const tabConn = connections.find((c) => c.id === tab.connectionId);
            const isTabConnected =
              tab.type === 'saved-queries' || !tab.connectionId
                ? true
                : connectedConnectionIds.includes(tab.connectionId);
            const requiresLazyLoad = tab.type === 'table' || tab.type === 'table-list';
            const isTabLoaded = requiresLazyLoad ? Boolean(tab.isLoaded) : true;
            const isTabUnloaded = !isTabConnected || !isTabLoaded;
            const tooltip = `${tab.title} • ${tabConn?.name || 'Server'} (${tab.schemaName || tabConn?.database || 'default'})${tabConn?.driver ? ` [${tabConn.driver.toUpperCase()}]` : ''}${!isTabConnected ? ' (Disconnected)' : !isTabLoaded ? ' (Not Loaded)' : ''}`;

            return (
              <div
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                role="tab"
                tabIndex={isTabFocused ? 0 : -1}
                title={tooltip}
                aria-selected={isActive}
                data-active={isActive ? 'true' : 'false'}
                data-pinned={tab.pinned ? 'true' : 'false'}
                data-drop-position={
                  dropIndicator?.tabId === tab.id ? dropIndicator.position : undefined
                }
                onPointerDown={(e) => handleTabPointerDown(e, tab.id)}
                onClick={() => {
                  if (consumeSuppressedClick(tab.id)) return;
                  onSelectTab(tab.id);
                }}
                onKeyDown={(e) => {
                  if (tabs.length === 0) return;
                  let nextIdx: number | null = null;
                  if (e.key === 'ArrowRight') {
                    nextIdx = (idx + 1) % tabs.length;
                  } else if (e.key === 'ArrowLeft') {
                    nextIdx = (idx - 1 + tabs.length) % tabs.length;
                  } else if (e.key === 'Home') {
                    nextIdx = 0;
                  } else if (e.key === 'End') {
                    nextIdx = tabs.length - 1;
                  }
                  if (nextIdx !== null) {
                    e.preventDefault();
                    const targetTab = tabs[nextIdx];
                    onSelectTab(targetTab.id);
                    tabRefs.current[targetTab.id]?.focus();
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1 && !tab.pinned) {
                    e.preventDefault();
                    onCloseTab(tab.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabSwitcherOpen(false);
                  setTabContextMenu({
                    tabId: tab.id,
                    mouseX: e.clientX,
                    mouseY: e.clientY,
                  });
                }}
                className={`relative group flex items-center space-x-2 px-3 max-w-[200px] min-w-[120px] transition-colors text-xs focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                  draggedTabId === tab.id
                    ? 'opacity-50 cursor-grabbing'
                    : draggedTabId
                    ? 'cursor-grabbing'
                    : 'cursor-pointer'
                } ${
                  isPillTheme
                    ? isActive
                      ? 'h-6 rounded bg-[var(--pill-active-bg)] text-[var(--pill-active-text)] border border-accent/45 font-semibold shadow-sm'
                      : 'h-6 rounded bg-transparent text-muted border border-transparent hover:bg-panel hover:text-text'
                    : isActive
                    ? 'py-2 border-r bg-grid text-accent border-r-line font-semibold border-t-2 border-t-[var(--accent)] shadow-sm'
                    : 'py-2 border-r text-muted hover:bg-panel/60 hover:text-text border-r-line'
                }`}
              >
                {dropIndicator?.tabId === tab.id && (
                  <span
                    aria-hidden="true"
                    data-testid={`tab-drop-indicator-${tab.id}`}
                    className={`pointer-events-none absolute top-1 bottom-1 w-0.5 rounded-full z-20 bg-accent ${
                      dropIndicator.position === 'before' ? 'left-0' : 'right-0'
                    }`}
                  />
                )}
                {tab.type === 'table-list' ? (
                  <Database className="w-3.5 h-3.5 flex-shrink-0 text-purple-400" />
                ) : tab.type === 'saved-queries' ? (
                  <Bookmark className="w-3.5 h-3.5 flex-shrink-0 text-blue-500" />
                ) : tab.type === 'table' ? (
                  <Table className="w-3.5 h-3.5 flex-shrink-0 text-emerald-400" />
                ) : (
                  <FileCode className="w-3.5 h-3.5 flex-shrink-0 text-blue-400" />
                )}
                <span className="truncate flex-1">{tab.title}</span>
                {isTabUnloaded && (
                  <span
                    title={!isTabConnected ? 'Disconnected' : 'Not Loaded'}
                    className="w-1.5 h-1.5 rounded-full bg-amber-500/80 shrink-0"
                  />
                )}
                {tab.pinned ? (
                  <button
                    type="button"
                    aria-label={t('layout.unpinTab', 'Unpin Tab')}
                    title={t('layout.unpinTab', 'Unpin Tab')}
                    data-testid={`unpin-tab-${tab.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePinTab(tab.id);
                    }}
                    className="p-0.5 rounded text-accent hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                  >
                    <Pin className="w-3 h-3" />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="Close tab"
                    data-testid={`close-tab-${tab.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    className={`${
                      isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    } p-0.5 rounded text-muted hover:text-text hover:bg-black/10 dark:hover:bg-white/10 transition-colors transition-opacity`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Pinned Tab Actions: Open Tabs Switcher & New Query Tab */}
        <div className="flex items-center flex-shrink-0 gap-1 pl-2 pr-1.5 border-l border-line bg-toolbar">
          {tabs.length > 0 && (
            <div ref={tabSwitcherRef} className="relative">
              <button
                type="button"
                data-testid="open-tabs-switcher-btn"
                aria-expanded={tabSwitcherOpen}
                onClick={() => {
                  setTabSwitcherOpen((prev) => !prev);
                  setTabSearchQuery('');
                }}
                aria-label={t('layout.openTabs', 'Open tabs ({{count}})', { count: tabs.length })}
                title={t('layout.openTabs', 'Open tabs ({{count}})', { count: tabs.length })}
                className="flex items-center gap-1.5 px-2 py-1 text-xs rounded-md border border-line bg-panel text-text hover:bg-sel/40 transition-colors shadow-sm"
              >
                <Layers className="w-3.5 h-3.5 opacity-80" />
                <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold leading-none tabular-nums bg-accent/15 text-accent">
                  {tabs.length}
                </span>
                <ChevronDown className="w-3.5 h-3.5 opacity-80" />
              </button>

              {tabSwitcherOpen && (
                <div
                  data-testid="open-tabs-switcher-menu"
                  className="absolute right-1 top-full mt-1 z-50 w-72 rounded-lg shadow-[var(--shadow-popover)] border border-line bg-panel text-text overflow-hidden"
                >
                  <div className="p-2 border-b border-line">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
                      <input
                        ref={tabSearchInputRef}
                        type="text"
                        value={tabSearchQuery}
                        onChange={(e) => setTabSearchQuery(e.target.value)}
                        placeholder={t('layout.searchOpenTabs', 'Search open tabs...')}
                        className="w-full text-xs pl-8 pr-2.5 py-1.5 rounded border border-line bg-grid text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus:border-accent"
                      />
                    </div>
                  </div>

                  <div className="max-h-64 overflow-y-auto py-1">
                    {(() => {
                      const q = tabSearchQuery.toLowerCase().trim();
                      const filtered = tabs.filter((tb) => tb.title.toLowerCase().includes(q));
                      if (filtered.length === 0) {
                        return (
                          <div className="px-3 py-4 text-center text-xs text-muted">
                            {t('layout.noMatchingTabs', 'No matching tabs')}
                          </div>
                        );
                      }
                      return filtered.map((tb) => {
                        const isTabActive = tb.id === activeTabId;
                        return (
                          <div
                            key={tb.id}
                            className={`flex items-center gap-1 px-2 py-1 text-xs transition-colors ${
                              isTabActive
                                ? 'bg-sel text-accent font-semibold'
                                : 'text-text hover:bg-sel/40'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onSelectTab(tb.id);
                                setTabSwitcherOpen(false);
                              }}
                              className="flex-1 min-w-0 flex items-center gap-2 px-1 py-0.5 text-left rounded focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                            >
                              {tb.pinned && <Pin className="w-3 h-3 text-accent shrink-0" />}
                              <span className="truncate flex-1">{tb.title}</span>
                              {isTabActive && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-accent/15 text-accent shrink-0">
                                  <Check className="w-2.5 h-2.5" />
                                  {t('layout.activeTabBadge', 'Active')}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              data-testid={`switcher-close-tab-${tb.id}`}
                              aria-label={t('layout.closeTab', 'Close tab')}
                              onClick={(e) => {
                                e.stopPropagation();
                                onCloseTab(tb.id);
                              }}
                              className="p-0.5 rounded text-muted hover:text-text hover:bg-black/10 dark:hover:bg-white/10"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      });
                    })()}
                  </div>

                  {tabs.length > 1 && (
                    <div className="p-1.5 border-t border-line">
                      <button
                        type="button"
                        data-testid="close-other-tabs-btn"
                        onClick={() => {
                          const otherIds = tabs
                            .filter((tb) => tb.id !== activeTabId && !tb.pinned)
                            .map((tb) => tb.id);
                          onCloseTabs(otherIds);
                          setTabSwitcherOpen(false);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded text-xs transition-colors text-red-600 dark:text-red-400 hover:bg-red-500/10"
                      >
                        {t('layout.closeOtherTabs', 'Close Other Tabs')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Add Query Tab Button */}
          {hasConnectedDatabase && (
            <button
              type="button"
              data-testid="add-query-tab-btn"
              onClick={onAddNewQueryTab}
              aria-label="New Query Tab"
              title="New Query Tab"
              className="p-1.5 rounded-md transition-colors flex-shrink-0 text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {tabContextMenu && (
        <TabContextMenu
          menu={tabContextMenu}
          tabs={tabs}
          connectedConnectionIds={connectedConnectionIds}
          theme={theme}
          onCloseTab={onCloseTab}
          onCloseTabs={onCloseTabs}
          onTogglePinTab={onTogglePinTab}
          onDismiss={handleDismissContextMenu}
        />
      )}
    </>
  );
});
