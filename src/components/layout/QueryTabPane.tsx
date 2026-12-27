import React, { useState, useRef, useEffect, useMemo, useCallback, Suspense, lazy } from 'react';
import { AlertTriangle, Download, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DataGrid } from '../grid/DataGrid';
import { filterInMemoryRows } from '../grid/filterUtils';
import { sortInMemoryRows } from '../grid/sortUtils';
import { useModalStore } from '../../stores/modalStore';
import { formatBytes } from '../../stores/transferMonitorStore';
import type { ConnectionConfig, QueryResult, Tab, TableFilterState, TableSortState } from '../../types/db';
import { normalizeSortState } from '../../types/db';
import { type AppTheme, isDarkTheme } from '../../types/theme';
import type { QueryLazyState, QueryResultWithMeta } from './useQueryTabExecution';

const SqlEditor = lazy(() => import('../editor/SqlEditor').then((m) => ({ default: m.SqlEditor })));

interface QueryTabPaneProps {
  activeTab: Tab;
  connection: ConnectionConfig | undefined;
  theme: AppTheme;
  queryResult: QueryResult | null;
  multiResults: QueryResult[] | undefined;
  currentSubtab: number | 'messages';
  lazyState: QueryLazyState | undefined;
  isRunning?: boolean;
  onQueryResult: (tab: Tab, result: QueryResult, multiResults?: QueryResult[], resultTabId?: string) => void;
  onQueryRunningChange?: (tabId: string, isRunning: boolean) => void;
  onSelectResultSubtab: (tabId: string, subtab: number | 'messages') => void;
  onLoadMoreQueryRows: (tab: Tab) => Promise<void>;
  onExactCountQuery: (tab: Tab) => Promise<void>;
  onUpdateTab: (tabId: string, patch: Partial<Tab>) => void;
}

export const QueryTabPane: React.FC<QueryTabPaneProps> = React.memo(function QueryTabPane({
  activeTab,
  connection,
  theme,
  queryResult,
  multiResults,
  currentSubtab,
  lazyState,
  isRunning = false,
  onQueryResult,
  onQueryRunningChange,
  onSelectResultSubtab,
  onLoadMoreQueryRows,
  onExactCountQuery,
  onUpdateTab,
}) {
  const { t } = useTranslation();

  // Split pane height state for Query tab (editor height in pixels) with localStorage persistence
  const [editorHeight, setEditorHeight] = useState<number>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('datacore-editor-height');
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 100 && parsed <= 1200) {
          return parsed;
        }
      }
    }
    return 260;
  });

  // Split pane layout direction ('vertical' | 'horizontal') with localStorage persistence
  const [splitDirection, setSplitDirection] = useState<'vertical' | 'horizontal'>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('datacore-split-direction');
      if (saved === 'horizontal' || saved === 'vertical') return saved;
    }
    return 'vertical';
  });

  // Split pane width state for Horizontal Split (editor width in pixels) with localStorage persistence
  const [editorWidth, setEditorWidth] = useState<number>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('datacore-editor-width');
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 150 && parsed <= 2500) {
          return parsed;
        }
      }
    }
    return 550;
  });

  const handleToggleSplitDirection = useCallback(
    (dir?: 'vertical' | 'horizontal') => {
      setSplitDirection((prev) => {
        const next = dir ?? (prev === 'vertical' ? 'horizontal' : 'vertical');
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('datacore-split-direction', next);
        }
        return next;
      });
    },
    []
  );

  const isResizingSplitRef = useRef(false);
  const querySplitContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      isResizingSplitRef.current = false;
    };
  }, []);

  const handleSplitResizeMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      isResizingSplitRef.current = true;

      if (splitDirection === 'horizontal') {
        const startX = e.clientX;
        const startWidth = editorWidth;
        let currentWidth = editorWidth;

        const handleMouseMove = (moveEvent: MouseEvent) => {
          if (!isResizingSplitRef.current) return;
          const deltaX = moveEvent.clientX - startX;
          const containerW = querySplitContainerRef.current?.clientWidth || 1000;
          const newWidth = Math.max(150, Math.min(containerW - 150, startWidth + deltaX));
          currentWidth = newWidth;
          setEditorWidth(newWidth);
        };

        const handleMouseUp = () => {
          isResizingSplitRef.current = false;
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('datacore-editor-width', String(currentWidth));
          }
          window.removeEventListener('mousemove', handleMouseMove);
          window.removeEventListener('mouseup', handleMouseUp);
        };

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
      } else {
        const startY = e.clientY;
        const startHeight = editorHeight;
        let currentHeight = editorHeight;

        const handleMouseMove = (moveEvent: MouseEvent) => {
          if (!isResizingSplitRef.current) return;
          const deltaY = moveEvent.clientY - startY;
          const containerH = querySplitContainerRef.current?.clientHeight || 600;
          const newHeight = Math.max(100, Math.min(containerH - 100, startHeight + deltaY));
          currentHeight = newHeight;
          setEditorHeight(newHeight);
        };

        const handleMouseUp = () => {
          isResizingSplitRef.current = false;
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('datacore-editor-height', String(currentHeight));
          }
          window.removeEventListener('mousemove', handleMouseMove);
          window.removeEventListener('mouseup', handleMouseUp);
        };

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
      }
    },
    [editorHeight, editorWidth, splitDirection]
  );

  const hasMulti = Boolean(multiResults && multiResults.length > 1);
  const activeResult = hasMulti
    ? typeof currentSubtab === 'number'
      ? multiResults![currentSubtab]
      : null
    : queryResult;

  const filteredSortedResult = useMemo(() => {
    const raw = activeResult;
    if (!raw) return null;
    let rows = raw.rows;
    if (activeTab.filterState && activeTab.filterState.enabled) {
      rows = filterInMemoryRows(
        raw.columns,
        rows,
        activeTab.filterState.conditions,
        activeTab.filterState.conjunction
      );
    }
    const activeSortRules = normalizeSortState(activeTab.sortState);
    if (activeSortRules.length > 0) {
      rows = sortInMemoryRows(raw.columns, rows, activeSortRules);
    }
    if (rows === raw.rows) return raw;
    return {
      ...raw,
      rows,
    };
  }, [activeResult, activeTab.filterState, activeTab.sortState]);

  const handleEditorQueryResult = useCallback(
    (result: QueryResult, multi?: QueryResult[], resultTabId?: string) => {
      onQueryResult(activeTab, result, multi, resultTabId);
    },
    [activeTab, onQueryResult]
  );

  const handleEditorRunningChange = useCallback(
    (running: boolean, resultTabId?: string) => {
      onQueryRunningChange?.(resultTabId ?? activeTab.id, running);
    },
    [activeTab.id, onQueryRunningChange]
  );

  const handleLoadMore = useCallback(() => {
    void onLoadMoreQueryRows(activeTab);
  }, [activeTab, onLoadMoreQueryRows]);

  const handleExactCount = useCallback(() => {
    void onExactCountQuery(activeTab);
  }, [activeTab, onExactCountQuery]);

  const handleFilterChange = useCallback(
    (newFilter: TableFilterState) => {
      onUpdateTab(activeTab.id, { filterState: newFilter });
    },
    [activeTab.id, onUpdateTab]
  );

  const handleApplyFilter = useCallback(() => {}, []);

  const handleClearFilter = useCallback(() => {
    const cleared: TableFilterState = {
      enabled: false,
      conjunction: 'AND',
      conditions: [
        {
          id: 'c1',
          column: activeResult?.columns?.[0]?.name || '',
          operator: '=',
          value: '',
        },
      ],
    };
    onUpdateTab(activeTab.id, { filterState: cleared });
  }, [activeResult?.columns, activeTab.id, onUpdateTab]);

  const handleSortChange = useCallback(
    (newSort: TableSortState | undefined) => {
      onUpdateTab(activeTab.id, { sortState: newSort });
    },
    [activeTab.id, onUpdateTab]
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

  const handleOpenExportWizard = useCallback(() => {
    const sql = lazyState?.baseSql || activeTab.queryContent || '';
    const safeName =
      activeTab.title
        ?.replace(/[^a-zA-Z0-9_\-\u0E00-\u0E7F]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'query_result';
    useModalStore.getState().openTransferModal({
      type: 'export',
      connectionId: activeTab.connectionId,
      tableName: safeName,
      databaseName: activeTab.databaseName,
      initialQuery: sql,
      totalRows: lazyState?.totalCount,
    });
  }, [activeTab.connectionId, activeTab.databaseName, activeTab.queryContent, activeTab.title, lazyState?.baseSql, lazyState?.totalCount]);

  return (
    <div
      ref={querySplitContainerRef}
      className={`flex-1 flex ${splitDirection === 'horizontal' ? 'flex-row' : 'flex-col'} min-h-0 overflow-hidden relative`}
    >
      {/* SQL Editor */}
      <div
        style={
          splitDirection === 'horizontal'
            ? { width: `${editorWidth}px` }
            : { height: `${editorHeight}px` }
        }
        className="flex flex-col overflow-hidden flex-shrink-0"
      >
        <Suspense fallback={null}>
          <SqlEditor
            tabId={activeTab.id}
            theme={theme}
            splitDirection={splitDirection}
            onToggleSplit={handleToggleSplitDirection}
            isReadOnly={Boolean(connection?.readOnly || connection?.read_only)}
            onQueryResult={handleEditorQueryResult}
            onRunningChange={handleEditorRunningChange}
          />
        </Suspense>
      </div>

      {/* Draggable Split Resizer between Editor and Grid */}
      <div
        data-testid="split-resizer"
        role="separator"
        tabIndex={0}
        aria-orientation={splitDirection === 'horizontal' ? 'vertical' : 'horizontal'}
        aria-label="Resize editor and results"
        aria-valuenow={splitDirection === 'horizontal' ? editorWidth : editorHeight}
        onKeyDown={(e) => {
          if (splitDirection === 'horizontal') {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setEditorWidth((prev) => {
                const next = Math.max(150, prev - 10);
                if (typeof localStorage !== 'undefined') {
                  localStorage.setItem('datacore-editor-width', String(next));
                }
                return next;
              });
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              const containerW = querySplitContainerRef.current?.clientWidth || 1000;
              setEditorWidth((prev) => {
                const next = Math.min(containerW - 150, prev + 10);
                if (typeof localStorage !== 'undefined') {
                  localStorage.setItem('datacore-editor-width', String(next));
                }
                return next;
              });
            }
          } else {
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setEditorHeight((prev) => {
                const next = Math.max(100, prev - 10);
                if (typeof localStorage !== 'undefined') {
                  localStorage.setItem('datacore-editor-height', String(next));
                }
                return next;
              });
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              const containerH = querySplitContainerRef.current?.clientHeight || 600;
              setEditorHeight((prev) => {
                const next = Math.min(containerH - 100, prev + 10);
                if (typeof localStorage !== 'undefined') {
                  localStorage.setItem('datacore-editor-height', String(next));
                }
                return next;
              });
            }
          }
        }}
        onMouseDown={handleSplitResizeMouseDown}
        className={`${
          splitDirection === 'horizontal'
            ? 'w-1.5 h-full cursor-col-resize border-x'
            : 'h-1.5 w-full cursor-row-resize border-y'
        } flex-shrink-0 transition-colors z-10 flex items-center justify-center focus:outline-none focus:ring-1 focus:ring-accent ${
          theme === 'midnight-cassette' || theme === 'terracotta-zine' || theme === 'warm-paper'
            ? 'bg-toolbar border-line hover:bg-accent/50 active:bg-accent'
            : isDarkTheme(theme)
            ? 'bg-gray-900 border-gray-800 hover:bg-blue-600/60 active:bg-blue-600'
            : 'bg-gray-200 border-gray-300 hover:bg-blue-500/60 active:bg-blue-500'
        }`}
      >
        <div
          className={`${
            splitDirection === 'horizontal' ? 'w-0.5 h-8' : 'w-8 h-0.5'
          } rounded-full ${
            isDarkTheme(theme) ? 'bg-gray-600' : 'bg-gray-400'
          }`}
        />
      </div>

      {/* Bottom / Right: Multi-Result Tabs & DataGrid */}
      <div className="flex-1 min-h-[100px] min-w-[200px] flex flex-col overflow-hidden relative">
        {/* Multi-Result Sub-tabs Bar */}
        {hasMulti ? (
          <div
            data-testid="multi-result-tabs-bar"
            className={`flex items-center gap-1 px-2 border-b flex-shrink-0 overflow-x-auto text-xs ${
              theme === 'midnight-cassette' || theme === 'terracotta-zine' || theme === 'warm-paper'
                ? 'bg-panel border-line'
                : isDarkTheme(theme)
                ? 'bg-gray-900 border-gray-800'
                : 'bg-gray-100 border-gray-200'
            }`}
          >
            {multiResults!.map((res, idx) => {
              const stmt = (res as QueryResultWithMeta).statement || '';
              const tblMatch = stmt.match(/\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+[`"']?([a-zA-Z0-9_]+)[`"']?/i);
              const tblName = tblMatch ? tblMatch[1] : null;
              const label = tblName ? `Result ${idx + 1} (${tblName})` : `Result ${idx + 1}`;
              const isSelected = currentSubtab === idx;

              return (
                <button
                  key={idx}
                  data-testid={`result-subtab-${idx}`}
                  type="button"
                  onClick={() => onSelectResultSubtab(activeTab.id, idx)}
                  className={`px-3 py-1.5 font-medium border-b-2 transition-colors ${
                    isSelected
                      ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-blue-500/10'
                      : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                  }`}
                >
                  {label}
                  {res.rows ? (
                    <span className="ml-1.5 text-[10px] opacity-75">({res.rows.length})</span>
                  ) : null}
                </button>
              );
            })}

            <button
              data-testid="result-subtab-messages"
              type="button"
              onClick={() => onSelectResultSubtab(activeTab.id, 'messages')}
              className={`px-3 py-1.5 font-medium border-b-2 transition-colors ${
                currentSubtab === 'messages'
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-blue-500/10'
                  : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
              }`}
            >
              Messages
            </button>
          </div>
        ) : activeResult ? (
          <div
            className={`flex items-center justify-between px-3 py-1 border-b flex-shrink-0 text-xs ${
              theme === 'warm-paper'
                ? 'bg-[#f4efe4] border-[#d6ceb8]'
                : theme === 'terracotta-zine'
                ? 'bg-panel border-line'
                : theme === 'midnight-cassette'
                ? 'bg-panel border-line'
                : isDarkTheme(theme)
                ? 'bg-gray-900 border-gray-800'
                : 'bg-gray-50 border-gray-200'
            }`}
          >
            <div data-testid="query-result-total-badge" className="flex items-center gap-2 text-[11px] font-mono">
              {(() => {
                const loadedCount = filteredSortedResult?.rows.length ?? activeResult.rows?.length ?? 0;
                if (lazyState?.isCountingExact) {
                  return (
                    <span className="text-blue-600 dark:text-blue-400">
                      {t('editor.countingTotal', {
                        loaded: loadedCount.toLocaleString(),
                        defaultValue: `Showing ${loadedCount.toLocaleString()} rows, counting total...`,
                      })}
                    </span>
                  );
                }
                if (lazyState?.totalCount !== undefined) {
                  return (
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                      {lazyState.totalCount > loadedCount
                        ? t('editor.totalFoundShowing', {
                            total: lazyState.totalCount.toLocaleString(),
                            loaded: loadedCount.toLocaleString(),
                            defaultValue: `Total found: ${lazyState.totalCount.toLocaleString()} rows (showing ${loadedCount.toLocaleString()})`,
                          })
                        : t('editor.totalFoundExact', {
                            total: lazyState.totalCount.toLocaleString(),
                            defaultValue: `Total found: ${lazyState.totalCount.toLocaleString()} rows`,
                          })}
                    </span>
                  );
                }
                if (lazyState?.hasMore) {
                  return (
                    <span className="flex items-center gap-2 text-muted">
                      <span>
                        {t('editor.showingPlusRows', {
                          loaded: loadedCount.toLocaleString(),
                          defaultValue: `Showing ${loadedCount.toLocaleString()}+ rows`,
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={handleExactCount}
                        className="px-1.5 py-0.5 rounded text-[10px] border border-line text-accent hover:bg-accent/10 transition-colors"
                      >
                        {t('grid.exact', 'Exact')}
                      </button>
                    </span>
                  );
                }
                return null;
              })()}
            </div>
          </div>
        ) : null}

        {/* Content: Messages view, Chart view, or DataGrid */}
        {hasMulti && currentSubtab === 'messages' ? (
          <div
            data-testid="query-messages-view"
            className={`flex-1 p-4 font-mono text-xs overflow-auto select-text whitespace-pre-wrap ${
              theme === 'midnight-cassette' || theme === 'terracotta-zine' || theme === 'warm-paper'
                ? 'bg-grid text-text'
                : isDarkTheme(theme)
                ? 'bg-gray-950 text-gray-300'
                : 'bg-white text-gray-800'
            }`}
          >
            {multiResults!.map((r, i) => (
              <div key={i} className="mb-3">
                <div className="font-semibold text-blue-500 dark:text-blue-400">
                  [Query {i + 1}] {(r as QueryResultWithMeta).statement || 'Statement'}
                </div>
                <div className="text-gray-500 dark:text-gray-400 mt-0.5">
                  {r.rows
                    ? `${r.rows.length} rows retrieved in ${r.execution_time_ms} ms.`
                    : `${r.rows_affected ?? 0} rows affected in ${r.execution_time_ms} ms.`}
                </div>
              </div>
            ))}
            <div className="mt-4 pt-2 border-t border-gray-700/50 text-emerald-500 font-semibold">
              Total execution time: {multiResults!.reduce((acc, curr) => acc + curr.execution_time_ms, 0)} ms. All statements finished.
            </div>
          </div>
        ) : (
          <>
            {activeResult?.truncated && (
              <div
                data-testid="query-truncation-banner"
                className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-amber-600 dark:text-amber-300 text-xs flex items-center justify-between gap-2 flex-shrink-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>
                    {t('editor.truncationWarning', {
                      rows: activeResult.rows.length.toLocaleString(),
                      bytes:
                        activeResult.truncation_reason === 'ByteCapReached' && activeResult.truncated_bytes
                          ? ` (${formatBytes(activeResult.truncated_bytes)})`
                          : '',
                      defaultValue: `Result truncated at ${activeResult.rows.length.toLocaleString()} rows${
                        activeResult.truncation_reason === 'ByteCapReached' && activeResult.truncated_bytes
                          ? ` (${formatBytes(activeResult.truncated_bytes)})`
                          : ''
                      } for safety. Please use Export to retrieve the full dataset`,
                    })}
                  </span>
                </div>
                {activeTab.connectionId && (
                  <button
                    type="button"
                    data-testid="truncation-export-btn"
                    onClick={handleOpenExportWizard}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium shrink-0 transition-colors cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>{t('editor.exportAllBtn', 'Export...')}</span>
                  </button>
                )}
              </div>
            )}
            <DataGrid
              data={filteredSortedResult}
              isLoading={isRunning}
              loadingText={t('queryBuilder.executingQuery', 'Executing query...')}
              theme={theme}
              isLazyAll={Boolean(lazyState?.isLazy)}
              hasMoreLazy={Boolean(lazyState?.hasMore)}
              isLoadingMore={Boolean(lazyState?.isLoadingMore)}
              onLoadMoreLazy={handleLoadMore}
              totalRows={lazyState?.totalCount ?? filteredSortedResult?.rows.length}
              isApproximateCount={Boolean(lazyState && lazyState.totalCount === undefined)}
              isCountingExact={Boolean(lazyState?.isCountingExact)}
              onExactCount={lazyState ? handleExactCount : undefined}
              filterState={activeTab.filterState}
              onFilterChange={handleFilterChange}
              onApplyFilter={handleApplyFilter}
              onClearFilter={handleClearFilter}
              sortState={activeTab.sortState}
              onSortChange={handleSortChange}
              columnWidths={activeTab.columnWidths}
              onColumnResize={handleColumnResize}
              driver={connection?.driver}
              onExport={activeTab.connectionId ? handleOpenExportWizard : undefined}
            />
          </>
        )}
        {isRunning && hasMulti && currentSubtab === 'messages' && (
          <div
            data-testid="query-results-loading-overlay"
            role="status"
            aria-live="polite"
            aria-busy="true"
            className="absolute inset-0 z-20 flex items-center justify-center bg-panel/80"
          >
            <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-lg border border-line bg-panel text-text shadow-[var(--shadow-popover)] text-[13px] font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-accent" />
              <span>{t('queryBuilder.executingQuery', 'Executing query...')}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
