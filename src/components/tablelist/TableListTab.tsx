import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Search,
  RefreshCw,
  Table as TableIcon,
  Database,
  List,
  LayoutGrid,
  Eye,
  Zap,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import {
  useTableListCacheStore,
  getTableListCacheKey,
} from '../../stores/tableListCacheStore';
import { qualifyTable } from '../../api/queryBuilder';
import { useSchemaStore } from '../../stores/schemaStore';
import type { TableMetadata } from '../../types/dataTransfer';
import {
  openTableTab,
  openQueryTab,
} from '../sidebar/tabHelpers';
import { SketchTableIcon } from '../sidebar/ConnectionTreeNode';
import { useModalStore } from '../../stores/modalStore';
import { DropTableModal } from '../structure/DropTableModal';
import { TruncateTableModal } from '../structure/TruncateTableModal';
import { RenameTableModal } from '../structure/RenameTableModal';
import { TableMaintenanceModal } from '../structure/TableMaintenanceModal';
import { CreateViewModal } from '../structure/CreateViewModal';
import { CreateTriggerModal } from '../structure/CreateTriggerModal';
import { isTriggerSupportedForDriver } from '../structure/tabs/TriggersTab';
import {
  VIEW_MODE_STORAGE_KEY,
  loadInitialViewMode,
  type SortField,
  type SortOrder,
  type TableListViewMode,
} from './tableListUtils';
import { TableListGridView } from './TableListGridView';
import { TableListTableView } from './TableListTableView';
import {
  TableListContextMenu,
  type TableListContextMenuState,
} from './TableListContextMenu';

export {
  formatBytes,
  formatApproxRows,
  getTableHealthStatus,
  type TableListViewMode,
  type TableHealthStatus,
} from './tableListUtils';

export interface TableListTabProps {
  connectionId: string;
  databaseName?: string;
  schemaName?: string;
  driver?: string;
  theme?: import('../../types/theme').AppTheme;
  onOpenTable?: (tableName: string) => void;
  onOpenStructure?: (tableName: string) => void;
  onExportSql?: (tableName: string) => void;
  onExportData?: (tableName: string) => void;
  onImportSql?: (tableName: string) => void;
  onImportData?: (tableName: string) => void;
  onDropTable?: (tableName: string) => void;
  onTruncateTable?: (tableName: string) => void;
}

export const TableListTab: React.FC<TableListTabProps> = ({
  connectionId,
  databaseName,
  schemaName,
  driver: propDriver,
  theme: propTheme,
  onOpenTable,
  onOpenStructure,
  onExportSql,
  onExportData,
  onImportSql,
  onImportData,
  onDropTable,
  onTruncateTable,
}) => {
  const { t } = useTranslation();
  const connection = useConnectionStore(
    (s) => s.connections?.find((c) => c.id === connectionId)
  );
  const connectionName = connection?.name;
  const driver = connection?.driver || propDriver;
  const isReadOnly = Boolean(
    connection?.readOnly || (connection as { read_only?: boolean } | undefined)?.read_only
  );
  const isDark = propTheme
    ? propTheme === 'dark'
    : typeof document !== 'undefined'
    ? document.documentElement.classList.contains('dark')
    : true;
  const isWarmPaper =
    propTheme === 'warm-paper' ||
    (typeof document !== 'undefined' &&
      document.documentElement.getAttribute('data-theme') === 'warm-paper');
  const theme = isDark ? 'dark' : 'light';

  const renderTableIcon = useCallback(
    (name: string, selected = false) => {
      if (isWarmPaper) {
        return <SketchTableIcon name={name} />;
      }
      return (
        <TableIcon
          className={`w-4 h-4 shrink-0 ${selected ? 'text-white' : 'text-emerald-400'}`}
        />
      );
    },
    [isWarmPaper]
  );

  const cacheKey = getTableListCacheKey(connectionId, schemaName, databaseName);
  const cachedEntry = useTableListCacheStore((s) => s.entries[cacheKey]);
  const setCachedTables = useTableListCacheStore((s) => s.setCachedTables);

  const [tables, setTables] = useState<TableMetadata[]>(() => cachedEntry?.tables ?? []);
  const [loading, setLoading] = useState<boolean>(() => !cachedEntry);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc');
  const [viewMode, setViewMode] = useState<TableListViewMode>(loadInitialViewMode);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [anchorTable, setAnchorTable] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [contextMenu, setContextMenu] = useState<TableListContextMenuState | null>(null);

  // Active modals state
  const [activeRenameTable, setActiveRenameTable] = useState<string | null>(null);
  const [activeMaintenanceTable, setActiveMaintenanceTable] = useState<string | null>(null);
  const [activeDropTable, setActiveDropTable] = useState<string | null>(null);
  const [activeTruncateTable, setActiveTruncateTable] = useState<string | null>(null);
  const [isCreateViewOpen, setIsCreateViewOpen] = useState(false);
  const [isCreateTriggerOpen, setIsCreateTriggerOpen] = useState(false);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const fetchTables = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await dbApi.getTableListMetadata(
        connectionId,
        schemaName,
        ...(databaseName ? [databaseName] : [])
      );
      setTables(data);
      setCachedTables(connectionId, schemaName, data, databaseName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [connectionId, schemaName, databaseName, setCachedTables]);

  const handleOpenData = useCallback(
    (tableName: string) => {
      if (onOpenTable) {
        onOpenTable(tableName);
      } else {
        openTableTab({
          connectionId,
          tableName,
          schemaName,
          ...(databaseName ? { databaseName } : {}),
          viewMode: 'data',
        });
      }
    },
    [onOpenTable, connectionId, schemaName, databaseName]
  );

  const handleOpenStructure = useCallback(
    (tableName: string) => {
      if (onOpenStructure) {
        onOpenStructure(tableName);
      } else {
        openTableTab({
          connectionId,
          tableName,
          schemaName,
          ...(databaseName ? { databaseName } : {}),
          viewMode: 'structure',
        });
      }
    },
    [onOpenStructure, connectionId, schemaName, databaseName]
  );

  const handleTriggerExportSql = useCallback(
    (tableName: string) => {
      if (onExportSql) {
        onExportSql(tableName);
      } else {
        useModalStore.getState().openTransferModal({
          type: 'exportSql',
          connectionId,
          tableName,
          ...(databaseName ? { databaseName } : {}),
          schemaName,
        });
      }
      setContextMenu(null);
    },
    [onExportSql, connectionId, databaseName, schemaName]
  );

  const handleTriggerExportSelectedSql = useCallback(
    (names: string[]) => {
      useModalStore.getState().openTransferModal({
        type: 'exportSql',
        connectionId,
        tableNames: names,
        ...(databaseName ? { databaseName } : {}),
        schemaName,
      });
      setContextMenu(null);
    },
    [connectionId, databaseName, schemaName]
  );

  const handleTriggerExportData = useCallback(
    (tableName: string) => {
      if (onExportData) {
        onExportData(tableName);
      } else {
        useModalStore.getState().openTransferModal({
          type: 'export',
          connectionId,
          tableName,
          schemaName,
          driver,
        });
      }
      setContextMenu(null);
    },
    [onExportData, connectionId, schemaName, driver]
  );

  const handleTriggerImportSql = useCallback(
    (tableName: string) => {
      if (onImportSql) {
        onImportSql(tableName);
      } else {
        useModalStore.getState().openTransferModal({
          type: 'importSql',
          connectionId,
          ...(databaseName ? { databaseName } : {}),
          schemaName,
          onSuccess: () => {
            void fetchTables();
            void useSchemaStore.getState().fetchSchema(connectionId);
            void useSchemaStore.getState().fetchSchemaTree(connectionId);
          },
        });
      }
      setContextMenu(null);
    },
    [onImportSql, connectionId, databaseName, schemaName, fetchTables]
  );

  const handleTriggerImportData = useCallback(
    async (tableName: string) => {
      setContextMenu(null);
      if (onImportData) {
        onImportData(tableName);
        return;
      }
      try {
        const d = (driver || '').toLowerCase();
        const isMssql = d === 'mssql' || d === 'sqlserver';
        const qualified = qualifyTable(tableName, schemaName, driver);
        const sql = isMssql
          ? `SELECT TOP 0 * FROM ${qualified};`
          : `SELECT * FROM ${qualified} LIMIT 0;`;
        const res = await dbApi.executeMetadataQuery(connectionId, sql);
        const cols = (res.columns || []).map((c) => ({
          name: c.name,
          dataType: c.data_type,
        }));
        useModalStore.getState().openTransferModal({
          type: 'import',
          connectionId,
          tableName,
          tableColumns: cols,
          onImportSuccess: () => {
            void fetchTables();
          },
        });
      } catch {
        useModalStore.getState().openTransferModal({
          type: 'import',
          connectionId,
          tableName,
          tableColumns: [],
          onImportSuccess: () => {
            void fetchTables();
          },
        });
      }
    },
    [onImportData, driver, schemaName, connectionId, fetchTables]
  );

  const handleTriggerRenameTable = useCallback((tableName: string) => {
    setActiveRenameTable(tableName);
    setContextMenu(null);
  }, []);

  const handleTriggerMaintenance = useCallback((tableName: string) => {
    setActiveMaintenanceTable(tableName);
    setContextMenu(null);
  }, []);

  const handleTriggerDropTable = useCallback(
    (tableName: string) => {
      if (onDropTable) {
        onDropTable(tableName);
      } else {
        setActiveDropTable(tableName);
      }
      setContextMenu(null);
    },
    [onDropTable]
  );

  const handleTriggerTruncateTable = useCallback(
    (tableName: string) => {
      if (onTruncateTable) {
        onTruncateTable(tableName);
      } else {
        setActiveTruncateTable(tableName);
      }
      setContextMenu(null);
    },
    [onTruncateTable]
  );

  const handleQueryTable = useCallback(
    (tableName: string) => {
      openQueryTab({
        connectionId,
        connectionName: connectionName || tableName,
        schemaName,
        ...(databaseName ? { databaseName } : {}),
        tableName,
        driver,
      });
      setContextMenu(null);
    },
    [connectionId, connectionName, schemaName, databaseName, driver]
  );

  const handleViewObjectDdl = useCallback(
    async (tableName: string) => {
      setContextMenu(null);
      try {
        const ddl = await dbApi.getObjectDdl(
          connectionId,
          schemaName,
          tableName,
          'table',
          ...(databaseName ? [databaseName] : [])
        );
        openQueryTab({
          connectionId,
          connectionName: connectionName || tableName,
          schemaName,
          ...(databaseName ? { databaseName } : {}),
          tableName,
          driver,
          initialQuery: ddl,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        toast.error(`Failed to load DDL: ${msg}`);
      }
    },
    [connectionId, schemaName, databaseName, connectionName, driver]
  );

  const handleCopyName = useCallback((name: string) => {
    navigator.clipboard?.writeText(name);
    toast.success(`Copied "${name}" to clipboard`);
    setContextMenu(null);
  }, []);

  useEffect(() => {
    const handleGlobalRefresh = () => {
      const { tabs, activeTabId } = useTabStore.getState();
      const active = tabs.find((t) => t.id === activeTabId);
      if (
        active?.type === 'table-list' &&
        active.connectionId === connectionId &&
        (active.schemaName || '') === (schemaName || '') &&
        (active.databaseName || '') === (databaseName || '')
      ) {
        void fetchTables();
      }
    };
    window.addEventListener('datacore:refresh-active-tab', handleGlobalRefresh);
    return () => window.removeEventListener('datacore:refresh-active-tab', handleGlobalRefresh);
  }, [connectionId, schemaName, databaseName, fetchTables]);

  useEffect(() => {
    const existing = useTableListCacheStore.getState().entries[cacheKey];
    if (existing) {
      setTables(existing.tables);
      setLoading(false);
      setError(null);
      return;
    }
    void fetchTables();
  }, [connectionId, schemaName, databaseName, cacheKey, fetchTables]);

  const handleChangeViewMode = (mode: TableListViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const handleSort = useCallback((field: SortField) => {
    setSortField((prevField) => {
      if (prevField === field) {
        setSortOrder((prevOrder) => (prevOrder === 'asc' ? 'desc' : 'asc'));
        return prevField;
      }
      setSortOrder('asc');
      return field;
    });
  }, []);

  const filteredAndSortedTables = useMemo(() => {
    if (!tables) return [];
    return tables
      .filter((table) =>
        table.name.toLowerCase().includes(searchQuery.toLowerCase().trim())
      )
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === 'name') {
          cmp = a.name.localeCompare(b.name);
        } else if (sortField === 'approxRowCount') {
          cmp = (a.approxRowCount || 0) - (b.approxRowCount || 0);
        } else if (sortField === 'totalSizeBytes') {
          cmp = (a.totalSizeBytes || 0) - (b.totalSizeBytes || 0);
        } else if (sortField === 'engine') {
          cmp = (a.engine || '').localeCompare(b.engine || '');
        }
        return sortOrder === 'asc' ? cmp : -cmp;
      });
  }, [tables, searchQuery, sortField, sortOrder]);

  const handleRowClick = useCallback(
    (tableName: string, e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey) {
        setSelectedTables((prev) =>
          prev.includes(tableName) ? prev.filter((t) => t !== tableName) : [...prev, tableName]
        );
        setAnchorTable(tableName);
      } else if (e.shiftKey) {
        const names = filteredAndSortedTables.map((t) => t.name);
        const targetIdx = names.indexOf(tableName);
        const anchorIdx = anchorTable ? names.indexOf(anchorTable) : 0;
        const start = Math.min(anchorIdx === -1 ? 0 : anchorIdx, targetIdx);
        const end = Math.max(anchorIdx === -1 ? 0 : anchorIdx, targetIdx);
        if (targetIdx !== -1) {
          setSelectedTables(names.slice(start, end + 1));
        }
      } else {
        setSelectedTables([tableName]);
        setAnchorTable(tableName);
      }
    },
    [filteredAndSortedTables, anchorTable]
  );

  const handleRowContextMenu = useCallback(
    (table: TableMetadata, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setSelectedTables((prev) => {
        if (!prev.includes(table.name)) {
          setAnchorTable(table.name);
          return [table.name];
        }
        return prev;
      });
      setContextMenu({ mouseX: e.clientX, mouseY: e.clientY, table });
    },
    []
  );

  const handleCopySelectedNames = useCallback(
    (namesToCopy: string[]) => {
      if (namesToCopy.length === 0) return;
      const text = namesToCopy.join('\n');
      navigator.clipboard?.writeText(text);
      if (namesToCopy.length === 1) {
        toast.success(`Copied table name "${namesToCopy[0]}" to clipboard`);
      } else {
        toast.success(
          t('tableList.copiedMultipleNames', 'Copied {{count}} table names to clipboard', {
            count: namesToCopy.length,
          })
        );
      }
      setContextMenu(null);
    },
    [t]
  );

  const handleOpenSelectedTables = useCallback(
    (namesToOpen: string[]) => {
      for (const name of namesToOpen) {
        handleOpenData(name);
      }
      setContextMenu(null);
    },
    [handleOpenData]
  );

  const handleEditSelectedStructures = useCallback(
    (namesToEdit: string[]) => {
      for (const name of namesToEdit) {
        handleOpenStructure(name);
      }
      setContextMenu(null);
    },
    [handleOpenStructure]
  );

  const handleQuerySelectedTables = useCallback(
    (namesToQuery: string[]) => {
      const sql = namesToQuery
        .map((name) => `SELECT * FROM ${qualifyTable(name, schemaName, driver)} LIMIT 100;`)
        .join('\n');
      openQueryTab({
        connectionId,
        connectionName: connectionName || `${namesToQuery.length} Tables`,
        schemaName,
        ...(databaseName ? { databaseName } : {}),
        driver,
        initialQuery: `${sql}\n`,
      });
      setContextMenu(null);
    },
    [connectionId, connectionName, schemaName, databaseName, driver]
  );

  const handleViewSelectedDdl = useCallback(
    async (namesToView: string[]) => {
      setContextMenu(null);
      try {
        const ddls = await Promise.all(
          namesToView.map((name) =>
            dbApi.getObjectDdl(
              connectionId,
              schemaName,
              name,
              'table',
              ...(databaseName ? [databaseName] : [])
            )
          )
        );
        openQueryTab({
          connectionId,
          connectionName: connectionName || `${namesToView.length} Tables`,
          schemaName,
          ...(databaseName ? { databaseName } : {}),
          driver,
          initialQuery: ddls.filter(Boolean).join('\n\n'),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        toast.error(`Failed to load DDL: ${msg}`);
      }
    },
    [connectionId, schemaName, databaseName, connectionName, driver]
  );

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const isInput =
      target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }

    if (isInput) {
      if (e.key === 'Escape') {
        (target as HTMLElement).blur();
        containerRef.current?.focus();
      }
      return;
    }

    if (e.key === 'Escape') {
      if (contextMenu) {
        setContextMenu(null);
      } else if (selectedTables.length > 0) {
        setSelectedTables([]);
      }
      return;
    }

    const names = filteredAndSortedTables.map((t) => t.name);
    if (names.length === 0) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelectedTables(names);
      setAnchorTable(names[0]);
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      if (selectedTables.length > 0) {
        e.preventDefault();
        handleCopySelectedNames(selectedTables);
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const currentLast = selectedTables[selectedTables.length - 1];
      const currentIdx = currentLast ? names.indexOf(currentLast) : -1;
      const nextIdx =
        e.key === 'ArrowDown'
          ? currentIdx < names.length - 1
            ? currentIdx + 1
            : 0
          : currentIdx > 0
          ? currentIdx - 1
          : names.length - 1;
      const nextName = names[nextIdx];
      if (e.shiftKey && anchorTable) {
        const anchorIdx = names.indexOf(anchorTable);
        const start = Math.min(anchorIdx === -1 ? 0 : anchorIdx, nextIdx);
        const end = Math.max(anchorIdx === -1 ? 0 : anchorIdx, nextIdx);
        setSelectedTables(names.slice(start, end + 1));
      } else {
        setSelectedTables([nextName]);
        setAnchorTable(nextName);
      }
      return;
    }

    if (e.key === 'Enter' && selectedTables.length > 0) {
      e.preventDefault();
      handleOpenSelectedTables(selectedTables);
      return;
    }

    if (!isReadOnly && (e.key === 'Delete' || e.key === 'Backspace') && selectedTables.length === 1) {
      e.preventDefault();
      handleTriggerDropTable(selectedTables[0]);
    }
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleContainerKeyDown}
      data-testid="table-list-container"
      className="flex flex-col h-full font-sans select-none outline-none bg-[var(--bg-grid)] text-[var(--text)]"
    >
      {/* Top Action & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2 border-b transition-colors bg-[var(--bg-panel)] border-[var(--border)]">
        <div className="flex items-center gap-2 min-w-0">
          <Database className="w-4 h-4 shrink-0 text-[var(--accent)]" />
          <span className="font-semibold text-xs text-[var(--text)] whitespace-nowrap truncate">
            {schemaName ? `${schemaName} Tables` : 'Tables'}
          </span>
          <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-toolbar)] text-[var(--text-muted)] font-medium whitespace-nowrap shrink-0">
            {filteredAndSortedTables.length === 1
              ? t('tableList.tableCount', { count: 1 })
              : t('tableList.tableCount_plural', { count: filteredAndSortedTables.length })}
          </span>
          {selectedTables.length > 0 && (
            <span
              data-testid="table-list-selected-badge"
              className="text-[11px] px-2 py-0.5 rounded bg-[var(--sel)] text-[var(--text)] font-medium whitespace-nowrap shrink-0"
            >
              {t('tableList.selectedCount', '{{count}} selected', { count: selectedTables.length })}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {/* View Mode Switcher */}
          <div
            role="group"
            aria-label={t('tableList.viewModeLabel', 'View Mode')}
            className="inline-flex items-center h-7 rounded border p-0.5 bg-[var(--bg-toolbar)] border-[var(--border)] shrink-0"
          >
            {([
              { id: 'table', icon: List, label: t('tableList.viewTable', 'List') },
              { id: 'grid', icon: LayoutGrid, label: t('tableList.viewGrid', 'Grid') },
            ] as const).map(({ id, icon: Icon, label }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`view-mode-${id}`}
                  aria-pressed={active}
                  onClick={() => handleChangeViewMode(id)}
                  title={label}
                  className={`inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[var(--bg-grid)] text-[var(--accent)] shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden md:inline">{label}</span>
                </button>
              );
            })}
          </div>

          <div className="relative shrink-0">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder={t('tableList.searchPlaceholder', 'Search tables...')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`h-7 text-xs pl-8 ${searchQuery ? 'pr-7' : 'pr-3'} rounded border focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus:border-[var(--accent)] w-40 lg:w-48 transition-colors bg-[var(--bg-input)] text-[var(--text)] border-[var(--border)] placeholder-[var(--text-muted)]`}
            />
            {searchQuery && (
              <button
                type="button"
                data-testid="table-list-search-clear-btn"
                onClick={() => setSearchQuery('')}
                aria-label={t('common.clear', 'Clear')}
                title={t('common.clear', 'Clear')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => {
              if (!isReadOnly) setIsCreateViewOpen(true);
            }}
            data-testid="table-list-new-view-btn"
            title={
              isReadOnly
                ? t('tableList.readOnlyDisabled', 'Disabled in Read-Only mode')
                : t('sidebar.contextMenu.newView', 'New View...')
            }
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded border border-[var(--border)] bg-[var(--btn-bg)]/80 hover:bg-[var(--btn-bg)] text-[var(--text)] text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Eye className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
            <span>{t('tableList.newViewBtn', '+ View')}</span>
          </button>

          {isTriggerSupportedForDriver(driver) && (
            <button
              type="button"
              disabled={isReadOnly}
              onClick={() => {
                if (!isReadOnly) setIsCreateTriggerOpen(true);
              }}
              data-testid="table-list-new-trigger-btn"
              title={
                isReadOnly
                  ? t('tableList.readOnlyDisabled', 'Disabled in Read-Only mode')
                  : t('sidebar.contextMenu.newTrigger', 'New Trigger...')
              }
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded border border-[var(--border)] bg-[var(--btn-bg)]/80 hover:bg-[var(--btn-bg)] text-[var(--text)] text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Zap className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>{t('tableList.newTriggerBtn', '+ Trigger')}</span>
            </button>
          )}

          <button
            onClick={fetchTables}
            disabled={loading}
            title={t('tableList.refreshTooltip', 'Refresh tables metadata')}
            aria-label={t('tableList.refreshTooltip', 'Refresh tables metadata')}
            className="inline-flex items-center justify-center h-7 w-7 rounded border border-[var(--border)] bg-[var(--btn-bg)]/80 hover:bg-[var(--btn-bg)] transition-colors disabled:opacity-50 text-[var(--text)] shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div
        className="flex-1 overflow-auto"
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ mouseX: e.clientX, mouseY: e.clientY, table: null });
        }}
      >
        {loading && tables.length === 0 ? (
          <div className="flex items-center justify-center h-full text-xs text-[var(--text-muted)] gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-[var(--accent)]" />
            <span>{t('tableList.loading', 'Loading tables metadata...')}</span>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center h-full p-4 text-center">
            <p className="text-xs text-[var(--danger)] mb-2">{t('tableList.failedToLoad', 'Failed to load tables: {{error}}', { error })}</p>
            <button
              onClick={fetchTables}
              className="px-3 py-1 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs rounded transition-colors"
            >
              {t('tableList.retry', 'Retry')}
            </button>
          </div>
        ) : filteredAndSortedTables.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-xs text-[var(--text-muted)] p-4">
            <TableIcon className="w-8 h-8 text-[var(--text-muted)] opacity-50 mb-2 stroke-1" />
            <p>{searchQuery ? t('tableList.noTablesMatch', 'No tables match your search.') : t('tableList.noTablesFound', 'No tables found in this schema.')}</p>
          </div>
        ) : viewMode === 'grid' ? (
          <TableListGridView
            tables={filteredAndSortedTables}
            selectedTables={selectedTables}
            renderTableIcon={renderTableIcon}
            onRowClick={handleRowClick}
            onRowContextMenu={handleRowContextMenu}
            onOpenData={handleOpenData}
            onOpenStructure={handleOpenStructure}
            onTriggerRenameTable={handleTriggerRenameTable}
            onTriggerMaintenance={handleTriggerMaintenance}
          />
        ) : (
          <TableListTableView
            tables={filteredAndSortedTables}
            selectedTables={selectedTables}
            sortField={sortField}
            sortOrder={sortOrder}
            renderTableIcon={renderTableIcon}
            onSort={handleSort}
            onRowClick={handleRowClick}
            onRowContextMenu={handleRowContextMenu}
            onOpenData={handleOpenData}
            onOpenStructure={handleOpenStructure}
            onTriggerRenameTable={handleTriggerRenameTable}
            onTriggerMaintenance={handleTriggerMaintenance}
          />
        )}
      </div>

      {/* Subtle Keyboard Shortcuts Footer */}
      <div className="hidden sm:flex items-center justify-between px-4 py-1.5 border-t border-[var(--border)] bg-[var(--bg-panel)] text-[11px] text-[var(--text-muted)] shrink-0">
        <span>{t('tableList.shortcutsHint', '⌘A Select All / ⌘C Copy / ↑↓ Navigate / Enter Open')}</span>
      </div>

      {/* Table Context Menu */}
      {contextMenu && (
        <TableListContextMenu
          contextMenu={contextMenu}
          schemaName={schemaName}
          selectedTables={selectedTables}
          isReadOnly={isReadOnly}
          theme={theme}
          onClose={closeContextMenu}
          onRefresh={fetchTables}
          onCopyName={handleCopyName}
          onCopySelectedNames={handleCopySelectedNames}
          onOpenData={handleOpenData}
          onOpenStructure={handleOpenStructure}
          onOpenSelectedTables={handleOpenSelectedTables}
          onEditSelectedStructures={handleEditSelectedStructures}
          onQueryTable={handleQueryTable}
          onQuerySelectedTables={handleQuerySelectedTables}
          onViewObjectDdl={handleViewObjectDdl}
          onViewSelectedDdl={handleViewSelectedDdl}
          onTriggerImportData={handleTriggerImportData}
          onTriggerExportData={handleTriggerExportData}
          onTriggerExportSql={handleTriggerExportSql}
          onTriggerExportSelectedSql={handleTriggerExportSelectedSql}
          onTriggerImportSql={handleTriggerImportSql}
          onTriggerRenameTable={handleTriggerRenameTable}
          onTriggerMaintenance={handleTriggerMaintenance}
          onTriggerTruncateTable={handleTriggerTruncateTable}
          onTriggerDropTable={handleTriggerDropTable}
        />
      )}

      {/* Internal Modals */}
      {activeRenameTable && (
        <RenameTableModal
          isOpen={true}
          tableName={activeRenameTable}
          schemaName={schemaName}
          databaseName={databaseName}
          connectionId={connectionId}
          driver={driver}
          onClose={() => setActiveRenameTable(null)}
          onSuccess={() => {
            void fetchTables();
            void useSchemaStore.getState().fetchSchema(connectionId);
            void useSchemaStore.getState().fetchSchemaTree(connectionId);
          }}
        />
      )}

      {activeMaintenanceTable && (
        <TableMaintenanceModal
          isOpen={true}
          tableName={activeMaintenanceTable}
          schemaName={schemaName}
          databaseName={databaseName}
          connectionId={connectionId}
          driver={driver}
          onClose={() => setActiveMaintenanceTable(null)}
          onSuccess={() => {
            void fetchTables();
          }}
        />
      )}

      {activeTruncateTable && (
        <TruncateTableModal
          isOpen={true}
          tableName={activeTruncateTable}
          schemaName={schemaName}
          databaseName={databaseName}
          connectionId={connectionId}
          driver={driver}
          onClose={() => setActiveTruncateTable(null)}
          onSuccess={() => {
            void fetchTables();
            void useSchemaStore.getState().fetchSchema(connectionId);
            void useSchemaStore.getState().fetchSchemaTree(connectionId);
          }}
        />
      )}

      {activeDropTable && (
        <DropTableModal
          isOpen={true}
          tableName={activeDropTable}
          schemaName={schemaName}
          databaseName={databaseName}
          connectionId={connectionId}
          driver={driver}
          onClose={() => setActiveDropTable(null)}
          onSuccess={() => {
            void fetchTables();
            void useSchemaStore.getState().fetchSchema(connectionId);
            void useSchemaStore.getState().fetchSchemaTree(connectionId);
          }}
        />
      )}

      {isCreateViewOpen && (
        <CreateViewModal
          isOpen={true}
          connectionId={connectionId}
          schemaName={schemaName}
          databaseName={databaseName}
          driver={driver}
          onClose={() => setIsCreateViewOpen(false)}
          onSuccess={() => {
            void fetchTables();
          }}
        />
      )}

      {isCreateTriggerOpen && (
        <CreateTriggerModal
          isOpen={true}
          connectionId={connectionId}
          schemaName={schemaName}
          databaseName={databaseName}
          driver={driver}
          availableTables={tables.map((tbl) => tbl.name)}
          onClose={() => setIsCreateTriggerOpen(false)}
          onSuccess={() => {
            void fetchTables();
          }}
        />
      )}
    </div>
  );
};
