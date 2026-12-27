import React from 'react';
import { Filter, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Item, EditableGridCell } from '@glideapps/glide-data-grid';
import { FilterBar } from './FilterBar';
import { GridBottomBar } from './GridBottomBar';
import { CellDetailDrawer } from './CellDetailDrawer';
import { dbApi } from '../../api/db';
import type { QueryResult, TableFilterState } from '../../types/db';
import type { AppTheme } from '../../types/theme';

type GridBottomBarProps = React.ComponentProps<typeof GridBottomBar>;
type CellDetailDrawerProps = React.ComponentProps<typeof CellDetailDrawer>;

export interface DataGridFooterProps {
  isFilterVisible: boolean;
  activeFilterState: TableFilterState;
  activeFilterSummary?: string | null;
  onToggleFilter: () => void;
  onClearActiveFilter: () => void;
  onFilterChange: (next: TableFilterState) => void;
  onApplyFilter?: () => void;
  onClearFilter?: () => void;
  data: QueryResult | null;
  theme?: AppTheme;
  driver?: string;
  page: number;
  pageSize: number;
  computedTotalRows: number;
  onPageChange?: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  isApproximateCount?: boolean;
  onExactCount?: () => void;
  isCountingExact?: boolean;
  paginationMode?: GridBottomBarProps['paginationMode'];
  canUseKeyset?: boolean;
  onTogglePaginationMode?: () => void;
  hasMoreKeyset?: boolean;
  isLazyAll?: boolean;
  rowsCount: number;
  hasMoreLazy?: boolean;
  isLoadingMore?: boolean;
  onToggleLazyAll?: GridBottomBarProps['onToggleLazyAll'];
  onLoadMoreLazy?: () => void;
  isLoading?: boolean;
  tabId?: string;
  effectiveReadOnly: boolean;
  effectiveIsEditable: boolean;
  onAddRow?: () => void;
  handleDeleteSelected: () => void;
  hasSelectedRows: boolean;
  selectedCell: Item | null;
  activeIsAutoCommit: boolean;
  handleToggleAutoCommit: () => void;
  selectionTelemetry: GridBottomBarProps['selectionTelemetry'];
  hasPending: boolean;
  pendingCount: number;
  isCommitting: boolean;
  handleCommitChanges: () => void;
  handleDiscardChanges: () => void;
  viewMode: 'grid' | 'form';
  onViewModeChange: (mode: 'grid' | 'form') => void;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  activeCellInfo: CellDetailDrawerProps['cellInfo'];
  isEditable: boolean;
  onCellEdited?: (cell: Item, newValue: EditableGridCell) => void;
  handleSaveDrawerValue: NonNullable<CellDetailDrawerProps['onSaveValue']>;
  tableName?: string;
  handleLoadFullCell: NonNullable<CellDetailDrawerProps['onLoadFullCell']>;
  onNavigateToRecord?: CellDetailDrawerProps['onNavigateToForeignKey'];
}

export const DataGridFooter: React.FC<DataGridFooterProps> = ({
  isFilterVisible,
  activeFilterState,
  activeFilterSummary,
  onToggleFilter,
  onClearActiveFilter,
  onFilterChange,
  onApplyFilter,
  onClearFilter,
  data,
  theme,
  driver,
  page,
  pageSize,
  computedTotalRows,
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
  rowsCount,
  hasMoreLazy,
  isLoadingMore,
  onToggleLazyAll,
  onLoadMoreLazy,
  isLoading,
  tabId,
  effectiveReadOnly,
  effectiveIsEditable,
  onAddRow,
  handleDeleteSelected,
  hasSelectedRows,
  selectedCell,
  activeIsAutoCommit,
  handleToggleAutoCommit,
  selectionTelemetry,
  hasPending,
  pendingCount,
  isCommitting,
  handleCommitChanges,
  handleDiscardChanges,
  viewMode,
  onViewModeChange,
  drawerOpen,
  onCloseDrawer,
  activeCellInfo,
  isEditable,
  onCellEdited,
  handleSaveDrawerValue,
  tableName,
  handleLoadFullCell,
  onNavigateToRecord,
}) => {
  const { t } = useTranslation();

  return (
    <>
      {!isFilterVisible && activeFilterState?.enabled && activeFilterSummary && (
        <div
          data-testid="active-filter-chip"
          className="flex items-center justify-between gap-2 px-2.5 py-1 border-t border-line bg-accent/5 text-xs shrink-0"
        >
          <button
            type="button"
            onClick={onToggleFilter}
            className="flex items-center gap-1.5 text-accent hover:underline truncate min-w-0 text-left"
            title={t('grid.editFilter', 'Click to edit filter')}
          >
            <Filter size={11} className="shrink-0" />
            <span className="font-medium truncate">{activeFilterSummary}</span>
          </button>
          <button
            type="button"
            data-testid="active-filter-clear-btn"
            onClick={onClearActiveFilter}
            aria-label={t('common.clear', 'Clear')}
            title={t('grid.clearFilter', 'Clear Filter')}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-muted hover:text-danger hover:bg-danger/10 transition-colors shrink-0"
          >
            <X size={11} />
            <span>{t('common.clear', 'Clear')}</span>
          </button>
        </div>
      )}

      {isFilterVisible && (
        <FilterBar
          columns={data?.columns || []}
          filterState={activeFilterState}
          onChange={onFilterChange}
          onApply={onApplyFilter || (() => {})}
          onClear={onClearFilter || (() => {})}
          onClose={() => onToggleFilter()}
          theme={theme}
          driver={driver}
        />
      )}

      <GridBottomBar
        page={page}
        pageSize={pageSize}
        totalRows={computedTotalRows}
        onPageChange={onPageChange || (() => {})}
        onPageSizeChange={onPageSizeChange}
        isApproximateCount={isApproximateCount ?? Boolean(data?.is_approximate_count)}
        onExactCount={onExactCount}
        isCountingExact={isCountingExact}
        paginationMode={paginationMode}
        canUseKeyset={canUseKeyset}
        onTogglePaginationMode={onTogglePaginationMode}
        hasMoreKeyset={hasMoreKeyset}
        isLazyAll={isLazyAll}
        loadedRowsCount={rowsCount}
        hasMoreLazy={hasMoreLazy}
        isLoadingMore={isLoadingMore}
        onToggleLazyAll={onToggleLazyAll}
        onLoadMoreLazy={onLoadMoreLazy}
        isLoading={isLoading}
        onStop={tabId ? () => { void dbApi.cancelQuery(tabId); } : undefined}
        isReadOnly={effectiveReadOnly}
        onAddRow={effectiveIsEditable && onAddRow ? onAddRow : undefined}
        onDeleteRow={effectiveIsEditable ? handleDeleteSelected : undefined}
        canDelete={effectiveIsEditable && (hasSelectedRows || selectedCell !== null)}
        isAutoCommit={activeIsAutoCommit}
        onToggleAutoCommit={effectiveReadOnly ? undefined : handleToggleAutoCommit}
        selectionTelemetry={selectionTelemetry}
        hasPendingChanges={hasPending}
        pendingCount={pendingCount}
        isCommitting={isCommitting}
        onCommit={effectiveIsEditable ? handleCommitChanges : undefined}
        onDiscard={effectiveIsEditable ? handleDiscardChanges : undefined}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
      />

      <CellDetailDrawer
        isOpen={drawerOpen}
        onClose={onCloseDrawer}
        cellInfo={activeCellInfo}
        onSaveValue={
          effectiveIsEditable && (isEditable || Boolean(onCellEdited))
            ? handleSaveDrawerValue
            : undefined
        }
        onLoadFullCell={
          tabId && tableName ? handleLoadFullCell : undefined
        }
        onNavigateToForeignKey={onNavigateToRecord}
      />
    </>
  );
};
