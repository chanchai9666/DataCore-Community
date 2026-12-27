import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Database,
  Plug,
  Terminal,
  Table,
  Upload,
  Download,
  Archive,
  FileSpreadsheet,
  FileCode,
  Sun,
  Moon,
  Wrench,
  History,
  Keyboard,
  RefreshCw,
  Timer,
  Info,
  ChevronDown,
  Palette,
  Check,
  Bookmark,
  Sliders,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import { useTransferMonitorStore } from '../../stores/transferMonitorStore';
import { DbBadge } from '../sidebar/DbBadge';
import { CommunityBadge } from '../common/CommunityBadge';
import { formatServerVersionBadge, getDegradationNotes } from '../../utils/serverProfile';
import type { ConnectionConfig } from '../../types/db';
import {
  type AppDensity,
  type AppTheme,
  type ThemePreference,
  isDarkTheme,
  THEME_OPTIONS,
} from '../../types/theme';

export type ToolbarGroup = 'connection' | 'workspace' | 'transfer' | 'tools';

export interface ToolbarActionItem {
  id: string;
  label: string;
  ariaLabel?: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  testId?: string;
  group?: ToolbarGroup;
  hasDropdown?: boolean;
}

interface DropdownMenuItemConfig {
  show: boolean;
  testId: string;
  icon: LucideIcon;
  label: string;
  description: string;
  disabled?: boolean;
  onClick?: () => void;
}

export interface MainToolbarProps {
  onConnect?: () => void;
  onNewConnection?: () => void;
  onEditConnection?: (connection: ConnectionConfig) => void;
  onNewQuery?: () => void;
  onOpenTable?: () => void;
  onBackup?: () => void;
  onImport?: () => void;
  onExport?: () => void;
  onImportData?: () => void;
  onImportSql?: () => void;
  onExportData?: () => void;
  onExportSql?: () => void;
  onOpenHistory?: () => void;
  onOpenSnippets?: () => void;
  onOpenSavedQueries?: () => void;
  onOpenTransferMonitor?: () => void;
  onOpenShortcuts?: () => void;
  onCheckUpdates?: () => void;
  idleDisconnectMinutes?: number;
  onOpenIdleDisconnectSettings?: () => void;
  onOpenAbout?: () => void;
  theme?: AppTheme;
  themePreference?: ThemePreference;
  onToggleTheme?: () => void;
  connectionSwitcherToggleSignal?: number;
  onSelectTheme?: (theme: ThemePreference) => void;
  density?: AppDensity;
  onSelectDensity?: (density: AppDensity) => void;
  customItems?: ToolbarActionItem[];
}

export const MainToolbar: React.FC<MainToolbarProps> = ({
  onConnect,
  onNewConnection,
  onEditConnection,
  onNewQuery,
  onOpenTable,
  onBackup,
  onImport,
  onExport,
  onImportData,
  onImportSql,
  onExportData,
  onExportSql,
  onOpenHistory,
  onOpenSnippets,
  onOpenSavedQueries,
  onOpenTransferMonitor,
  onOpenShortcuts,
  onCheckUpdates,
  idleDisconnectMinutes = 0,
  onOpenIdleDisconnectSettings,
  onOpenAbout,
  theme = 'dark',
  themePreference,
  onToggleTheme,
  onSelectTheme,
  density = 'compact',
  onSelectDensity,
  customItems,
  connectionSwitcherToggleSignal = 0,
}) => {
  const { t } = useTranslation();
  const { connections, activeConnectionId, connectedConnectionIds, serverProfiles } = useConnectionStore(
    useShallow((s) => ({
      connections: s.connections,
      activeConnectionId: s.activeConnectionId,
      connectedConnectionIds: s.connectedConnectionIds,
      serverProfiles: s.serverProfiles,
    }))
  );
  const activeTabConnectionId = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.connectionId
  );
  const transferJobCount = useTransferMonitorStore((s) => s.jobOrder.length);
  const [activeDropdown, setActiveDropdown] = useState<'import' | 'export' | 'tools' | 'theme' | 'connection' | null>(null);
  const [portalPos, setPortalPos] = useState<{ top: number; left: number } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const portalDropdownRef = useRef<HTMLDivElement>(null);
  const leftTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const themeDropdownRef = useRef<HTMLDivElement>(null);
  const connectionDropdownRef = useRef<HTMLDivElement>(null);

  const updatePortalPosition = useCallback((id: 'import' | 'export' | 'tools') => {
    const rect = leftTriggerRefs.current[id]?.getBoundingClientRect();
    if (!rect) {
      setPortalPos({ top: 56, left: 8 });
      return;
    }
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const estimatedWidth = id === 'tools' ? Math.min(580, Math.floor(vw * 0.92)) : 320;
    const left = Math.max(8, Math.min(rect.left, vw - estimatedWidth - 8));
    const top = rect.bottom + 6;
    setPortalPos({ top, left });
  }, []);

  const resolvedConnectionId = activeTabConnectionId ?? activeConnectionId;
  const activeConnection = connections.find((c) => c.id === resolvedConnectionId);
  const isConnected = Boolean(
    resolvedConnectionId && connectedConnectionIds.includes(resolvedConnectionId)
  );

  useEffect(() => {
    if (connectionSwitcherToggleSignal > 0 && activeConnection) {
      setActiveDropdown((prev) => (prev === 'connection' ? null : 'connection'));
    }
  }, [connectionSwitcherToggleSignal, activeConnection]);

  // Close dropdown on click outside or escape
  useEffect(() => {
    if (!activeDropdown) return;

    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideLeftDropdownTrigger = (['import', 'export', 'tools'] as const).some(
        (key) => leftTriggerRefs.current[key]?.contains(target) ?? false
      );
      const insidePortal = portalDropdownRef.current?.contains(target) ?? false;
      const insideTheme = themeDropdownRef.current?.contains(target) ?? false;
      const insideConnection = connectionDropdownRef.current?.contains(target) ?? false;
      if (!insideLeftDropdownTrigger && !insidePortal && !insideTheme && !insideConnection) {
        setActiveDropdown(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const current = activeDropdown;
        setActiveDropdown(null);
        if (current === 'import' || current === 'export' || current === 'tools') {
          leftTriggerRefs.current[current]?.focus();
        }
      }
    };

    window.addEventListener('click', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('click', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeDropdown]);

  const handlePortalMenuKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    const container = portalDropdownRef.current;
    if (!container) return;
    const menuItems = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
    );
    if (menuItems.length === 0) return;
    e.preventDefault();
    const currentIdx = menuItems.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = 0;
    if (e.key === 'ArrowDown') {
      nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % menuItems.length;
    } else if (e.key === 'ArrowUp') {
      nextIdx = currentIdx <= 0 ? menuItems.length - 1 : currentIdx - 1;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = menuItems.length - 1;
    }
    menuItems[nextIdx]?.focus();
  }, []);

  useEffect(() => {
    if (activeDropdown !== 'import' && activeDropdown !== 'export' && activeDropdown !== 'tools') {
      return;
    }
    updatePortalPosition(activeDropdown);
    const focusTimer = setTimeout(() => {
      const firstItem = portalDropdownRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)'
      );
      firstItem?.focus();
    }, 0);
    const handleReposition = () => updatePortalPosition(activeDropdown);
    const leftContainer = dropdownRef.current;
    window.addEventListener('resize', handleReposition);
    leftContainer?.addEventListener('scroll', handleReposition);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('resize', handleReposition);
      leftContainer?.removeEventListener('scroll', handleReposition);
    };
  }, [activeDropdown, updatePortalPosition]);

  const handleConnectClick = () => {
    if (onConnect) {
      onConnect();
    } else if (onNewConnection) {
      onNewConnection();
    }
  };

  const handleImportClick = () => {
    if (onImportData || onImportSql) {
      updatePortalPosition('import');
      setActiveDropdown((prev) => (prev === 'import' ? null : 'import'));
    } else {
      onImport?.();
    }
  };

  const handleExportClick = () => {
    if (onExportData || onExportSql) {
      updatePortalPosition('export');
      setActiveDropdown((prev) => (prev === 'export' ? null : 'export'));
    } else {
      onExport?.();
    }
  };

  const handleToolsClick = () => {
    updatePortalPosition('tools');
    setActiveDropdown((prev) => (prev === 'tools' ? null : 'tools'));
  };

  const defaultItems: ToolbarActionItem[] = [
    {
      id: 'connect',
      label: t('toolbar.connect', 'Connect'),
      ariaLabel: t('toolbar.connectAria', 'New Connection'),
      icon: Plug,
      onClick: handleConnectClick,
      title: t('toolbar.connectTitle', 'Manage or add database connections (⌘N)'),
      testId: 'toolbar-connect-btn',
      group: 'connection',
    },
    {
      id: 'query',
      label: t('toolbar.newQuery', 'New Query'),
      icon: Terminal,
      onClick: () => onNewQuery?.(),
      disabled: !isConnected,
      title: isConnected
        ? t('toolbar.newQueryTitle', 'Open new SQL query editor (⌘T)')
        : t('toolbar.selectConnectionFirst', 'Connect to a database first'),
      testId: 'toolbar-query-btn',
      group: 'workspace',
    },
    {
      id: 'table',
      label: t('toolbar.table', 'Table'),
      icon: Table,
      onClick: () => onOpenTable?.(),
      disabled: !isConnected,
      title: isConnected
        ? t('toolbar.tableTitle', 'Open table list view or designer')
        : t('toolbar.selectConnectionFirst', 'Connect to a database first'),
      testId: 'toolbar-table-btn',
      group: 'workspace',
    },
    {
      id: 'import',
      label: t('toolbar.import', 'Import'),
      icon: Upload,
      onClick: handleImportClick,
      disabled: !isConnected,
      title: isConnected
        ? t('toolbar.importTitle', 'Import data or SQL script')
        : t('toolbar.selectConnectionFirst', 'Connect to a database first'),
      testId: 'toolbar-import-btn',
      group: 'transfer',
      hasDropdown: Boolean(onImportData || onImportSql),
    },
    {
      id: 'export',
      label: t('toolbar.export', 'Export'),
      icon: Download,
      onClick: handleExportClick,
      disabled: !isConnected,
      title: isConnected
        ? t('toolbar.exportTitle', 'Export table or query results')
        : t('toolbar.selectConnectionFirst', 'Connect to a database first'),
      testId: 'toolbar-export-btn',
      group: 'transfer',
      hasDropdown: Boolean(onExportData || onExportSql),
    },
    {
      id: 'backup',
      label: t('toolbar.backup', 'Backup'),
      icon: Archive,
      onClick: () => onBackup?.(),
      disabled: !isConnected,
      title: isConnected
        ? t('toolbar.backupTitle', 'Backup / Dump database')
        : t('toolbar.selectConnectionFirst', 'Connect to a database first'),
      testId: 'toolbar-backup-btn',
      group: 'transfer',
    },
    {
      id: 'tools',
      label: t('toolbar.tools', 'Tools'),
      icon: Wrench,
      onClick: handleToolsClick,
      disabled: false,
      title: t('toolbar.toolsTitle', 'Database tools, performance metrics & audit logs'),
      testId: 'toolbar-tools-btn',
      group: 'tools',
      hasDropdown: true,
    },
  ];

  const items = customItems ?? defaultItems;

  const renderMenuCardItem = ({
    show,
    testId,
    icon: ItemIcon,
    label,
    description,
    disabled,
    onClick,
  }: DropdownMenuItemConfig) => {
    if (!show || !onClick) return null;
    return (
      <button
        key={testId}
        type="button"
        role="menuitem"
        data-testid={testId}
        disabled={disabled}
        onClick={() => {
          setActiveDropdown(null);
          onClick();
        }}
        className="w-full text-left px-2 py-1.5 flex items-start gap-2.5 rounded-md hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none text-text transition-colors group"
      >
        <ItemIcon className="w-4 h-4 text-muted group-hover:text-text shrink-0 mt-0.5 transition-colors" />
        <div className="flex flex-col min-w-0">
          <span className="font-medium text-xs leading-snug">{label}</span>
          <span className="text-[10.5px] text-muted leading-tight">{description}</span>
        </div>
      </button>
    );
  };

  const performanceItems: DropdownMenuItemConfig[] = [
    {
      show: Boolean(onOpenTransferMonitor),
      testId: 'toolbar-tools-transfer-monitor-btn',
      icon: RefreshCw,
      label: t('toolbar.transferMonitor', 'Transfer Monitor Dashboard'),
      description: t('toolbar.transferMonitorDesc', 'Live throughput, ETA & cancel active transfers'),
      disabled: !isConnected && transferJobCount === 0,
      onClick: onOpenTransferMonitor,
    },
  ];

  const productivityItems: DropdownMenuItemConfig[] = [
    {
      show: Boolean(onOpenSavedQueries),
      testId: 'toolbar-tools-saved-queries-btn',
      icon: Bookmark,
      label: t('toolbar.savedQueries', 'Saved Queries'),
      description: t('toolbar.savedQueriesDesc', 'Manage, run, and export saved queries per database'),
      disabled: !isConnected,
      onClick: onOpenSavedQueries,
    },
    {
      show: Boolean(onOpenHistory || onOpenSnippets),
      testId: 'toolbar-tools-history-btn',
      icon: History,
      label: t('toolbar.queryHistory', 'Query History & Snippets'),
      description: t('toolbar.queryHistoryDesc', 'Executed statements history & reusable code snippets'),
      onClick: onOpenHistory || onOpenSnippets,
    },
  ];

  const systemItems: DropdownMenuItemConfig[] = [
    {
      show: Boolean(onCheckUpdates),
      testId: 'toolbar-tools-check-updates-btn',
      icon: RefreshCw,
      label: t('toolbar.checkUpdates', 'Check for Updates...'),
      description: t('toolbar.checkUpdatesDesc', 'Check for new releases & auto-update'),
      onClick: onCheckUpdates,
    },
    {
      show: Boolean(onOpenAbout),
      testId: 'toolbar-tools-about-btn',
      icon: Info,
      label: t('toolbar.aboutDataCore', 'About DataCore Community...'),
      description: t('toolbar.aboutDataCoreDesc', 'Version, supported databases & project info'),
      onClick: onOpenAbout,
    },
  ];

  const handleTitleBarDoubleClick = useCallback(async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('[role="menu"]') || target.closest('select') || target.closest('input')) {
      return;
    }
    try {
      await getCurrentWindow().toggleMaximize();
    } catch {
      // In web or tests, ignore
    }
  }, []);

  const leftPortalDropdown =
    typeof document !== 'undefined' &&
    (activeDropdown === 'import' || activeDropdown === 'export' || activeDropdown === 'tools')
      ? createPortal(
          <div
            ref={portalDropdownRef}
            onKeyDown={handlePortalMenuKeyDown}
            style={{
              position: 'fixed',
              top: portalPos?.top ?? 56,
              left: portalPos?.left ?? 8,
            }}
            className="z-50"
          >
            {/* Dropdown Menu for Import */}
            {activeDropdown === 'import' && (
              <div
                role="menu"
                aria-label={t('toolbar.import', 'Import')}
                data-testid="toolbar-import-dropdown"
                className="min-w-[290px] max-w-[320px] bg-panel border border-line rounded-lg shadow-[var(--shadow-popover)] p-1.5 text-xs animate-in fade-in duration-100"
              >
                {renderMenuCardItem({
                  show: Boolean(onImportData),
                  testId: 'toolbar-import-data-btn',
                  icon: FileSpreadsheet,
                  label: t('toolbar.importData', 'Import Table Data (CSV, JSON)...'),
                  description: t(
                    'toolbar.importDataDesc',
                    'Import rows from CSV, TSV, or JSON files into a table'
                  ),
                  onClick: onImportData,
                })}
                {renderMenuCardItem({
                  show: Boolean(onImportSql),
                  testId: 'toolbar-import-sql-btn',
                  icon: FileCode,
                  label: t('toolbar.importSql', 'Import SQL Dump / Script (.sql, .dump)...'),
                  description: t('toolbar.importSqlDesc', 'Execute SQL dump or script files (.sql, .dump)'),
                  onClick: onImportSql,
                })}
              </div>
            )}

            {/* Dropdown Menu for Export */}
            {activeDropdown === 'export' && (
              <div
                role="menu"
                aria-label={t('toolbar.export', 'Export')}
                data-testid="toolbar-export-dropdown"
                className="min-w-[290px] max-w-[320px] bg-panel border border-line rounded-lg shadow-[var(--shadow-popover)] p-1.5 text-xs animate-in fade-in duration-100"
              >
                {renderMenuCardItem({
                  show: Boolean(onExportData),
                  testId: 'toolbar-export-data-btn',
                  icon: FileSpreadsheet,
                  label: t('toolbar.exportData', 'Export Table Data (CSV, JSON)...'),
                  description: t(
                    'toolbar.exportDataDesc',
                    'Export table or query rows to CSV, JSON, Gzip/Zstd'
                  ),
                  onClick: onExportData,
                })}
                {renderMenuCardItem({
                  show: Boolean(onExportSql),
                  testId: 'toolbar-export-sql-btn',
                  icon: FileCode,
                  label: t('toolbar.exportSql', 'Export as SQL Dump / Backup (.sql)...'),
                  description: t(
                    'toolbar.exportSqlDesc',
                    'Dump table DDL structure and data to a .sql script'
                  ),
                  onClick: onExportSql,
                })}
              </div>
            )}

            {/* 2-Column Categorized Bento Dropdown Menu for Tools */}
            {activeDropdown === 'tools' && (
              <div
                role="menu"
                aria-label={t('toolbar.tools', 'Tools')}
                data-testid="toolbar-tools-dropdown"
                className="w-[580px] max-w-[92vw] bg-panel border border-line rounded-lg shadow-[var(--shadow-popover)] overflow-hidden text-xs animate-in fade-in duration-100"
              >
                <div
                  data-testid="toolbar-tools-bento-grid"
                  className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-line/70 max-h-[75vh] overflow-y-auto"
                >
                  {/* Left Column: Performance & Transfers */}
                  <div className="p-2 space-y-2">
                    <div>
                      <div className="px-2 pt-1 pb-1 text-[11px] font-semibold text-muted">
                        {t('toolbar.categoryPerformance', 'Performance & Monitoring')}
                      </div>
                      <div className="space-y-0.5">
                        {performanceItems.map(renderMenuCardItem)}
                      </div>
                    </div>
                  </div>

                  {/* Right Column: Productivity */}
                  <div className="p-2 space-y-2">
                    <div>
                      <div className="px-2 pt-1 pb-1 text-[11px] font-semibold text-muted">
                        {t('toolbar.categoryProductivity', 'Productivity')}
                      </div>
                      <div className="space-y-0.5">
                        {productivityItems.map(renderMenuCardItem)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Footer Bar: System */}
                {(onCheckUpdates || onOpenAbout) && (
                  <div className="border-t border-line bg-black/[0.02] dark:bg-white/[0.02] p-2">
                    <div className="px-2 pb-1 text-[11px] font-semibold text-muted">
                      {t('toolbar.categorySystem', 'System & Diagnostics')}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                      {systemItems.map(renderMenuCardItem)}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <header
        data-tauri-drag-region
        onDoubleClick={handleTitleBarDoubleClick}
        className="h-toolbar bg-toolbar border-b border-line flex items-center justify-between gap-1.5 pl-[78px] pr-2.5 lg:pr-3 select-none flex-shrink-0 transition-colors relative min-w-0"
      >
        {/* Left: Branding & Primary Desktop Action Icons */}
        <div
          data-testid="main-toolbar-left"
          className="flex items-center h-full py-1 gap-1 xl:gap-1.5 min-w-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-tauri-drag-region
          ref={dropdownRef}
        >
          <div className="flex items-center text-accent font-bold tracking-wide mr-1 lg:mr-2 select-none shrink-0" data-tauri-drag-region>
            <Database className="w-4 h-4 xl:mr-1.5 shrink-0 pointer-events-none" />
            <span className="hidden xl:inline text-xs font-semibold text-text pointer-events-none">DataCore</span>
            <CommunityBadge
              size="xs"
              responsive
              className="ml-1.5 pointer-events-none"
              testId="toolbar-community-badge"
            />
          </div>

          <div className="h-5 w-px bg-line mx-0.5 lg:mx-1 shrink-0" />

          {items.map(({ id, label, ariaLabel, icon: Icon, onClick, disabled, title, testId, group, hasDropdown }, idx) => {
            const showDivider = Boolean(
              theme !== 'warm-paper' &&
                idx > 0 &&
                group &&
                items[idx - 1]?.group &&
                group !== items[idx - 1]?.group
            );
            const isWarmPaper = theme === 'warm-paper';
            return (
              <React.Fragment key={id}>
                {showDivider && (
                  <div
                    data-testid={`toolbar-divider-${idx}`}
                    className="h-5 w-px bg-line mx-0.5 shrink-0"
                  />
                )}
                <div className="relative h-full flex items-center shrink-0">
                  <button
                    ref={(el) => {
                      leftTriggerRefs.current[id] = el;
                    }}
                    type="button"
                    onClick={() => {
                      if (!hasDropdown) {
                        setActiveDropdown(null);
                      }
                      onClick();
                    }}
                    disabled={disabled}
                    title={title ?? label}
                    aria-label={ariaLabel ?? label}
                    aria-haspopup={hasDropdown ? 'menu' : undefined}
                    aria-expanded={hasDropdown ? activeDropdown === id : undefined}
                    data-testid={testId}
                    className={
                      isWarmPaper
                        ? `flex items-center gap-1 xl:gap-1.5 px-2 xl:px-2.5 h-7 rounded-md border border-[#2c2a26] bg-[#faf6ef] hover:bg-[#dcebd2] active:bg-[#c8e4b8] disabled:opacity-40 disabled:pointer-events-none transition-colors text-[#1f1e1b] text-xs font-medium whitespace-nowrap shrink-0 ${
                            activeDropdown === id ? 'bg-[#c8e4b8]' : ''
                          }`
                        : `flex flex-row lg:flex-col items-center justify-center gap-0.5 px-2 lg:px-2 xl:px-2.5 h-full rounded hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 disabled:opacity-40 disabled:pointer-events-none transition-colors text-text shrink-0 ${
                            activeDropdown === id ? 'bg-black/10 dark:bg-white/15' : ''
                          }`
                    }
                  >
                    <Icon size={isWarmPaper ? 14 : 19} strokeWidth={1.6} className="shrink-0" />
                    <span
                      className={
                        isWarmPaper
                          ? 'text-[11px] leading-none whitespace-nowrap flex items-center gap-0.5'
                          : 'text-[10px] text-muted leading-tight whitespace-nowrap flex items-center gap-0.5'
                      }
                    >
                      <span className={isWarmPaper ? 'hidden min-[1200px]:inline' : 'hidden lg:inline'}>
                        {label}
                      </span>
                      {hasDropdown && <ChevronDown size={10} className="opacity-70 shrink-0" />}
                    </span>
                  </button>
                </div>
              </React.Fragment>
            );
          })}
        </div>

        {/* Middle/Right: Active Connection Pill, Quiet Status & Borderless Utilities */}
        <div data-testid="main-toolbar-right" data-tauri-drag-region className="flex items-center gap-1 shrink-0">
          {activeConnection && (() => {
            const serverProfile = isConnected ? serverProfiles[activeConnection.id] : undefined;
            const versionLabel = serverProfile ? formatServerVersionBadge(serverProfile, t) : null;
            const notes = serverProfile ? getDegradationNotes(serverProfile, t) : [];
            const isWarn = Boolean(
              serverProfile && (serverProfile.version.isLegacy || serverProfile.version.probeFailed)
            );
            return (
              <div className="relative" ref={connectionDropdownRef}>
                <button
                  type="button"
                  data-testid="toolbar-active-connection-pill"
                  aria-expanded={activeDropdown === 'connection'}
                  aria-haspopup="menu"
                  onClick={() => setActiveDropdown((prev) => (prev === 'connection' ? null : 'connection'))}
                  className={`h-8 flex items-center gap-1.5 xl:gap-2 px-2.5 rounded-md bg-panel border text-xs hover:border-accent transition-colors cursor-pointer min-w-0 ${
                    activeDropdown === 'connection' ? 'border-accent' : 'border-line'
                  }`}
                  title={t('toolbar.activeConnectionSwitchTitle', 'Active connection: {{name}} ({{driver}}). Click to switch (⌘⇧C).', {
                    name: activeConnection.name,
                    driver: activeConnection.driver,
                  })}
                >
                  <span
                    data-testid="toolbar-connection-status-dot"
                    aria-label={
                      isConnected
                        ? t('status.connected', 'Connected')
                        : t('status.disconnected', 'Disconnected')
                    }
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isConnected ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500'
                    }`}
                  />
                  <span className={serverProfile ? 'xl:hidden inline-flex shrink-0' : 'inline-flex shrink-0'}>
                    <DbBadge driver={activeConnection.driver} />
                  </span>
                  <span className="font-medium text-text max-w-[72px] min-[1200px]:max-w-[96px] xl:max-w-[160px] truncate">
                    {activeConnection.name}
                  </span>
                  {serverProfile && versionLabel && (
                    <>
                      <span className="hidden xl:inline-block h-3.5 w-px bg-line shrink-0" aria-hidden="true" />
                      <span
                        data-testid="toolbar-server-version-badge"
                        title={notes.length > 0 ? `${versionLabel}\n${notes.join('\n')}` : versionLabel}
                        className={`hidden xl:inline-flex items-center text-[11px] font-mono tabular-nums shrink-0 select-none ${
                          isWarn ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-muted'
                        }`}
                      >
                        {versionLabel}
                      </span>
                    </>
                  )}
                  <ChevronDown size={11} className="text-muted shrink-0" />
                </button>

                {activeDropdown === 'connection' && (
                  <div
                    role="menu"
                    data-testid="toolbar-connection-switcher-popover"
                    className="absolute right-0 top-full mt-1.5 w-64 max-h-80 overflow-y-auto rounded-lg border border-line bg-panel shadow-[var(--shadow-popover)] p-1.5 z-50 space-y-0.5 text-xs animate-in fade-in duration-100"
                  >
                    <div className="px-2 py-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-muted">
                      <span>{t('toolbar.switchConnection', 'Switch Connection')}</span>
                      <span className="font-mono text-[10px] opacity-75">⌘⇧C</span>
                    </div>
                    {connections.map((conn) => {
                      const isConnSelected = conn.id === resolvedConnectionId;
                      const isConnConnected = connectedConnectionIds.includes(conn.id);
                      return (
                        <button
                          key={conn.id}
                          type="button"
                          role="menuitem"
                          data-testid={`connection-switcher-item-${conn.id}`}
                          onClick={() => {
                            useConnectionStore.getState().setActiveConnection(conn.id);
                            setActiveDropdown(null);
                          }}
                          className={`w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-left transition-colors ${
                            isConnSelected
                              ? 'bg-accent/15 text-text font-medium'
                              : 'text-text hover:bg-black/5 dark:hover:bg-white/10'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isConnConnected ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500'
                            }`}
                          />
                          <DbBadge driver={conn.driver} />
                          <span className="truncate flex-1">{conn.name}</span>
                          {isConnSelected && <Check size={12} className="text-accent shrink-0" />}
                        </button>
                      );
                    })}
                    {onEditConnection && (
                      <>
                        <div className="my-1 border-t border-line" />
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="connection-switcher-edit-active-btn"
                          onClick={() => {
                            setActiveDropdown(null);
                            onEditConnection(activeConnection);
                          }}
                          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-left text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                        >
                          <Sliders size={12} className="shrink-0" />
                          <span>{t('toolbar.editActiveConnection', 'Edit Active Connection')}</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {activeConnection && onOpenIdleDisconnectSettings && (
            <div
              data-testid="toolbar-right-divider-status"
              className="h-5 w-px bg-line mx-0.5 shrink-0"
              aria-hidden="true"
            />
          )}

          {onOpenIdleDisconnectSettings && (
            <div className="flex items-center gap-0.5">
              {/* Idle Auto-Disconnect settings button */}
              <button
                type="button"
                onClick={onOpenIdleDisconnectSettings}
                data-testid="toolbar-idle-disconnect-btn"
                aria-label={t('idleDisconnect.title', 'Idle Auto-Disconnect')}
                title={
                  idleDisconnectMinutes > 0
                    ? t('idleDisconnect.toolbarActiveTooltip', {
                        minutes: idleDisconnectMinutes,
                        defaultValue: `Idle Auto-Disconnect: ${idleDisconnectMinutes} min`,
                      })
                    : t('idleDisconnect.toolbarOffTooltip', 'Idle Auto-Disconnect: Off (click to configure)')
                }
                className="h-8 px-2 flex items-center gap-1.5 rounded-md text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 transition-colors text-xs font-medium"
              >
                {idleDisconnectMinutes > 0 && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
                )}
                <Timer size={14} className="shrink-0" />
                {idleDisconnectMinutes > 0 && (
                  <span className="tabular-nums text-text">{idleDisconnectMinutes}m</span>
                )}
              </button>
            </div>
          )}

          {(activeConnection || onOpenIdleDisconnectSettings) && (
            <div
              data-testid="toolbar-right-divider-utils"
              className="h-5 w-px bg-line mx-0.5 shrink-0"
              aria-hidden="true"
            />
          )}

          {/* Borderless Utility Icon Group */}
          <div className="flex items-center gap-0.5">

            {onOpenShortcuts && (
              <button
                type="button"
                onClick={onOpenShortcuts}
                data-testid="toolbar-shortcuts-btn"
                aria-label="Keyboard Shortcuts (⌘?)"
                title="Keyboard Shortcuts (⌘?)"
                className="h-8 w-8 flex items-center justify-center rounded-md text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 transition-colors"
              >
                <Keyboard size={15} />
              </button>
            )}

            {onSelectTheme ? (
              <div className="relative" ref={themeDropdownRef}>
                <button
                  type="button"
                  data-testid="toolbar-theme-btn"
                  onClick={() => setActiveDropdown((prev) => (prev === 'theme' ? null : 'theme'))}
                  aria-label={t('theme.chooseTheme', 'Choose Theme')}
                  aria-expanded={activeDropdown === 'theme'}
                  title={t('theme.chooseTheme', 'Choose Theme')}
                  className={`h-8 px-2 flex items-center gap-1 rounded-md text-text hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 transition-colors ${
                    activeDropdown === 'theme' ? 'bg-black/10 dark:bg-white/15' : ''
                  }`}
                >
                  {theme === 'warm-paper' || theme === 'terracotta-zine' ? (
                    <Palette size={15} />
                  ) : isDarkTheme(theme) ? (
                    <Moon size={15} />
                  ) : (
                    <Sun size={15} />
                  )}
                  <ChevronDown size={11} className="opacity-70" />
                </button>

                {activeDropdown === 'theme' && (
                  <div
                    role="menu"
                    data-testid="toolbar-theme-popover"
                    aria-label={t('theme.chooseTheme', 'Choose Theme')}
                    className="absolute right-0 top-full mt-1.5 w-[420px] max-w-[92vw] rounded-lg border border-line bg-panel shadow-[var(--shadow-popover)] p-3 z-50 animate-in fade-in duration-100"
                  >
                    <div className="px-0.5 pb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
                      {t('theme.chooseTheme', 'Choose Theme')}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {THEME_OPTIONS.map((option) => {
                        const activeThemeChoice = themePreference ?? theme;
                        const isActive = activeThemeChoice === option.id;
                        const [chromeBg, contentBg, accentColor] = option.swatches;
                        const isDarkPreview =
                          option.id === 'system' ? isDarkTheme(theme) : isDarkTheme(option.id);
                        const previewBorderClass =
                          option.id === 'warm-paper'
                            ? 'border-[#2c2a26]/45'
                            : option.id === 'terracotta-zine'
                              ? 'border-[#24201c]/55'
                              : isDarkPreview
                                ? 'border-white/15'
                                : 'border-black/15';
                        const lineTint = isDarkPreview ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.16)';
                        const lineMuted = isDarkPreview ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.09)';
                        const dividerColor =
                          option.id === 'warm-paper'
                            ? 'rgba(44,42,38,0.25)'
                            : option.id === 'terracotta-zine'
                              ? 'rgba(36,32,28,0.35)'
                              : isDarkPreview
                                ? 'rgba(255,255,255,0.12)'
                                : 'rgba(0,0,0,0.1)';

                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={isActive}
                            data-testid={`theme-option-${option.id}`}
                            onClick={() => {
                              onSelectTheme(option.id);
                              setActiveDropdown(null);
                            }}
                            className={`group relative flex flex-col items-stretch text-left rounded-lg border p-2 transition-all cursor-pointer ${
                              isActive
                                ? 'border-accent bg-sel/50 ring-1 ring-accent/40 shadow-sm'
                                : 'border-line/80 bg-black/[0.02] dark:bg-white/[0.02] hover:border-accent/60 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                            }`}
                          >
                            {isActive && (
                              <span
                                data-testid={`theme-active-badge-${option.id}`}
                                className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-accent text-accent-fg flex items-center justify-center shadow-sm z-10"
                              >
                                <Check size={10} strokeWidth={2.75} />
                              </span>
                            )}

                            {/* Mini App Window Thumbnail */}
                            <div
                              data-testid={`theme-preview-${option.id}`}
                              aria-hidden="true"
                              className={`h-14 w-full rounded-md overflow-hidden border flex flex-col shrink-0 ${previewBorderClass}`}
                            >
                              {/* Mini Toolbar */}
                              <div
                                className="h-3 px-1.5 flex items-center justify-between"
                                style={{ backgroundColor: chromeBg, borderBottom: `1px solid ${dividerColor}` }}
                              >
                                <div className="flex items-center gap-0.5">
                                  <span className="w-1 h-1 rounded-full bg-rose-400/80" />
                                  <span className="w-1 h-1 rounded-full bg-amber-400/80" />
                                  <span className="w-1 h-1 rounded-full bg-emerald-400/80" />
                                </div>
                                <span
                                  className="w-3 h-1 rounded-full"
                                  style={{ backgroundColor: accentColor }}
                                />
                              </div>

                              {/* Mini Sidebar + Content */}
                              <div className="flex-1 flex min-h-0">
                                <div
                                  className="w-1/3 h-full p-1 flex flex-col gap-1"
                                  style={{ backgroundColor: chromeBg, borderRight: `1px solid ${dividerColor}` }}
                                >
                                  <span
                                    className="h-1 w-full rounded-full"
                                    style={{ backgroundColor: accentColor }}
                                  />
                                  <span
                                    className="h-1 w-4/5 rounded-full"
                                    style={{ backgroundColor: lineTint }}
                                  />
                                  <span
                                    className="h-1 w-3/5 rounded-full"
                                    style={{ backgroundColor: lineMuted }}
                                  />
                                </div>
                                <div
                                  className="flex-1 h-full p-1.5 flex flex-col justify-between"
                                  style={
                                    option.id === 'system'
                                      ? { background: 'linear-gradient(135deg, #ffffff 50%, #1e1e20 50%)' }
                                      : { backgroundColor: contentBg }
                                  }
                                >
                                  <div className="space-y-1">
                                    <span
                                      className="block h-1 w-4/5 rounded-full"
                                      style={{ backgroundColor: lineTint }}
                                    />
                                    <span
                                      className="block h-1 w-3/5 rounded-full"
                                      style={{ backgroundColor: lineMuted }}
                                    />
                                  </div>
                                  <div className="flex justify-end">
                                    <span
                                      className="h-1.5 w-4 rounded-sm"
                                      style={{ backgroundColor: accentColor }}
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>

                            {/* Label & Description */}
                            <span className="block text-[11px] font-semibold text-text leading-tight truncate mt-2">
                              {t(option.labelKey, option.fallbackLabel)}
                            </span>
                            <span className="block text-[10px] text-muted leading-tight line-clamp-2 mt-0.5 flex-1">
                              {t(option.descriptionKey, option.fallbackDescription)}
                            </span>

                            {/* Swatches Footer */}
                            <span className="flex items-center -space-x-1 mt-2 pt-1.5 border-t border-line/50" aria-hidden="true">
                              {option.swatches.map((color, idx) => (
                                <span
                                  key={idx}
                                  className="w-3 h-3 rounded-full border border-black/25 dark:border-white/25"
                                  style={{ backgroundColor: color }}
                                />
                              ))}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {onSelectDensity && (
                      <div className="mt-3 pt-2.5 border-t border-line/60 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                          {t('theme.density', 'Density')}
                        </span>
                        <div className="inline-flex rounded-md border border-line bg-black/[0.03] dark:bg-white/[0.03] p-0.5">
                          {(['compact', 'comfortable'] as const).map((mode) => {
                            const isSelected = density === mode;
                            return (
                              <button
                                key={mode}
                                type="button"
                                role="menuitemradio"
                                aria-checked={isSelected}
                                data-testid={`density-option-${mode}`}
                                onClick={() => onSelectDensity(mode)}
                                className={`px-2 py-1 text-[11px] rounded transition-colors ${
                                  isSelected
                                    ? 'bg-accent text-accent-fg font-semibold shadow-sm'
                                    : 'text-muted hover:text-text'
                                }`}
                              >
                                {mode === 'compact'
                                  ? t('theme.densityCompact', 'Compact')
                                  : t('theme.densityComfortable', 'Comfortable')}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              onToggleTheme && (
                <button
                  type="button"
                  onClick={onToggleTheme}
                  aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  className="h-8 w-8 flex items-center justify-center rounded-md text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 transition-colors"
                >
                  {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
                </button>
              )
            )}
          </div>
        </div>
    </header>
    {leftPortalDropdown}
  </>
  );
};

export default MainToolbar;
