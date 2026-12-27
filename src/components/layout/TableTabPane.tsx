import React, { useMemo, useCallback, Suspense, lazy } from 'react';
import type { EditableGridCell, Item } from '@glideapps/glide-data-grid';
import { Database, AlertTriangle, X } from 'lucide-react';
import { DataGrid } from '../grid/DataGrid';
import { escapeIdentifier, formatTableName } from '../grid/tableEditHelpers';
import { buildSqlWhereClause } from '../grid/filterUtils';
import { DisconnectedTableScreen } from '../table/DisconnectedTableScreen';
import { TableModeSwitcher } from '../table/TableModeSwitcher';
import { detectErrorType } from '../../utils/sqlErrorParser';
import type { TableTabState } from './useTableTabData';
import type { ConnectionConfig, Tab, TableFilterState, TableSortState } from '../../types/db';
import { normalizeSortState } from '../../types/db';
import type { AppTheme } from '../../types/theme';

const TableStructureEditor = lazy(() =>
  import('../structure/TableStructureEditor').then((m) => ({ default: m.TableStructureEditor }))
);

interface TableTabPaneProps {
  activeTab: Tab;
  connection: ConnectionConfig | undefined;
  isConnected: boolean;
  isConnecting: boolean;
  theme: AppTheme;
  currentMode: 'data' | 'structure';
  tableState: TableTabState | undefined;
  statusMessage: { type: 'success' | 'error'; text: string } | undefined;
  onModeChange: (tabId: string, mode: 'data' | 'structure') => void;
  onConnectTab: (tab: Tab) => void;
  onCloseTab: (tabId: string) => void;
  onLoadTableData: (
    tab: Tab,
    page: number,
    pageSize: number,
    overrideFilter?: TableFilterState,
    overrideSort?: TableSortState
  ) => void;
  onExactCount: (tab: Tab) => void;
  onLoadKeysetPage: (tab: Tab, page: number, pageSize: number, dir: 'next' | 'prev') => void;
  onLoadMoreLazyRows: (tab: Tab) => Promise<void>;
  onToggleLazyAll: (tab: Tab, enabled: boolean) => void;
  onTogglePaginationMode: (tab: Tab) => void;
  onCellEdited: (cellCoord: Item, newValueCell: EditableGridCell) => Promise<void>;
  onRowDelete: (rowIndex: number) => Promise<void>;
  onRowsDelete: (rowIndices: number[]) => Promise<void>;
  onAddRow: () => void;
  onCommitChanges: (tableKey: string) => Promise<void>;
  onUpdateTab: (tabId: string, patch: Partial<Tab>) => void;
  onNavigateToRecord?: (foreignTable: string, foreignColumn: string, value: unknown) => void;
}

export const TableTabPane: React.FC<TableTabPaneProps> = React.memo(function TableTabPane({
  activeTab,
  connection,
  isConnected,
  isConnecting,
  theme,
  currentMode,
  tableState,
  statusMessage,
  onModeChange,
  onConnectTab,
  onCloseTab,
  onLoadTableData,
  onExactCount,
  onLoadKeysetPage,
  onLoadMoreLazyRows,
  onToggleLazyAll,
  onTogglePaginationMode,
  onCellEdited,
  onRowDelete,
  onRowsDelete,
  onAddRow,
  onCommitChanges,
  onUpdateTab,
  onNavigateToRecord,
}) {
  const isTabLoaded = Boolean(activeTab.isLoaded);

  const initialQuery = useMemo(() => {
    const tblName = activeTab.tableName;
    if (!tblName) return undefined;
    const tabDriver = connection?.driver ?? 'postgres';
    const fState = activeTab.filterState;
    const sRules = normalizeSortState(activeTab.sortState);
    const whereClause =
      fState && fState.enabled && fState.conditions.length > 0
        ? buildSqlWhereClause(fState.conditions, fState.conjunction, tabDriver)
        : '';
    const hasOrder = sRules.length > 0;
    if (!whereClause && !hasOrder) return undefined;
    const fullTable = formatTableName(tblName, activeTab.schemaName, tabDriver);
    const orderClause = hasOrder
      ? ` ORDER BY ${sRules
          .map(
            (r) =>
              `${escapeIdentifier(r.column, tabDriver)} ${
                r.direction === 'DESC' ? 'DESC' : 'ASC'
              }`
          )
          .join(', ')}`
      : '';
    return `SELECT * FROM ${fullTable}${whereClause ? ` WHERE ${whereClause}` : ''}${orderClause}`;
  }, [activeTab.filterState, activeTab.schemaName, activeTab.sortState, activeTab.tableName, connection?.driver]);

  const handleModeChange = useCallback(
    (mode: 'data' | 'structure') => {
      onModeChange(activeTab.id, mode);
    },
    [activeTab.id, onModeChange]
  );

  const handleExactCount = useCallback(() => {
    onExactCount(activeTab);
  }, [activeTab, onExactCount]);

  const handleToggleLazyAll = useCallback(
    (enabled: boolean) => {
      onToggleLazyAll(activeTab, enabled);
    },
    [activeTab, onToggleLazyAll]
  );

  const handleLoadMoreLazy = useCallback(() => {
    void onLoadMoreLazyRows(activeTab);
  }, [activeTab, onLoadMoreLazyRows]);

  const handleTogglePaginationMode = useCallback(() => {
    onTogglePaginationMode(activeTab);
  }, [activeTab, onTogglePaginationMode]);

  const handlePageChange = useCallback(
    (newPage: number) => {
      const size = tableState?.pageSize ?? 100;
      if (tableState?.paginationMode === 'keyset') {
        const dir = newPage < (tableState?.page ?? 1) ? 'prev' : 'next';
        onLoadKeysetPage(activeTab, newPage, size, dir);
      } else {
        onLoadTableData(activeTab, newPage, size);
      }
    },
    [activeTab, onLoadKeysetPage, onLoadTableData, tableState?.page, tableState?.pageSize, tableState?.paginationMode]
  );

  const handlePageSizeChange = useCallback(
    (newSize: number) => {
      onLoadTableData(activeTab, 1, newSize);
    },
    [activeTab, onLoadTableData]
  );

  const handleRefresh = useCallback(() => {
    onLoadTableData(activeTab, tableState?.page ?? 1, tableState?.pageSize ?? 100);
  }, [activeTab, onLoadTableData, tableState?.page, tableState?.pageSize]);

  const handleFilterChange = useCallback(
    (newFilter: TableFilterState) => {
      onUpdateTab(activeTab.id, { filterState: newFilter });
    },
    [activeTab.id, onUpdateTab]
  );

  const handleApplyFilter = useCallback(() => {
    onLoadTableData(activeTab, 1, tableState?.pageSize ?? 100);
  }, [activeTab, onLoadTableData, tableState?.pageSize]);

  const handleClearFilter = useCallback(() => {
    const cleared: TableFilterState = {
      enabled: false,
      conjunction: 'AND',
      conditions: [
        {
          id: 'c1',
          column: tableState?.data?.columns?.[0]?.name || '',
          operator: '=',
          value: '',
        },
      ],
    };
    onUpdateTab(activeTab.id, { filterState: cleared });
    onLoadTableData(activeTab, 1, tableState?.pageSize ?? 100, cleared);
  }, [activeTab, onLoadTableData, onUpdateTab, tableState?.data?.columns, tableState?.pageSize]);

  const handleSortChange = useCallback(
    (newSort: TableSortState | undefined) => {
      onUpdateTab(activeTab.id, { sortState: newSort });
      onLoadTableData(activeTab, 1, tableState?.pageSize ?? 100, undefined, newSort);
    },
    [activeTab, onLoadTableData, onUpdateTab, tableState?.pageSize]
  );

  const handleColumnResize = useCallback(
    (colId: string, newWidth: number) => {
      onUpdateTab(activeTab.id, {
        columnWidths: {
          ...(activeTab.columnWidths || {}),
          [colId]: newWidth,
        },
      });
    },
    [activeTab.columnWidths, activeTab.id, onUpdateTab]
  );

  if (!isConnected || !isTabLoaded) {
    return (
      <DisconnectedTableScreen
        tableName={activeTab.tableName || activeTab.title}
        connectionId={activeTab.connectionId}
        connectionName={connection?.name}
        schemaName={activeTab.schemaName}
        driver={connection?.driver}
        host={connection?.host}
        port={connection?.port}
        filepath={connection?.driver === 'sqlite' ? connection?.database : undefined}
        database={connection?.database}
        theme={theme}
        isConnecting={isConnecting}
        isConnectionActive={isConnected}
        onConnect={() => onConnectTab(activeTab)}
        onClose={() => onCloseTab(activeTab.id)}
      />
    );
  }

  const tableError = tableState?.error;
  const isTableNotFound = Boolean(
    tableError &&
      (detectErrorType(tableError) === 'Undefined Table' ||
        tableError.toLowerCase().includes('no such table') ||
        tableError.toLowerCase().includes('does not exist') ||
        tableError.toLowerCase().includes("doesn't exist"))
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Table Sub-header: Rendered in Data view; in Structure view, TableStructureEditor renders its unified Tier 1 bar */}
      {currentMode === 'data' && (
        <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-line bg-panel text-xs flex-shrink-0 select-none min-w-0">
          <TableModeSwitcher currentMode={currentMode} onModeChange={handleModeChange} />

          <div className="flex items-center gap-1.5 text-[11px] font-mono min-w-0 overflow-hidden">
            <Database className={`w-3.5 h-3.5 shrink-0 ${theme === 'warm-paper' ? 'text-[#4d8b55]' : 'text-blue-500'}`} />
            <span className="font-semibold text-gray-800 dark:text-gray-200 truncate min-w-0">
              {connection?.name || 'Server'}
            </span>
            <span className="text-gray-400 shrink-0">›</span>
            <span className="text-gray-600 dark:text-gray-400 truncate min-w-0">
              {activeTab.schemaName || connection?.database || 'default'}
            </span>
            <span className="text-gray-400 shrink-0">›</span>
            <span className="font-semibold text-gray-900 dark:text-white shrink-0 max-w-[160px] truncate">
              {activeTab.tableName}
            </span>
            {connection?.driver && (
              <span className="ml-1 px-1.5 py-0.5 rounded text-[10px] uppercase font-sans font-semibold bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-300 shrink-0">
                {connection.driver}
              </span>
            )}
          </div>
        </div>
      )}

      {currentMode === 'data' ? (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {isTableNotFound && (
            <div
              data-testid="table-dropped-data-banner"
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800/80 text-amber-900 dark:text-amber-200 font-sans shrink-0 shadow-sm"
            >
              <div className="flex items-center space-x-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  Table <strong className="font-semibold font-mono">&quot;{activeTab.tableName}&quot;</strong> no longer exists in database. Showing cached snapshot.
                </span>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onLoadTableData(activeTab, 1, tableState?.pageSize ?? 100)}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-amber-200 dark:bg-amber-900/80 text-amber-950 dark:text-amber-100 hover:bg-amber-300 dark:hover:bg-amber-800 transition-colors"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => onCloseTab(activeTab.id)}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-red-600 hover:bg-red-500 text-white shadow-sm transition-colors flex items-center space-x-1"
                >
                  <X className="w-3 h-3" />
                  <span>Close Tab</span>
                </button>
              </div>
            </div>
          )}
          {tableError && !isTableNotFound && (
            <div
              role="alert"
              data-testid="table-error-banner"
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs bg-red-500/10 border-b border-red-500/30 text-danger font-sans shrink-0"
            >
              <div className="flex items-center space-x-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="truncate" title={tableError}>
                  {tableError}
                </span>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                {activeTab.filterState?.enabled && (
                  <button
                    type="button"
                    onClick={handleClearFilter}
                    className="px-2.5 py-1 rounded text-xs font-medium bg-[var(--btn-bg)] text-text border border-line hover:opacity-90 transition-colors"
                  >
                    Clear Filter
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-danger text-white hover:opacity-90 transition-colors"
                >
                  Retry
                </button>
              </div>
            </div>
          )}
          <DataGrid
            data={tableState?.data ?? null}
            isLoading={tableState?.loading}
            page={tableState?.page ?? 1}
            pageSize={tableState?.pageSize ?? 100}
            totalRows={tableState?.totalRows ?? 0}
            isApproximateCount={tableState?.isApproximateCount}
            isCountingExact={tableState?.isCountingExact}
            onExactCount={handleExactCount}
            paginationMode={tableState?.paginationMode ?? 'offset'}
            canUseKeyset={(tableState?.keyColumns?.length ?? 0) > 0}
            hasMoreKeyset={tableState?.hasMoreKeyset}
            isLazyAll={Boolean(tableState?.lazyAll)}
            hasMoreLazy={Boolean(tableState?.hasMoreLazy)}
            isLoadingMore={Boolean(tableState?.isLoadingMore)}
            onToggleLazyAll={handleToggleLazyAll}
            onLoadMoreLazy={handleLoadMoreLazy}
            onTogglePaginationMode={handleTogglePaginationMode}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
            onRefresh={handleRefresh}
            theme={theme}
            isReadOnly={Boolean(connection?.readOnly || connection?.read_only)}
            isEditable={true}
            onCellEdited={onCellEdited}
            onRowDelete={onRowDelete}
            onRowsDelete={onRowsDelete}
            onAddRow={onAddRow}
            statusMessage={statusMessage}
            filterState={activeTab.filterState}
            onFilterChange={handleFilterChange}
            onApplyFilter={handleApplyFilter}
            onClearFilter={handleClearFilter}
            sortState={activeTab.sortState}
            onSortChange={handleSortChange}
            columnWidths={activeTab.columnWidths}
            onColumnResize={handleColumnResize}
            driver={connection?.driver}
            connectionId={activeTab.connectionId}
            schemaName={activeTab.schemaName}
            tableName={activeTab.tableName}
            initialQuery={initialQuery}
            tabId={activeTab.id}
            onCommitChanges={onCommitChanges}
            foreignKeys={tableState?.foreignKeys}
            onNavigateToRecord={onNavigateToRecord}
          />
        </div>
      ) : (
        <Suspense fallback={null}>
          <TableStructureEditor
            tabId={activeTab.id}
            connectionId={activeTab.connectionId}
            tableName={activeTab.tableName || activeTab.title}
            schemaName={activeTab.schemaName}
            databaseName={activeTab.databaseName}
            driver={connection?.driver}
            theme={theme}
            currentMode={currentMode}
            onModeChange={handleModeChange}
            onStructureChanged={handleRefresh}
            onCloseTab={() => onCloseTab(activeTab.id)}
          />
        </Suspense>
      )}
    </div>
  );
});
