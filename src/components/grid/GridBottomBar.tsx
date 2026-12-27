import React from 'react';
import { useTranslation } from 'react-i18next';
import { AppSelect } from '../common/AppSelect';
import type { SelectionTelemetry } from './selectionMetrics';
import {
  Plus,
  Minus,
  Check,
  X,
  Square,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  LayoutGrid,
  FileText,
  Zap,
  Edit3,
  Lock,
} from 'lucide-react';

export type { SelectionTelemetry };

/**
 * Computes cell count and numeric SUM/AVG when multiple cells are selected.
 */
export function computeSelectionTelemetry(values: unknown[]): SelectionTelemetry | null {
  if (values.length <= 1) return null;
  let numericCount = 0;
  let sum = 0;
  for (const val of values) {
    if (val === null || val === undefined || typeof val === 'boolean') continue;
    if (typeof val === 'number') {
      if (Number.isFinite(val)) {
        sum += val;
        numericCount += 1;
      }
      continue;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) continue;
      const num = Number(trimmed);
      if (Number.isFinite(num)) {
        sum += num;
        numericCount += 1;
      }
    }
  }
  return {
    cellCount: values.length,
    numericCount,
    sum: numericCount > 0 ? sum : null,
    avg: numericCount > 0 ? sum / numericCount : null,
  };
}

function formatTelemetryNumber(n: number): string {
  return Number.isInteger(n)
    ? n.toLocaleString()
    : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export interface GridBottomBarProps {
  isReadOnly?: boolean;
  // Row Operations
  onAddRow?: () => void;
  onDeleteRow?: () => void;
  canDelete?: boolean;

  // Auto-Commit vs Staging Mode
  isAutoCommit?: boolean;
  onToggleAutoCommit?: () => void;

  // Pending Changes
  hasPendingChanges?: boolean;
  pendingCount?: number;
  onCommit?: () => void;
  onDiscard?: () => void;
  isCommitting?: boolean;

  // Stop
  onStop?: () => void;
  isLoading?: boolean;

  // Pagination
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
  loadedRowsCount?: number;
  hasMoreLazy?: boolean;
  isLoadingMore?: boolean;
  onToggleLazyAll?: (enabled: boolean) => void;
  onLoadMoreLazy?: () => void;

  // View Mode
  viewMode?: 'grid' | 'form';
  onViewModeChange?: (mode: 'grid' | 'form') => void;

  // Multi-cell Selection Telemetry
  selectionTelemetry?: SelectionTelemetry | null;
}

export const GridBottomBar: React.FC<GridBottomBarProps> = React.memo(({
  isReadOnly = false,
  onAddRow,
  onDeleteRow,
  canDelete = false,
  isAutoCommit = true,
  onToggleAutoCommit,
  hasPendingChanges = false,
  pendingCount = 0,
  onCommit,
  onDiscard,
  isCommitting = false,
  onStop,
  isLoading = false,
  page = 1,
  pageSize = 100,
  totalRows = 0,
  onPageChange,
  onPageSizeChange,
  isApproximateCount = false,
  onExactCount,
  isCountingExact = false,
  paginationMode = 'offset',
  canUseKeyset = false,
  onTogglePaginationMode,
  hasMoreKeyset = false,
  isLazyAll = false,
  loadedRowsCount = 0,
  hasMoreLazy = false,
  isLoadingMore = false,
  onToggleLazyAll,
  onLoadMoreLazy,
  viewMode = 'grid',
  onViewModeChange,
  selectionTelemetry = null,
}) => {
  const { t } = useTranslation();
  const [showCustomInput, setShowCustomInput] = React.useState(false);
  const scrollBarRef = React.useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = React.useState(false);
  const [canScrollRight, setCanScrollRight] = React.useState(false);
  const [customDraft, setCustomDraft] = React.useState(String(pageSize));

  const updateScrollIndicators = React.useCallback(() => {
    const el = scrollBarRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, []);

  React.useEffect(() => {
    const el = scrollBarRef.current;
    if (!el) return;
    updateScrollIndicators();
    el.addEventListener('scroll', updateScrollIndicators, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateScrollIndicators);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', updateScrollIndicators);
      ro?.disconnect();
    };
  }, [updateScrollIndicators]);
  const presetSizes = [50, 100, 500, 1000];
  const isCustomSize = !isLazyAll && !presetSizes.includes(pageSize);

  const commitCustomSize = () => {
    const parsed = Number.parseInt(customDraft.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      setShowCustomInput(false);
      return;
    }
    const clamped = Math.min(50000, Math.max(1, parsed));
    setShowCustomInput(false);
    if (isLazyAll) {
      onToggleLazyAll?.(false);
    }
    onPageSizeChange?.(clamped);
  };
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));

  return (
    <div className="relative flex-shrink-0 bg-panel border-t border-line">
      {canScrollLeft && (
        <div
          aria-hidden="true"
          data-testid="grid-bottom-bar-fade-left"
          className="pointer-events-none absolute inset-y-0 left-0 w-6 z-10 bg-gradient-to-r from-[var(--bg-panel)] to-transparent"
        />
      )}
      {canScrollRight && (
        <div
          aria-hidden="true"
          data-testid="grid-bottom-bar-fade-right"
          className="pointer-events-none absolute inset-y-0 right-0 w-6 z-10 bg-gradient-to-l from-[var(--bg-panel)] to-transparent"
        />
      )}
      <div
        ref={scrollBarRef}
        data-testid="grid-bottom-bar"
        className="min-h-[30px] h-[30px] text-xs flex items-center justify-between gap-2 px-2 select-none whitespace-nowrap overflow-x-auto no-scrollbar"
      >
      {/* Left: Row actions, commit/discard, and refresh */}
      <div className="flex items-center gap-1 shrink-0">
        {isReadOnly && (
          <span
            data-testid="grid-readonly-badge"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-amber-500/15 text-amber-500 border border-amber-500/30 mr-1"
            title={t('grid.readOnlyTitle', 'Read-Only Mode: Data modifications are disabled')}
          >
            <Lock size={11} />
            <span>{t('grid.readOnly', 'Read-Only')}</span>
          </span>
        )}
        {onAddRow && (
          <button
            type="button"
            onClick={onAddRow}
            disabled={isLoading}
            aria-label="Add Row"
            title={t('grid.addRowTitle', 'Add new row')}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-text hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 disabled:opacity-40 transition-colors"
          >
            <Plus size={13} className="text-emerald-500" />
            <span className="text-[11px] font-medium hidden xl:inline">{t('grid.addRow', 'Add Row')}</span>
          </button>
        )}

        {onDeleteRow && (
          <button
            type="button"
            onClick={onDeleteRow}
            disabled={!canDelete || isLoading}
            aria-label="Delete selected row"
            title={t('grid.deleteTitle', 'Delete selected row(s)')}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-danger hover:bg-danger/10 disabled:opacity-40 transition-colors"
          >
            <Minus size={13} />
            <span className="text-[11px] font-medium hidden xl:inline">{t('grid.delete', 'Delete')}</span>
          </button>
        )}

        {/* Commit / Discard Stage */}
        <div className="h-3.5 w-px bg-line mx-1" />

        {onToggleAutoCommit && (
          <button
            type="button"
            onClick={onToggleAutoCommit}
            aria-label="Toggle Auto-Commit Mode"
            title={
              isAutoCommit
                ? 'Auto-commit is ON (Changes save directly). Click to switch to Staging Mode.'
                : 'Staging Mode (Manual Commit). Click to switch to Auto-Commit.'
            }
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
              isAutoCommit
                ? 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10'
                : 'bg-amber-500/15 text-amber-500 border border-amber-500/30 hover:bg-amber-500/25'
            }`}
          >
            {isAutoCommit ? (
              <>
                <Zap size={11} className="text-amber-500" />
                <span className="hidden xl:inline">{t('grid.autoCommitOn', 'Auto-Commit: On')}</span>
                <span className="xl:hidden">{t('grid.auto', 'Auto')}</span>
              </>
            ) : (
              <>
                <Edit3 size={11} className="text-amber-500" />
                <span className="hidden xl:inline">{t('grid.stagingMode', 'Staging Mode')}</span>
                <span className="xl:hidden">{t('grid.stage', 'Stage')}</span>
              </>
            )}
          </button>
        )}

        {onCommit && (
          <button
            type="button"
            onClick={onCommit}
            disabled={!hasPendingChanges || isCommitting || isLoading}
            aria-label="Commit Changes"
            title={hasPendingChanges ? `Commit ${pendingCount} pending change(s)` : 'No pending changes'}
            className="flex items-center gap-1 px-2 py-0.5 rounded font-medium text-[11px] bg-accent/15 text-accent border border-accent/30 hover:bg-accent hover:text-accent-fg disabled:opacity-30 disabled:pointer-events-none transition-all"
          >
            <Check size={12} strokeWidth={2.5} />
            <span>{t('grid.commit', 'Commit')} {pendingCount > 0 && `(${pendingCount})`}</span>
          </button>
        )}

        {onDiscard && (
          <button
            type="button"
            onClick={onDiscard}
            disabled={!hasPendingChanges || isCommitting || isLoading}
            aria-label="Discard Changes"
            title={t('grid.discardTitle', 'Discard all pending changes')}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-muted hover:text-danger hover:bg-danger/10 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <X size={12} />
            <span className="hidden xl:inline">{t('grid.discard', 'Discard')}</span>
          </button>
        )}

        {isLoading && onStop && (
          <>
            <div className="h-3.5 w-px bg-line mx-1" />
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop Loading"
              title="Cancel query execution"
              className="p-1 rounded text-danger hover:bg-danger/10 transition-colors"
            >
              <Square size={12} fill="currentColor" />
            </button>
          </>
        )}
      </div>

      {/* Center: Pagination controls */}
      <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted shrink-0">
        {isLazyAll ? (
          <>
            <span data-testid="lazy-all-status" className="px-1 text-text select-text">
              {t('grid.lazyLoadedStatus', {
                count: loadedRowsCount.toLocaleString(),
                defaultValue: `Loaded ${loadedRowsCount.toLocaleString()} rows (Lazy)`,
              })}
            </span>
            {hasMoreLazy && onLoadMoreLazy && (
              <button
                type="button"
                data-testid="lazy-load-more-btn"
                onClick={onLoadMoreLazy}
                disabled={isLoadingMore || isLoading}
                className="px-1.5 py-0.5 rounded text-[10px] border border-line text-accent hover:bg-accent/10 disabled:opacity-40 transition-colors"
              >
                {isLoadingMore
                  ? t('grid.loadingMore', 'Loading...')
                  : t('grid.loadMore', 'Load more')}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onPageChange?.(1)}
              disabled={page <= 1 || isLoading}
              aria-label="First page"
              title="First page"
              className="p-1 rounded hover:text-text hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
            >
              <ChevronsLeft size={13} />
            </button>

            <button
              type="button"
              onClick={() => onPageChange?.(page - 1)}
              disabled={page <= 1 || isLoading}
              aria-label="Previous page"
              title="Previous page"
              className="p-1 rounded hover:text-text hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
            >
              <ChevronLeft size={13} />
            </button>

            <span className="px-1 text-text select-text">
              {paginationMode === 'keyset'
                ? t('grid.pageKeyset', { page, defaultValue: `Page ${page} (Keyset)` })
                : t('grid.pageOfTotal', { page, total: totalPages, defaultValue: `Page ${page} of ${totalPages}` })}
            </span>

            <button
              type="button"
              onClick={() => onPageChange?.(page + 1)}
              disabled={(paginationMode === 'keyset' ? !hasMoreKeyset : page >= totalPages) || isLoading}
              aria-label="Next page"
              title="Next page"
              className="p-1 rounded hover:text-text hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
            >
              <ChevronRight size={13} />
            </button>

            <button
              type="button"
              onClick={() => onPageChange?.(totalPages)}
              disabled={paginationMode === 'keyset' || page >= totalPages || isLoading}
              aria-label="Last page"
              title="Last page"
              className="p-1 rounded hover:text-text hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
            >
              <ChevronsRight size={13} />
            </button>

            {canUseKeyset && onTogglePaginationMode && (
              <button
                type="button"
                data-testid="keyset-mode-toggle"
                onClick={onTogglePaginationMode}
                disabled={isLoading}
                title={
                  paginationMode === 'keyset'
                    ? 'Using fast Keyset (cursor) pagination. Click to switch to Offset pagination.'
                    : 'Using Offset pagination. Click to switch to fast Keyset pagination.'
                }
                className={`ml-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
                  paginationMode === 'keyset'
                    ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30 font-medium'
                    : 'border-line text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10'
                }`}
              >
                {paginationMode === 'keyset' ? 'Keyset' : 'Offset'}
              </button>
            )}
          </>
        )}

        {(onPageSizeChange || onToggleLazyAll) && (
          showCustomInput ? (
            <div className="ml-1 flex items-center gap-1">
              <input
                type="number"
                data-testid="custom-page-size-input"
                min={1}
                max={50000}
                value={customDraft}
                onChange={(e) => setCustomDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitCustomSize();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setShowCustomInput(false);
                  }
                }}
                autoFocus
                aria-label="Custom rows per page"
                className="w-16 h-[22px] bg-grid border border-accent rounded px-1.5 text-[10px] text-text focus:outline-none"
              />
              <button
                type="button"
                data-testid="custom-page-size-apply"
                onClick={commitCustomSize}
                aria-label="Apply custom rows per page"
                className="p-0.5 rounded text-emerald-500 hover:bg-emerald-500/10"
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                onClick={() => setShowCustomInput(false)}
                aria-label="Cancel custom rows per page"
                className="p-0.5 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <AppSelect
              size="xs"
              value={isLazyAll ? '__all__' : String(pageSize)}
              onChange={(val) => {
                if (val === '__custom__') {
                  setCustomDraft(String(pageSize));
                  setShowCustomInput(true);
                  return;
                }
                if (val === '__all__') {
                  onToggleLazyAll?.(true);
                  return;
                }
                const num = Number(val);
                if (isLazyAll) {
                  onToggleLazyAll?.(false);
                }
                onPageSizeChange?.(num);
              }}
              aria-label="Rows per page"
              title={t('grid.rowsPerPage', 'Rows per page')}
              popoverMinWidth={130}
              className="ml-1 !h-[22px] !px-1.5 !text-[10px] !bg-transparent"
              options={[
                ...presetSizes.map((sz) => ({ value: String(sz), label: String(sz) })),
                ...(isCustomSize
                  ? [{ value: String(pageSize), label: pageSize.toLocaleString() }]
                  : []),
                ...(onPageSizeChange
                  ? [{ value: '__custom__', label: t('grid.customPageSize', 'Custom...') }]
                  : []),
                ...(onToggleLazyAll
                  ? [{ value: '__all__', label: t('grid.allLazy', 'All (Lazy)') }]
                  : []),
              ]}
            />
          )
        )}
      </div>

      {/* Right: Selection telemetry, record count & View Mode toggles */}
      <div className="flex items-center gap-2 shrink-0">
        {selectionTelemetry && selectionTelemetry.cellCount > 1 && (
          <span
            data-testid="grid-selection-telemetry"
            className="flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-accent/10 text-accent border border-accent/20 text-[11px] font-medium tabular-nums"
            title={
              selectionTelemetry.sum !== null && selectionTelemetry.avg !== null
                ? `${selectionTelemetry.cellCount} cells selected (${selectionTelemetry.numericCount} numeric)`
                : `${selectionTelemetry.cellCount} cells selected`
            }
          >
            <span>
              {t('grid.cellsSelected', {
                count: selectionTelemetry.cellCount,
                defaultValue: `${selectionTelemetry.cellCount.toLocaleString()} cells`,
              })}
            </span>
            {selectionTelemetry.isCalculating ? (
              <>
                <span className="opacity-50">·</span>
                <span className="text-muted">{t('grid.calculating', 'Calculating...')}</span>
              </>
            ) : (
              selectionTelemetry.sum !== null &&
              selectionTelemetry.avg !== null && (
                <>
                  <span className="opacity-50">·</span>
                  <span>SUM {formatTelemetryNumber(selectionTelemetry.sum)}</span>
                  <span className="opacity-50">·</span>
                  <span>AVG {formatTelemetryNumber(selectionTelemetry.avg)}</span>
                </>
              )
            )}
          </span>
        )}
        <span data-testid="grid-row-count" className="text-[11px] text-muted hidden md:inline">
          {isApproximateCount
            ? t('editor.approximateRows', {
                count: totalRows.toLocaleString(),
                defaultValue: `~${totalRows.toLocaleString()} rows (approx.)`,
              })
            : t('grid.rowsCount', { count: totalRows.toLocaleString(), defaultValue: `${totalRows.toLocaleString()} rows` })}
        </span>
        {isApproximateCount && onExactCount && (
          <button
            type="button"
            data-testid="exact-count-btn"
            onClick={onExactCount}
            disabled={isCountingExact || isLoading}
            className="px-1.5 py-0.5 rounded text-[10px] border border-line text-accent hover:bg-accent/10 disabled:opacity-40 transition-colors"
            title={t('grid.exactTitle', 'Count exact number of rows (SELECT COUNT(*))')}
          >
            {isCountingExact ? t('grid.counting', 'Counting...') : t('grid.exact', 'Exact')}
          </button>
        )}

        {onViewModeChange && (
          <div className="flex items-center border border-line rounded overflow-hidden">
            <button
              type="button"
              onClick={() => onViewModeChange('grid')}
              aria-label="Grid View"
              title="Grid Table View"
              className={`p-1 transition-colors ${
                viewMode === 'grid'
                  ? 'bg-accent/20 text-accent font-semibold'
                  : 'text-muted hover:text-text'
              }`}
            >
              <LayoutGrid size={12} />
            </button>
            <button
              type="button"
              onClick={() => onViewModeChange('form')}
              aria-label="Form View"
              title="Form Record View"
              className={`p-1 transition-colors ${
                viewMode === 'form'
                  ? 'bg-accent/20 text-accent font-semibold'
                  : 'text-muted hover:text-text'
              }`}
            >
              <FileText size={12} />
            </button>
          </div>
        )}
      </div>
      </div>
    </div>
  );
});

export default GridBottomBar;
