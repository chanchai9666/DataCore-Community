import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import DataEditor, {
  GridCell,
  Item,
  GridSelection,
  CompactSelection,
  GridCellKind,
  type GridColumn,
  type EditableGridCell,
} from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { Eye, Loader2, Database, CheckCircle2, AlertCircle, Filter, Download, X, RefreshCw } from 'lucide-react';
import { createGridCellProjector } from './gridCellProjection';
import {
  computeGridSelectionTelemetry,
  createChunkedSelectionTelemetry,
  estimateSelectedCellCount,
  TELEMETRY_SYNC_CELL_THRESHOLD,
  type SelectionTelemetry,
} from './selectionMetrics';
import { QueryResult, CellValue, TableFilterState, TableSortState } from '../../types/db';
import { useGridSortFilter } from './useGridSortFilter';
import { DataGridFooter } from './DataGridFooter';
import { RecordFormView } from './RecordFormView';
import { getGridTheme } from './gridTheme';
import { type AppTheme, isDarkTheme } from '../../types/theme';
import { useDensity } from '../../hooks/useDensity';
import {
  usePendingChangesStore,
  buildTableKey,
  computeRowKey,
} from '../../stores/pendingChangesStore';
import { useStatusStore } from '../../stores/statusStore';
import { useConnectionStore } from '../../stores/connectionStore';
import {
  createGridColumns,
  computeInitialColumnWidth,
  extractCellValue,
} from './gridUtils';
import { sanitizeEditedCellValue } from './tableEditHelpers';
import { showConfirmDialog } from '../../utils/dialog';
import { toast } from 'sonner';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { useModalStore } from '../../stores/modalStore';
import {
  buildWhereClause,
  findPrimaryKeyIndexes,
  qualifyTable,
  quoteIdentifier,
  type TableForeignKeyStructure,
} from '../../api/queryBuilder';
import { dbApi } from '../../api/db';
import { isTruncatedCellValue } from './cellDetailHelpers';
import { useGridClipboard } from './useGridClipboard';
import { GridCellContextMenuContent } from './GridCellContextMenuContent';
import {
  GridHeaderContextMenu,
  type GridHeaderContextMenuState,
} from './GridHeaderContextMenu';

export const LAZY_AUTO_LOAD_SOFT_CAP = 100_000;

export interface DataGridProps {
  data: QueryResult | null;
  isLoading?: boolean;
  loadingText?: string;
  page?: number;
  pageSize?: number;
  totalRows?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  isApproximateCount?: boolean;
  onExactCount?: () => void;
  isCountingExact?: boolean;
  paginationMode?: 'offset' | 'keyset';
  canUseKeyset?: boolean;
  onTogglePaginationMode?: () => void;
  hasMoreKeyset?: boolean;
  isLazyAll?: boolean;
  hasMoreLazy?: boolean;
  isLoadingMore?: boolean;
  onToggleLazyAll?: (enabled: boolean) => void;
  onLoadMoreLazy?: () => void;
  onRefresh?: () => void;
  onCellEdited?: (cell: readonly [number, number], newValue: EditableGridCell) => void;
  onRowDelete?: (rowIndex: number) => void;
  onRowsDelete?: (rowIndices: number[]) => void;
  onAddRow?: () => void;
  isEditable?: boolean;
  isReadOnly?: boolean;
  statusMessage?: { type: 'success' | 'error'; text: string } | null;
  theme?: AppTheme;
  filterState?: TableFilterState;
  onFilterChange?: (state: TableFilterState) => void;
  onApplyFilter?: () => void;
  onClearFilter?: () => void;
  isFilterOpen?: boolean;
  onToggleFilter?: () => void;
  driver?: string;
  sortState?: TableSortState;
  onSortChange?: (sortState: TableSortState | undefined) => void;
  columnWidths?: Record<string, number>;
  onColumnResize?: (columnId: string, newWidth: number) => void;
  connectionId?: string;
  schemaName?: string;
  tableName?: string;
  tabId?: string;
  initialQuery?: string;
  onExport?: () => void;
  isAutoCommit?: boolean;
  onToggleAutoCommit?: () => void;
  onCommitChanges?: (tableKey: string) => void;
  foreignKeys?: TableForeignKeyStructure[];
  onNavigateToRecord?: (foreignTable: string, foreignColumn: string, value: unknown) => void;
}

export const DataGrid: React.FC<DataGridProps> = React.memo(({
  data,
  isLoading = false,
  loadingText,
  page = 1,
  pageSize = 100,
  totalRows,
  onPageChange,
  onPageSizeChange,
  isApproximateCount,
  onExactCount,
  isCountingExact,
  paginationMode,
  canUseKeyset,
  onTogglePaginationMode,
  hasMoreKeyset,
  isLazyAll,
  hasMoreLazy,
  isLoadingMore,
  onToggleLazyAll,
  onLoadMoreLazy,
  onRefresh,
  onCellEdited,
  onRowDelete,
  onRowsDelete,
  onAddRow,
  isEditable = false,
  isReadOnly: isReadOnlyProp,
  statusMessage = null,
  theme = 'dark',
  filterState,
  onFilterChange,
  onApplyFilter,
  onClearFilter,
  isFilterOpen,
  onToggleFilter,
  driver,
  sortState,
  onSortChange,
  columnWidths,
  onColumnResize,
  connectionId,
  schemaName,
  tableName,
  tabId,
  initialQuery,
  onExport,
  isAutoCommit: isAutoCommitProp,
  onToggleAutoCommit: onToggleAutoCommitProp,
  onCommitChanges,
  foreignKeys,
  onNavigateToRecord,
}) => {
  const { t } = useTranslation();
  const density = useDensity();
  const connection = useConnectionStore((state) =>
    connectionId ? state.connections.find((c) => c.id === connectionId) : undefined
  );
  const effectiveReadOnly = isReadOnlyProp ?? Boolean(connection?.readOnly || connection?.read_only);
  const effectiveIsEditable = isEditable && !effectiveReadOnly;

  const [selectedCell, setSelectedCell] = useState<Item | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'form'>('grid');
  const [formRowIndex, setFormRowIndex] = useState<number>(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [internalFilterOpen, setInternalFilterOpen] = useState(false);
  const [currentStatus, setCurrentStatus] = useState<typeof statusMessage>(statusMessage);

  useEffect(() => {
    setCurrentStatus(statusMessage);
    if (!statusMessage || statusMessage.type !== 'success') return;

    const timer = setTimeout(() => {
      setCurrentStatus(null);
    }, 4000);

    return () => clearTimeout(timer);
  }, [statusMessage]);
  const [internalColumnWidths, setInternalColumnWidths] = useState<Record<string, number>>({});

  const activeColumnWidths = columnWidths ?? internalColumnWidths;
  const [headerContextMenu, setHeaderContextMenu] = useState<GridHeaderContextMenuState | null>(null);
  const [gridSelection, setGridSelection] = useState<GridSelection>({
    columns: CompactSelection.empty(),
    rows: CompactSelection.empty(),
    current: undefined,
  });

  const {
    activeSortState,
    activeFilterState,
    handleFilterChange,
    isFilterVisible,
    handleToggleFilter,
    activeFilterSummary,
    handleClearActiveFilter,
    isFilterActive,
    activeFilterConditionsCount,
    applySortUpdate,
    handleHeaderClicked,
  } = useGridSortFilter({
    data,
    sortState,
    onSortChange,
    filterState,
    onFilterChange,
    onClearFilter,
    isFilterOpen,
    onToggleFilter,
    internalFilterOpen,
    setInternalFilterOpen,
    setGridSelection,
    setHeaderContextMenu,
    t,
  });

  const selectedRowIndices = useMemo(() => {
    return gridSelection.rows.toArray();
  }, [gridSelection.rows]);

  const hasSelectedRows = selectedRowIndices.length > 0;

  const columnsSig = useMemo(() => {
    if (!data?.columns?.length) return '';
    return data.columns
      .map((c) => `${c.name}:${c.data_type}:${c.is_primary_key ? '1' : '0'}`)
      .join('|');
  }, [data?.columns]);

  // Measure initial column widths only when schema changes (or first rows arrive),
  // avoiding expensive re-measurement on every Lazy-All chunk append.
  const autoWidthsCacheRef = useRef<{ sig: string; hadRows: boolean; widths: Record<string, number> }>({
    sig: '',
    hadRows: false,
    widths: {},
  });
  const defaultColumnWidths = useMemo(() => {
    if (!data?.columns?.length) return {};
    const hasRows = Boolean(data.rows?.length);
    const prev = autoWidthsCacheRef.current;
    if (prev.sig === columnsSig && (prev.hadRows || !hasRows)) {
      return prev.widths;
    }
    const widths: Record<string, number> = {};
    const sampleRows = data.rows ? data.rows.slice(0, 50) : [];
    for (let colIdx = 0; colIdx < data.columns.length; colIdx++) {
      const col = data.columns[colIdx];
      widths[col.name] = computeInitialColumnWidth(
        col.name,
        sampleRows.map((row) => row[colIdx])
      );
    }
    autoWidthsCacheRef.current = { sig: columnsSig, hadRows: hasRows, widths };
    return widths;
  }, [columnsSig, data?.columns, data?.rows]);

  const effectiveColumnWidths = useMemo(
    () => ({ ...defaultColumnWidths, ...activeColumnWidths }),
    [defaultColumnWidths, activeColumnWidths]
  );

  const columns = useMemo(() => {
    if (!data?.columns) return [];
    return createGridColumns(data.columns, effectiveColumnWidths, activeSortState);
  }, [data?.columns, effectiveColumnWidths, activeSortState]);

  const handleHeaderContextMenu = useCallback(
    (colIndex: number, event?: any) => {
      if (!data?.columns || colIndex < 0 || colIndex >= data.columns.length) return;
      event?.preventDefault?.();
      const colName = data.columns[colIndex].name;
      const x =
        typeof event?.clientX === 'number'
          ? event.clientX
          : typeof event?.bounds?.x === 'number'
          ? event.bounds.x
          : 200;
      const y =
        typeof event?.clientY === 'number'
          ? event.clientY
          : typeof event?.bounds?.y === 'number'
          ? event.bounds.y + (event?.bounds?.height ?? 26)
          : 120;
      setHeaderContextMenu({ colIndex, colName, x, y });
    },
    [data?.columns]
  );

  const handleColumnResize = useCallback(
    (col: GridColumn, newSize: number) => {
      const colId = col.id ?? col.title;
      if (onColumnResize && colId) {
        onColumnResize(colId, newSize);
      } else if (colId) {
        setInternalColumnWidths((prev) => ({
          ...prev,
          [colId]: newSize,
        }));
      }
    },
    [onColumnResize]
  );

  const tableKey = buildTableKey({
    connectionId,
    schemaName,
    tableName,
    tabId,
  });
  const storeIsAutoCommit = usePendingChangesStore((s) => s.isAutoCommitMode(tableKey));
  const activeIsAutoCommit =
    isAutoCommitProp !== undefined ? isAutoCommitProp : storeIsAutoCommit;
  const tableChanges = usePendingChangesStore((s) => s.tables[tableKey]);
  const hasPending = usePendingChangesStore((s) => s.hasPendingChanges(tableKey));
  const pendingCount = usePendingChangesStore((s) => s.getPendingChangesCount(tableKey));

  const baseRowsCount = data?.rows?.length || 0;
  const addedRowsCount = tableChanges?.addedRows?.length || 0;
  const rowsCount = baseRowsCount + addedRowsCount;
  const computedTotalRows = totalRows !== undefined ? totalRows + addedRowsCount : rowsCount;

  const rowKeyCacheRef = useRef<{
    columnsSig: string;
    cache: WeakMap<CellValue[], string>;
  }>({ columnsSig: '', cache: new WeakMap() });

  if (rowKeyCacheRef.current.columnsSig !== columnsSig) {
    rowKeyCacheRef.current = { columnsSig, cache: new WeakMap() };
  }

  const cellCacheRef = useRef<{
    configKey: unknown[];
    cache: WeakMap<CellValue[], (GridCell | undefined)[]>;
  }>({ configKey: [], cache: new WeakMap() });

  const projector = useMemo(() => {
    const nextConfigKey = [
      columnsSig,
      theme,
      foreignKeys,
    ];
    const prevKey = cellCacheRef.current.configKey;
    const configChanged =
      prevKey.length !== nextConfigKey.length ||
      nextConfigKey.some((val, idx) => val !== prevKey[idx]);
    if (configChanged) {
      cellCacheRef.current = { configKey: nextConfigKey, cache: new WeakMap() };
    }
    return createGridCellProjector({
      data,
      theme,
      foreignKeys,
      tableChanges,
      rowCache: cellCacheRef.current.cache,
      rowKeyCache: rowKeyCacheRef.current.cache,
    });
  }, [
    data,
    columnsSig,
    theme,
    foreignKeys,
    tableChanges,
  ]);

  const getCellContent = projector.getCellContent;

  const activeCellInfo = useMemo(() => {
    if (!data || !data.rows.length || !data.columns.length) return null;
    const colIdx = selectedCell ? selectedCell[0] : 0;
    const rowIdx = selectedCell ? selectedCell[1] : 0;

    const columnMeta = data.columns[colIdx];
    const rowData = data.rows[rowIdx];
    const rowKey = rowIdx < baseRowsCount ? projector.getRowKey(rowIdx) : undefined;

    const keyedEdit =
      rowKey && columnMeta
        ? tableChanges?.cellEdits?.[`${rowKey}::${columnMeta.name}`]
        : undefined;
    const legacyEdit = tableChanges?.cellEdits?.[`${rowIdx}:${colIdx}`];
    const stagedEdit = keyedEdit ?? (legacyEdit && !legacyEdit.rowKey ? legacyEdit : undefined);
    const isAddedRow = rowIdx >= baseRowsCount;

    let cellValue: CellValue;
    let originalValue: CellValue | undefined = undefined;
    let isStaged = false;

    if (isAddedRow) {
      const addedRow = tableChanges?.addedRows?.[rowIdx - baseRowsCount];
      const colName = columnMeta?.name;
      cellValue = (colName && addedRow ? (addedRow[colName] as CellValue) : null) ?? null;
      isStaged = true;
    } else {
      const rawOriginal = rowData ? rowData[colIdx] : null;
      if (stagedEdit) {
        cellValue = stagedEdit.newValue as CellValue;
        originalValue = rawOriginal;
        isStaged = true;
      } else {
        cellValue = rawOriginal;
      }
    }

    const colName = columnMeta?.name;
    const matchedFk = foreignKeys?.find((fk) => colName && fk.columnNames.includes(colName));
    const foreignKeyInfo = matchedFk
      ? {
          foreignTable: matchedFk.foreignTableName,
          foreignColumn: matchedFk.foreignColumnNames[0] || 'id',
        }
      : undefined;

    return {
      columnName: columnMeta ? columnMeta.name : `Column ${colIdx + 1}`,
      dataType: columnMeta ? columnMeta.data_type : 'UNKNOWN',
      value: cellValue,
      originalValue,
      isStaged,
      rowIndex: rowIdx,
      colIndex: colIdx,
      foreignKeyInfo,
    };
  }, [data, selectedCell, tableChanges, projector, baseRowsCount, foreignKeys]);

  const handleCellActivated = useCallback(
    (cell: Item) => {
      setSelectedCell(cell);
      setDrawerOpen(true);
    },
    []
  );

  const handleCellClicked = useCallback(
    (
      cell: Item,
      event?: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }
    ) => {
      setSelectedCell(cell);

      if ((event?.metaKey || event?.ctrlKey) && foreignKeys && foreignKeys.length > 0 && data) {
        const [colIdx, rowIdx] = cell;
        const colName = data.columns[colIdx]?.name;
        const matchedFk = foreignKeys.find((fk) => colName && fk.columnNames.includes(colName));
        if (matchedFk) {
          const rowData = data.rows[rowIdx];
          const extracted = extractCellValue(rowData ? rowData[colIdx] : null);
          if (extracted.type === 'null') return;
          const targetTable = matchedFk.foreignTableName;
          const targetColumn = matchedFk.foreignColumnNames[0] || 'id';

          if (onNavigateToRecord) {
            onNavigateToRecord(targetTable, targetColumn, extracted.rawValue);
          }
        }
      }
    },
    [data, foreignKeys, onNavigateToRecord]
  );

  const handleInspectClick = () => {
    if (!selectedCell && rowsCount > 0 && columns.length > 0) {
      setSelectedCell([0, 0]);
    }
    setDrawerOpen(true);
  };

  useEffect(() => {
    if (selectedCell && columns[selectedCell[0]]) {
      const colName = columns[selectedCell[0]].title || columns[selectedCell[0]].id;
      useStatusStore.getState().setStatus({
        selectedCellInfo: `${colName} : Row ${selectedCell[1] + 1}`,
      });
    } else {
      useStatusStore.getState().setStatus({ selectedCellInfo: null });
    }
  }, [selectedCell, columns]);

  const handleCellEditedWithStaging = useCallback(
    async (cell: readonly [number, number], newValue: EditableGridCell): Promise<boolean> => {
      if (effectiveReadOnly) return false;
      const [colIndex, rowIndex] = cell;
      const colMeta = data?.columns[colIndex];
      const originalRow = rowIndex < baseRowsCount ? data?.rows[rowIndex] : undefined;
      const rowKey = originalRow && data?.columns ? computeRowKey(originalRow, data.columns) : undefined;
      const oldValue =
        originalRow && colIndex < originalRow.length
          ? extractCellValue(originalRow[colIndex]).rawValue
          : undefined;

      const val = newValue.kind === 'text' || newValue.kind === 'number' ? newValue.data : '';
      if (isTruncatedCellValue(val)) {
        toast.error(
          t('grid.cannotSaveTruncatedCell', 'Cannot save a truncated cell value. Load the full cell first.')
        );
        return false;
      }

      if (!activeIsAutoCommit) {
        if (colMeta) {
          let val: unknown =
            'data' in newValue ? (newValue as { data?: unknown }).data : newValue;
          if (newValue.kind === GridCellKind.Text) {
            // Only treat as SQL NULL when editing an already-NULL cell left empty;
            // literal text "NULL" must remain the string "NULL".
            if (val === '' && newValue.displayData === 'NULL') {
              val = null;
            }
          }
          val = sanitizeEditedCellValue(val, colMeta);

          const store = usePendingChangesStore.getState();
          if (rowIndex >= baseRowsCount) {
            store.updateAddedRowCell(tableKey, rowIndex - baseRowsCount, colMeta.name, val);
          } else {
            store.stageCellEdit(tableKey, {
              rowKey,
              originalRow: originalRow ? [...originalRow] : undefined,
              rowIndex,
              colIndex,
              colName: colMeta.name,
              oldValue,
              newValue: val,
            });
          }
          return true;
        }
        return false;
      } else {
        if (!onCellEdited) return false;
        try {
          await onCellEdited(cell, newValue);
          return true;
        } catch {
          return false;
        }
      }
    },
    [data, tableKey, activeIsAutoCommit, baseRowsCount, onCellEdited, effectiveReadOnly]
  );

  const handleSaveDrawerValue = useCallback(
    (newVal: unknown) => {
      if (isTruncatedCellValue(newVal)) {
        toast.error(
          t('grid.cannotSaveTruncatedCell', 'Cannot save a truncated cell value. Load the full cell first.')
        );
        return;
      }
      if (selectedCell) {
        const col = selectedCell[0];
        const row = selectedCell[1];
        if (typeof newVal === 'object' && newVal !== null && 'Bytes' in newVal) {
          const colMeta = data?.columns[col];
          const originalRow = row < baseRowsCount ? data?.rows[row] : undefined;
          const rowKey = originalRow && data?.columns ? computeRowKey(originalRow, data.columns) : undefined;
          const oldValue =
            originalRow && col < originalRow.length
              ? extractCellValue(originalRow[col]).rawValue
              : undefined;
          if (!activeIsAutoCommit) {
            if (colMeta) {
              const store = usePendingChangesStore.getState();
              if (row >= baseRowsCount) {
                store.updateAddedRowCell(tableKey, row - baseRowsCount, colMeta.name, newVal);
              } else {
                store.stageCellEdit(tableKey, {
                  rowKey,
                  originalRow: originalRow ? [...originalRow] : undefined,
                  rowIndex: row,
                  colIndex: col,
                  colName: colMeta.name,
                  oldValue,
                  newValue: newVal,
                });
              }
            }
          } else {
            const bytesB64 = String((newVal as { Bytes: string }).Bytes);
            onCellEdited?.([col, row], {
              kind: GridCellKind.Text,
              data: bytesB64,
              displayData: `[Binary: ${bytesB64.length} bytes]`,
              allowOverlay: false,
            });
          }
          return;
        }
        let cell: EditableGridCell;
        if (newVal === null) {
          // Encode explicit SQL NULL as empty data + 'NULL' displayData so literal "NULL" strings stay distinct
          cell = { kind: GridCellKind.Text, data: '', displayData: 'NULL', allowOverlay: true };
        } else if (typeof newVal === 'number') {
          cell = { kind: GridCellKind.Number, data: newVal, displayData: String(newVal), allowOverlay: true };
        } else if (typeof newVal === 'boolean') {
          cell = { kind: GridCellKind.Boolean, data: newVal, allowOverlay: false };
        } else {
          cell = { kind: GridCellKind.Text, data: String(newVal), displayData: String(newVal), allowOverlay: true };
        }
        handleCellEditedWithStaging([col, row], cell);
      }
    },
    [selectedCell, handleCellEditedWithStaging, data, baseRowsCount, activeIsAutoCommit, tableKey, onCellEdited, t]
  );

  const handleLoadFullCell = useCallback(async (): Promise<CellValue | null> => {
    if (!tabId || !tableName || !data || !selectedCell) return null;
    const [colIdx, rowIdx] = selectedCell;
    if (rowIdx >= baseRowsCount) return null;
    const colMeta = data.columns[colIdx];
    const originalRow = data.rows[rowIdx];
    if (!colMeta || !originalRow) return null;
    const pkIndices = findPrimaryKeyIndexes(data.columns);
    if (pkIndices.length === 0) {
      throw new Error('Primary key is required to load the full cell value.');
    }
    const effectiveDriver = (driver || 'postgres') as import('../../types/db').DatabaseDriver;
    const whereSql = buildWhereClause(data.columns, originalRow, effectiveDriver);
    const isMssql = effectiveDriver.toLowerCase().includes('mssql');
    const colExpr = quoteIdentifier(colMeta.name, effectiveDriver);
    const tblExpr = qualifyTable(tableName, schemaName, effectiveDriver);
    const sql = isMssql
      ? `SELECT TOP 1 ${colExpr} FROM ${tblExpr} WHERE ${whereSql};`
      : `SELECT ${colExpr} FROM ${tblExpr} WHERE ${whereSql} LIMIT 1;`;
    const res = await dbApi.executeQuery(tabId, sql);
    return res.rows[0]?.[0] ?? null;
  }, [tabId, tableName, schemaName, driver, data, selectedCell, baseRowsCount]);

  const gridTheme = getGridTheme(theme);

  const handleDeleteSelected = useCallback(async () => {
    if (hasSelectedRows) {
      if (selectedRowIndices.length > 1) {
        if (onRowsDelete) {
          onRowsDelete(selectedRowIndices);
        } else if (onRowDelete) {
          const confirmed = await showConfirmDialog(
            `Are you sure you want to delete ${selectedRowIndices.length} rows?`,
            { title: 'Delete Rows', kind: 'warning' }
          );
          if (confirmed) {
            [...selectedRowIndices].sort((a, b) => b - a).forEach((idx) => onRowDelete(idx));
          }
        }
      } else if (onRowDelete) {
        onRowDelete(selectedRowIndices[0]);
      }
    } else if (selectedCell && onRowDelete) {
      onRowDelete(selectedCell[1]);
    }
  }, [hasSelectedRows, selectedRowIndices, selectedCell, onRowsDelete, onRowDelete]);

  const handleToggleAutoCommit = useCallback(async () => {
    if (onToggleAutoCommitProp) {
      onToggleAutoCommitProp();
      return;
    }
    if (activeIsAutoCommit) {
      usePendingChangesStore.getState().setAutoCommitMode(tableKey, false);
    } else {
      if (hasPending) {
        const confirmed = await showConfirmDialog(
          'You have uncommitted changes in Staging Mode. Switching to Auto-Commit will discard these pending changes. Do you want to proceed?',
          { title: 'Switch to Auto-Commit', kind: 'warning' }
        );
        if (!confirmed) return;
        usePendingChangesStore.getState().discardChanges(tableKey);
      }
      usePendingChangesStore.getState().setAutoCommitMode(tableKey, true);
    }
  }, [onToggleAutoCommitProp, activeIsAutoCommit, hasPending, tableKey]);

  const handleCommitChanges = async () => {
    if (hasPending) {
      const confirmed = await showConfirmDialog(
        t('grid.commitConfirmMessage', {
          count: pendingCount,
          defaultValue: `Warning: You are about to commit ${pendingCount} pending change(s) to the database. This action will modify real database records. Do you want to proceed?`,
        }),
        {
          title: t('grid.commitConfirmTitle', 'Confirm Commit Changes'),
          kind: 'warning',
        }
      );
      if (!confirmed) return;
    }
    if (onCommitChanges) {
      setIsCommitting(true);
      try {
        await onCommitChanges(tableKey);
      } finally {
        setIsCommitting(false);
      }
    } else {
      usePendingChangesStore.getState().discardChanges(tableKey);
      onRefresh?.();
    }
  };

  const handleDiscardChanges = async () => {
    if (hasPending) {
      const confirmed = await showConfirmDialog(
        t('grid.discardConfirmMessage', {
          count: pendingCount,
          defaultValue: `Discard ${pendingCount} pending change(s)? This cannot be undone.`,
        }),
        {
          title: t('grid.discardConfirmTitle', 'Discard Pending Changes'),
          kind: 'warning',
        }
      );
      if (!confirmed) return;
    }
    usePendingChangesStore.getState().discardChanges(tableKey);
    onRefresh?.();
  };

  const { handleSelectAll, handleCopy, handleCopyAs } = useGridClipboard({
    data,
    gridSelection,
    setGridSelection,
    selectedCell,
    tableName,
  });

  const estimatedSelectedCells = useMemo(
    () => estimateSelectedCellCount(data, gridSelection),
    [data, gridSelection]
  );

  const syncSelectionTelemetry = useMemo(() => {
    if (estimatedSelectedCells > TELEMETRY_SYNC_CELL_THRESHOLD) return null;
    return computeGridSelectionTelemetry(data, gridSelection);
  }, [estimatedSelectedCells, data, gridSelection]);

  const [chunkedSelectionTelemetry, setChunkedSelectionTelemetry] =
    useState<SelectionTelemetry | null>(null);

  useEffect(() => {
    if (estimatedSelectedCells <= TELEMETRY_SYNC_CELL_THRESHOLD) {
      setChunkedSelectionTelemetry(null);
      return;
    }

    let cancelled = false;
    let rafId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const runner = createChunkedSelectionTelemetry(data, gridSelection);
    setChunkedSelectionTelemetry(runner.getResult());

    const scheduleNext = (fn: () => void) => {
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(fn);
      } else {
        timerId = setTimeout(fn, 0);
      }
    };

    const tick = () => {
      if (cancelled) return;
      const done = runner.step();
      if (cancelled) return;
      setChunkedSelectionTelemetry(runner.getResult());
      if (!done) {
        scheduleNext(tick);
      }
    };

    scheduleNext(tick);

    return () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [estimatedSelectedCells, data, gridSelection]);

  const selectionTelemetry =
    estimatedSelectedCells > TELEMETRY_SYNC_CELL_THRESHOLD
      ? chunkedSelectionTelemetry
      : syncSelectionTelemetry;

  const handleOpenSearch = useCallback(() => setShowSearch(true), []);
  const handleCloseHeaderContextMenu = useCallback(() => setHeaderContextMenu(null), []);

  const lazyAutoLoadRef = useRef({
    isLazyAll: Boolean(isLazyAll),
    hasMoreLazy: Boolean(hasMoreLazy),
    isLoadingMore: Boolean(isLoadingMore),
    onLoadMoreLazy,
    rowsCount,
  });
  lazyAutoLoadRef.current = {
    isLazyAll: Boolean(isLazyAll),
    hasMoreLazy: Boolean(hasMoreLazy),
    isLoadingMore: Boolean(isLoadingMore),
    onLoadMoreLazy,
    rowsCount,
  };

  const handleVisibleRegionChanged = useCallback(
    (range: { x: number; y: number; width: number; height: number }) => {
      const st = lazyAutoLoadRef.current;
      if (
        !st.isLazyAll ||
        !st.hasMoreLazy ||
        st.isLoadingMore ||
        !st.onLoadMoreLazy ||
        st.rowsCount >= LAZY_AUTO_LOAD_SOFT_CAP
      ) {
        return;
      }
      if (range.y + range.height >= st.rowsCount - 100) {
        st.onLoadMoreLazy();
      }
    },
    []
  );

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && showSearch) {
      e.preventDefault();
      setShowSearch(false);
      return;
    }

    const target = e.target as HTMLElement;
    if (
      drawerOpen ||
      target?.closest?.('[role="dialog"], [role="alertdialog"]') ||
      (target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable))
    ) {
      return;
    }

    const isCmdOrCtrl = e.metaKey || e.ctrlKey;
    if (!isCmdOrCtrl) return;

    if (e.key.toLowerCase() === 'a') {
      e.preventDefault();
      handleSelectAll();
    } else if (e.key.toLowerCase() === 'c') {
      e.preventDefault();
      handleCopy(false);
    } else if (e.key.toLowerCase() === 'k' && e.shiftKey) {
      e.preventDefault();
      handleCopy(true);
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      setShowSearch((prev) => !prev);
    } else if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!effectiveReadOnly && hasPending) {
        handleCommitChanges();
      }
    }
  };

  return (
    <div
      data-testid="data-grid-container"
      tabIndex={0}
      onKeyDown={handleContainerKeyDown}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        backgroundColor: 'var(--bg-grid)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Top Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 12px',
          backgroundColor: 'var(--bg-secondary, #202020)',
          borderBottom: '1px solid var(--border-color, #333333)',
          fontSize: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Database size={14} style={{ color: '#3b82f6' }} />
          <span style={{ color: 'var(--text-secondary, #aaaaaa)' }}>
            {data?.columns ? `${data.columns.length} columns` : '0 columns'}
          </span>
          {data?.execution_time_ms !== undefined && (
            <span style={{ color: 'var(--text-muted, #777777)' }}>
              ({data.execution_time_ms} ms)
            </span>
          )}

          {currentStatus && (
            <div
              data-testid="grid-status-badge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '2px 8px',
                borderRadius: '4px',
                fontSize: '11px',
                fontWeight: 500,
                backgroundColor:
                  currentStatus.type === 'success'
                    ? 'rgba(6, 78, 59, 0.7)'
                    : 'rgba(127, 29, 29, 0.7)',
                color: currentStatus.type === 'success' ? '#34d399' : '#f87171',
                border: `1px solid ${
                  currentStatus.type === 'success' ? '#059669' : '#b91c1c'
                }`,
              }}
            >
              {currentStatus.type === 'success' ? (
                <CheckCircle2 size={12} />
              ) : (
                <AlertCircle size={12} />
              )}
              <span>{currentStatus.text}</span>
              <button
                type="button"
                aria-label="Dismiss status message"
                data-testid="dismiss-status-badge-btn"
                onClick={() => setCurrentStatus(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: '1px',
                  marginLeft: '4px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  color: 'inherit',
                  opacity: 0.7,
                }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = '0.7')}
              >
                <X size={11} />
              </button>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {/* Filter Toggle Button */}
          <button
            type="button"
            aria-label="Toggle Filter"
            title="Toggle Filter Bar"
            data-testid="toggle-filter-btn"
            onClick={handleToggleFilter}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 10px',
              fontSize: '12px',
              backgroundColor: isFilterActive
                ? theme === 'warm-paper' ? '#4d8b55' : theme === 'light' ? '#2563eb' : '#1e40af'
                : isFilterVisible
                ? theme === 'warm-paper' ? '#dcebd2' : theme === 'light' ? '#dbeafe' : '#1e3a8a'
                : 'var(--btn-bg, #2b2b2b)',
              color: isFilterActive
                ? '#ffffff'
                : isFilterVisible
                ? theme === 'warm-paper' ? '#1f1e1b' : theme === 'light' ? '#1d4ed8' : '#ffffff'
                : 'var(--text-primary, #ffffff)',
              border: isFilterActive
                ? theme === 'warm-paper' ? '1px solid #2c2a26' : '1px solid #3b82f6'
                : isFilterVisible
                ? theme === 'warm-paper' ? '1px solid #2c2a26' : theme === 'light' ? '1px solid #93c5fd' : '1px solid #3b82f6'
                : '1px solid var(--border-color, #444444)',
              borderRadius: '4px',
              cursor: 'pointer',
              fontWeight: 500,
              transition: 'all 0.15s ease',
            }}
          >
            <Filter size={13} />
            <span>Filter</span>
            {isFilterActive && activeFilterConditionsCount > 0 && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: 'rgba(255, 255, 255, 0.25)',
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 600,
                  borderRadius: '9999px',
                  padding: '0 5px',
                  minWidth: '16px',
                  height: '16px',
                  lineHeight: '16px',
                  marginLeft: '2px',
                }}
              >
                {activeFilterConditionsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            aria-label="Inspect Cell"
            title="Inspect selected cell value"
            onClick={handleInspectClick}
            disabled={rowsCount === 0 || isLoading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 10px',
              fontSize: '12px',
              backgroundColor: 'var(--btn-bg, #2b2b2b)',
              color:
                rowsCount > 0
                  ? 'var(--text-primary, #ffffff)'
                  : 'var(--text-disabled, #666666)',
              border: '1px solid var(--border-color, #444444)',
              borderRadius: '4px',
              cursor: rowsCount > 0 ? 'pointer' : 'not-allowed',
              opacity: rowsCount > 0 ? 1 : 0.6,
            }}
          >
            <Eye size={13} />
            Inspect Cell
          </button>

          {(onExport || (connectionId && tableName)) && (
            <button
              type="button"
              aria-label="Export Data"
              title="Export table data to CSV, JSON, or SQL"
              data-testid="grid-export-btn"
              onClick={() => {
                if (onExport) {
                  onExport();
                } else if (connectionId && tableName) {
                  useModalStore.getState().openTransferModal({
                    type: 'export',
                    connectionId,
                    tableName,
                    schemaName,
                    driver,
                    initialQuery,
                    totalRows: computedTotalRows,
                  });
                }
              }}
              disabled={isLoading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 10px',
                fontSize: '12px',
                backgroundColor: 'var(--btn-bg, #2b2b2b)',
                color: 'var(--text-primary, #ffffff)',
                border: '1px solid var(--border-color, #444444)',
                borderRadius: '4px',
                cursor: 'pointer',
                fontWeight: 500,
              }}
            >
              <Download size={13} />
              Export
            </button>
          )}

          {onRefresh && (
            <button
              type="button"
              aria-label="Refresh Data"
              title="Refresh data (F5 / ⌘R)"
              data-testid="grid-refresh-btn"
              onClick={onRefresh}
              disabled={isLoading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '4px 6px',
                fontSize: '12px',
                backgroundColor: 'var(--btn-bg, #2b2b2b)',
                color: 'var(--text-primary, #ffffff)',
                border: '1px solid var(--border-color, #444444)',
                borderRadius: '4px',
                cursor: isLoading ? 'not-allowed' : 'pointer',
                opacity: isLoading ? 0.5 : 1,
                transition: 'all 0.15s ease',
              }}
            >
              <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            </button>
          )}
        </div>
      </div>

      {/* Grid Content / Empty / Loading */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        {!data || rowsCount === 0 ? (
          isLoading ? null : (
            <div
              data-testid="grid-empty-state"
              className="flex flex-col items-center justify-center h-full gap-2.5 text-muted text-sm"
            >
              <Database size={32} style={{ opacity: 0.3 }} />
              {isFilterActive ? (
                <>
                  <span>{t('grid.noRowsMatchFilter', 'No rows match active filter')}</span>
                  {onClearFilter && (
                    <button
                      type="button"
                      onClick={onClearFilter}
                      className="px-3 py-1 rounded text-xs font-medium bg-[var(--btn-bg)] text-text border border-line hover:opacity-90 cursor-pointer"
                    >
                      {t('grid.clearFilter', 'Clear Filter')}
                    </button>
                  )}
                </>
              ) : !data ? (
                <span>
                  {t('grid.runQueryToSeeResults', 'Run a query (⌘Enter) to see results')}
                </span>
              ) : effectiveIsEditable && tableName ? (
                <>
                  <span>{t('grid.tableIsEmpty', 'Table is empty')}</span>
                  {onAddRow && (
                    <button
                      type="button"
                      onClick={onAddRow}
                      className="px-3 py-1 rounded text-xs font-medium bg-accent hover:bg-accent-hover text-accent-fg cursor-pointer"
                    >
                      {t('grid.addRow', 'Add Row')}
                    </button>
                  )}
                </>
              ) : (
                <span>{t('grid.noDataToDisplay', 'No data to display')}</span>
              )}
            </div>
          )
        ) : viewMode === 'form' ? (
          <RecordFormView
            columns={data.columns || []}
            rows={data.rows || []}
            selectedRowIndex={formRowIndex}
            onSelectRowIndex={(idx) => {
              setFormRowIndex(idx);
              setSelectedCell([0, idx]);
            }}
            isReadOnly={effectiveReadOnly || !effectiveIsEditable}
            foreignKeys={foreignKeys}
            stagedValues={(() => {
              const map: Record<string, unknown> = {};
              const cols = data.columns || [];
              if (formRowIndex >= baseRowsCount) {
                const addedRow = tableChanges?.addedRows?.[formRowIndex - baseRowsCount];
                if (addedRow) {
                  cols.forEach((colMeta, colIdx) => {
                    if (Object.prototype.hasOwnProperty.call(addedRow, colMeta.name)) {
                      map[`${formRowIndex}:${colIdx}`] = addedRow[colMeta.name];
                    }
                  });
                }
              } else if (tableChanges?.cellEdits) {
                const rowKey = projector.getRowKey(formRowIndex);
                cols.forEach((colMeta, colIdx) => {
                  const keyedEdit = rowKey
                    ? tableChanges.cellEdits[`${rowKey}::${colMeta.name}`]
                    : undefined;
                  const legacyEdit = tableChanges.cellEdits[`${formRowIndex}:${colIdx}`];
                  const stagedEdit =
                    keyedEdit ?? (legacyEdit && !legacyEdit.rowKey ? legacyEdit : undefined);
                  if (stagedEdit) {
                    map[`${formRowIndex}:${colIdx}`] = stagedEdit.newValue;
                  }
                });
              }
              return map;
            })()}
            onEditField={
              effectiveReadOnly || !effectiveIsEditable
                ? undefined
                : (rowIdx, colIdx, newVal) => {
                    let cell: EditableGridCell;
                    if (newVal === null) {
                      cell = { kind: GridCellKind.Text, data: '', displayData: 'NULL', allowOverlay: true };
                    } else if (typeof newVal === 'number') {
                      cell = { kind: GridCellKind.Number, data: newVal, displayData: String(newVal), allowOverlay: true };
                    } else if (typeof newVal === 'boolean') {
                      cell = { kind: GridCellKind.Boolean, data: newVal, allowOverlay: false };
                    } else {
                      cell = { kind: GridCellKind.Text, data: String(newVal), displayData: String(newVal), allowOverlay: true };
                    }
                    handleCellEditedWithStaging([colIdx, rowIdx], cell);
                  }
            }
            onNavigateToRecord={onNavigateToRecord}
          />
        ) : (
          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <div style={{ width: '100%', height: '100%' }}>
                <DataEditor
                  width="100%"
                  height="100%"
                  columns={columns}
                  rows={rowsCount}
                  getCellContent={getCellContent}
                  rowMarkers="clickable-number"
                  rowSelect="multi"
                  columnSelect="multi"
                  columnSelectionBlending="exclusive"
                  rowSelectionBlending="exclusive"
                  rangeSelectionBlending="exclusive"
                  smoothScrollX
                  smoothScrollY
                  rowHeight={density === 'comfortable' ? 32 : 22}
                  headerHeight={density === 'comfortable' ? 34 : 26}
                  gridSelection={gridSelection}
                  onGridSelectionChange={setGridSelection}
                  onCellActivated={handleCellActivated}
                  onCellClicked={handleCellClicked}
                  onHeaderClicked={handleHeaderClicked}
                  onHeaderContextMenu={handleHeaderContextMenu}
                  onColumnResize={handleColumnResize}
                  onVisibleRegionChanged={isLazyAll ? handleVisibleRegionChanged : undefined}
                  showSearch={showSearch}
                  onSearchClose={() => setShowSearch(false)}
                  theme={gridTheme}
                />
              </div>
            </ContextMenu.Trigger>
            <GridCellContextMenuContent
              onCopy={handleCopy}
              onCopyAs={handleCopyAs}
              onSelectAll={handleSelectAll}
              onOpenSearch={handleOpenSearch}
            />
          </ContextMenu.Root>
        )}

        {headerContextMenu && (
          <GridHeaderContextMenu
            menu={headerContextMenu}
            activeSortState={activeSortState}
            onApplySortUpdate={applySortUpdate}
            onSelectColumn={setGridSelection}
            onClose={handleCloseHeaderContextMenu}
          />
        )}

        {isLoading && (
          <div
            data-testid="data-grid-loading-overlay"
            role="status"
            aria-live="polite"
            aria-busy="true"
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 20,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              backgroundColor:
                theme === 'midnight-cassette'
                  ? 'rgba(25, 20, 36, 0.65)'
                  : isDarkTheme(theme)
                    ? 'rgba(17, 24, 39, 0.55)'
                    : theme === 'warm-paper'
                      ? 'rgba(250, 246, 239, 0.72)'
                      : theme === 'terracotta-zine'
                        ? 'rgba(251, 248, 242, 0.72)'
                        : 'rgba(255, 255, 255, 0.68)',
              backdropFilter: 'blur(1.5px)',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px 18px',
                borderRadius: '8px',
                backgroundColor:
                  theme === 'midnight-cassette'
                    ? 'rgba(29, 23, 42, 0.96)'
                    : isDarkTheme(theme)
                      ? 'rgba(31, 41, 55, 0.95)'
                      : theme === 'warm-paper'
                        ? '#f4efe4'
                        : theme === 'terracotta-zine'
                          ? '#f3ede2'
                          : '#ffffff',
                border:
                  theme === 'midnight-cassette'
                    ? '1px solid #362c4d'
                    : isDarkTheme(theme)
                      ? '1px solid rgba(75, 85, 99, 0.7)'
                      : theme === 'warm-paper'
                        ? '1px solid #d6ceb8'
                        : theme === 'terracotta-zine'
                          ? '1px solid #24201c'
                          : '1px solid #e5e7eb',
                boxShadow: '0 4px 14px rgba(0, 0, 0, 0.12)',
                color:
                  isDarkTheme(theme)
                    ? '#e5e7eb'
                    : theme === 'warm-paper'
                      ? '#1f1e1b'
                      : theme === 'terracotta-zine'
                        ? '#24201c'
                        : '#1f2937',
                fontSize: '13px',
                fontWeight: 500,
              }}
            >
              <Loader2
                size={18}
                className="animate-spin"
                style={{
                  color:
                    theme === 'warm-paper'
                      ? '#4d8b55'
                      : theme === 'midnight-cassette'
                        ? '#ff6b8b'
                        : theme === 'terracotta-zine'
                          ? '#d95d39'
                          : '#3b82f6',
                }}
              />
              <span>{loadingText || t('grid.loadingData', 'Loading data...')}</span>
            </div>
          </div>
        )}
      </div>

      <DataGridFooter
        isFilterVisible={isFilterVisible}
        activeFilterState={activeFilterState}
        activeFilterSummary={activeFilterSummary}
        onToggleFilter={handleToggleFilter}
        onClearActiveFilter={handleClearActiveFilter}
        onFilterChange={handleFilterChange}
        onApplyFilter={onApplyFilter}
        onClearFilter={onClearFilter}
        data={data}
        theme={theme}
        driver={driver}
        page={page}
        pageSize={pageSize}
        computedTotalRows={computedTotalRows}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        isApproximateCount={isApproximateCount}
        onExactCount={onExactCount}
        isCountingExact={isCountingExact}
        paginationMode={paginationMode}
        canUseKeyset={canUseKeyset}
        onTogglePaginationMode={onTogglePaginationMode}
        hasMoreKeyset={hasMoreKeyset}
        isLazyAll={isLazyAll}
        rowsCount={rowsCount}
        hasMoreLazy={hasMoreLazy}
        isLoadingMore={isLoadingMore}
        onToggleLazyAll={onToggleLazyAll}
        onLoadMoreLazy={onLoadMoreLazy}
        isLoading={isLoading}
        tabId={tabId}
        effectiveReadOnly={effectiveReadOnly}
        effectiveIsEditable={effectiveIsEditable}
        onAddRow={onAddRow}
        handleDeleteSelected={handleDeleteSelected}
        hasSelectedRows={hasSelectedRows}
        selectedCell={selectedCell}
        activeIsAutoCommit={activeIsAutoCommit}
        handleToggleAutoCommit={handleToggleAutoCommit}
        selectionTelemetry={selectionTelemetry}
        hasPending={hasPending}
        pendingCount={pendingCount}
        isCommitting={isCommitting}
        handleCommitChanges={handleCommitChanges}
        handleDiscardChanges={handleDiscardChanges}
        viewMode={viewMode}
        onViewModeChange={(mode) => {
          if (mode === 'form') {
            setFormRowIndex(selectedCell ? selectedCell[1] : 0);
          }
          setViewMode(mode);
        }}
        drawerOpen={drawerOpen}
        onCloseDrawer={() => setDrawerOpen(false)}
        activeCellInfo={activeCellInfo}
        isEditable={isEditable}
        onCellEdited={onCellEdited}
        handleSaveDrawerValue={handleSaveDrawerValue}
        tableName={tableName}
        handleLoadFullCell={handleLoadFullCell}
        onNavigateToRecord={onNavigateToRecord}
      />
    </div>
  );
});

export default DataGrid;
