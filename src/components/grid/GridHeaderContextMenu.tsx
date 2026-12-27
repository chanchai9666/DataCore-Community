import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { CompactSelection, type GridSelection } from '@glideapps/glide-data-grid';
import { normalizeSortState, type SortRule, type TableSortState } from '../../types/db';

export interface GridHeaderContextMenuState {
  colIndex: number;
  colName: string;
  x: number;
  y: number;
}

export interface GridHeaderContextMenuProps {
  menu: GridHeaderContextMenuState;
  activeSortState?: TableSortState;
  onApplySortUpdate: (nextRules: SortRule[]) => void;
  onSelectColumn: (selection: GridSelection) => void;
  onClose: () => void;
}

export const GridHeaderContextMenu: React.FC<GridHeaderContextMenuProps> = React.memo(
  function GridHeaderContextMenu({
    menu,
    activeSortState,
    onApplySortUpdate,
    onSelectColumn,
    onClose,
  }) {
    const { t } = useTranslation();

    useEffect(() => {
      const closeMenu = () => onClose();
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };
      window.addEventListener('click', closeMenu);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('click', closeMenu);
        window.removeEventListener('keydown', onKey);
      };
    }, [onClose]);

    const currentRules = normalizeSortState(activeSortState);
    const existingIdx = currentRules.findIndex((r) => r.column === menu.colName);
    const hasOtherSorts =
      currentRules.length > 1 ||
      (currentRules.length === 1 && currentRules[0].column !== menu.colName);

    return (
      <div
        role="menu"
        data-testid="grid-header-context-menu"
        style={{
          position: 'fixed',
          top: menu.y,
          left: menu.x,
          zIndex: 60,
        }}
        className="w-max min-w-[205px] whitespace-nowrap rounded-md border border-line bg-panel text-text shadow-[var(--shadow-popover)] py-1 px-1 text-xs select-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-2 py-1 text-[11px] font-semibold text-muted border-b border-line mb-1 truncate max-w-[220px]">
          {menu.colName}
        </div>
        <button
          type="button"
          data-testid="header-ctx-sort-asc"
          className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white flex items-center justify-between gap-3"
          onClick={() => {
            onApplySortUpdate([{ column: menu.colName, direction: 'ASC' }]);
            onClose();
          }}
        >
          <span>{t('grid.sortAsc', 'Sort Ascending (ASC)')}</span>
          <span className="text-[10px] opacity-60">▲</span>
        </button>
        <button
          type="button"
          data-testid="header-ctx-sort-desc"
          className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white flex items-center justify-between gap-3"
          onClick={() => {
            onApplySortUpdate([{ column: menu.colName, direction: 'DESC' }]);
            onClose();
          }}
        >
          <span>{t('grid.sortDesc', 'Sort Descending (DESC)')}</span>
          <span className="text-[10px] opacity-60">▼</span>
        </button>
        {hasOtherSorts && (
          <>
            <button
              type="button"
              data-testid="header-ctx-multi-sort-asc"
              className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white"
              onClick={() => {
                const next =
                  existingIdx !== -1
                    ? currentRules.map((r, i) =>
                        i === existingIdx ? { ...r, direction: 'ASC' as const } : r
                      )
                    : [...currentRules, { column: menu.colName, direction: 'ASC' as const }];
                onApplySortUpdate(next);
                onClose();
              }}
            >
              {t('grid.addMultiSortAsc', 'Add to Multi-Sort (ASC)')}
            </button>
            <button
              type="button"
              data-testid="header-ctx-multi-sort-desc"
              className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white"
              onClick={() => {
                const next =
                  existingIdx !== -1
                    ? currentRules.map((r, i) =>
                        i === existingIdx ? { ...r, direction: 'DESC' as const } : r
                      )
                    : [...currentRules, { column: menu.colName, direction: 'DESC' as const }];
                onApplySortUpdate(next);
                onClose();
              }}
            >
              {t('grid.addMultiSortDesc', 'Add to Multi-Sort (DESC)')}
            </button>
          </>
        )}
        {existingIdx !== -1 && (
          <button
            type="button"
            data-testid="header-ctx-remove-sort"
            className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white"
            onClick={() => {
              onApplySortUpdate(currentRules.filter((_, i) => i !== existingIdx));
              onClose();
            }}
          >
            {t('grid.removeColumnSort', 'Remove Column Sort')}
          </button>
        )}
        {currentRules.length > 0 && (
          <button
            type="button"
            data-testid="header-ctx-clear-sort"
            className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white text-amber-600 dark:text-amber-400"
            onClick={() => {
              onApplySortUpdate([]);
              onClose();
            }}
          >
            {t('grid.clearAllSorts', 'Clear All Sorts')}
          </button>
        )}
        <div className="my-1 border-t border-line" />
        <button
          type="button"
          data-testid="header-ctx-select-col"
          className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white"
          onClick={() => {
            onSelectColumn({
              columns: CompactSelection.fromSingleSelection(menu.colIndex),
              rows: CompactSelection.empty(),
              current: undefined,
            });
            onClose();
          }}
        >
          {t('grid.selectEntireColumn', 'Select Column')}
        </button>
        <button
          type="button"
          data-testid="header-ctx-copy-col"
          className="w-full text-left px-2 py-1.5 rounded hover:bg-blue-50 dark:hover:bg-[#094771] hover:text-blue-600 dark:hover:text-white"
          onClick={() => {
            void navigator.clipboard?.writeText?.(menu.colName);
            onClose();
          }}
        >
          {t('grid.copyColumnName', 'Copy Column Name')}
        </button>
      </div>
    );
  }
);
