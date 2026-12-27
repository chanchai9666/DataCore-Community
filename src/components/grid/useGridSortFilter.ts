import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { CompactSelection, type GridSelection } from '@glideapps/glide-data-grid';
import type { TFunction } from 'i18next';
import {
  normalizeSortState,
  type QueryResult,
  type SortRule,
  type TableFilterState,
  type TableSortState,
} from '../../types/db';
import { isFilterConditionActive } from './filterUtils';

interface UseGridSortFilterParams {
  data: QueryResult | null;
  sortState: TableSortState | undefined;
  onSortChange?: (sortState: TableSortState | undefined) => void;
  filterState?: TableFilterState;
  onFilterChange?: (filterState: TableFilterState) => void;
  onClearFilter?: () => void;
  isFilterOpen?: boolean;
  onToggleFilter?: () => void;
  internalFilterOpen: boolean;
  setInternalFilterOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setGridSelection: React.Dispatch<React.SetStateAction<GridSelection>>;
  setHeaderContextMenu: (value: null) => void;
  t: TFunction;
}

export function useGridSortFilter({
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
}: UseGridSortFilterParams) {
  const [internalSortState, setInternalSortState] = useState<TableSortState | undefined>(undefined);
  const activeSortState = sortState !== undefined ? sortState : internalSortState;

  const [internalFilterState, setInternalFilterState] = useState<TableFilterState>({
    enabled: true,
    conjunction: 'AND',
    conditions: [
      {
        id: 'c1',
        column: data?.columns?.[0]?.name || '',
        operator: '=',
        value: '',
      },
    ],
  });

  const activeFilterState = filterState ?? internalFilterState;
  const handleFilterChange = onFilterChange ?? setInternalFilterState;

  const isFilterVisible = isFilterOpen !== undefined ? isFilterOpen : internalFilterOpen;
  const handleToggleFilter = () => {
    if (onToggleFilter) {
      onToggleFilter();
    } else {
      setInternalFilterOpen((prev) => !prev);
    }
  };

  const activeFilterSummary = useMemo(() => {
    if (!activeFilterState?.enabled) return null;
    const active = (activeFilterState.conditions || []).filter(isFilterConditionActive);
    if (active.length === 0) return t('grid.activeFilter', 'Active Filter');
    if (active.length === 1) {
      const c = active[0];
      const val = c.value !== undefined && c.value !== '' ? ` ${c.value}` : '';
      return `${c.column} ${c.operator}${val}`;
    }
    return t('grid.activeFiltersCount', {
      count: active.length,
      defaultValue: `${active.length} active filters`,
    });
  }, [activeFilterState, t]);

  const handleClearActiveFilter = useCallback(() => {
    if (onClearFilter) {
      onClearFilter();
    } else {
      handleFilterChange({
        ...activeFilterState,
        enabled: false,
      });
    }
  }, [onClearFilter, handleFilterChange, activeFilterState]);

  const isAltPressedRef = useRef(false);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') isAltPressedRef.current = true;
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') isAltPressedRef.current = false;
    };
    const handleBlur = () => {
      isAltPressedRef.current = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  const isFilterActive = useMemo(() => {
    return (
      activeFilterState.enabled &&
      activeFilterState.conditions.some(
        (c) =>
          c.column &&
          (c.operator === 'IS NULL' ||
            c.operator === 'IS NOT NULL' ||
            (c.value !== undefined && c.value.trim() !== ''))
      )
    );
  }, [activeFilterState]);

  const activeFilterConditionsCount = useMemo(() => {
    if (!activeFilterState.enabled) return 0;
    return activeFilterState.conditions.filter(
      (c) =>
        c.column &&
        (c.operator === 'IS NULL' ||
          c.operator === 'IS NOT NULL' ||
          (c.value !== undefined && c.value.trim() !== ''))
    ).length;
  }, [activeFilterState]);

  const applySortUpdate = useCallback(
    (nextRules: SortRule[]) => {
      const nextSort: TableSortState | undefined =
        nextRules.length === 0 ? undefined : nextRules.length === 1 ? nextRules[0] : nextRules;
      if (onSortChange) {
        onSortChange(nextSort);
      } else {
        setInternalSortState(nextSort);
      }
    },
    [onSortChange]
  );

  const handleHeaderClicked = useCallback(
    (colIndex: number, event?: any) => {
      if (!data?.columns || colIndex < 0 || colIndex >= data.columns.length) return;
      setHeaderContextMenu(null);
      const isSelectModifier = Boolean(event?.metaKey || event?.ctrlKey);

      if (isSelectModifier) {
        setGridSelection((prev) => {
          const nextCols = prev.columns
            ? prev.columns.add(colIndex)
            : CompactSelection.fromSingleSelection(colIndex);
          return {
            columns: nextCols,
            rows: CompactSelection.empty(),
            current: undefined,
          };
        });
        return;
      }

      event?.preventDefault?.();
      const colName = data.columns[colIndex].name;
      const currentRules = normalizeSortState(activeSortState);
      const isMultiSort = Boolean(event?.shiftKey) && !event?.altKey && !isAltPressedRef.current;

      if (isMultiSort) {
        const existingIdx = currentRules.findIndex((r) => r.column === colName);
        let nextRules: SortRule[];
        if (existingIdx !== -1) {
          const existing = currentRules[existingIdx];
          if (existing.direction === 'ASC') {
            nextRules = currentRules.map((r, i) =>
              i === existingIdx ? { ...r, direction: 'DESC' } : r
            );
          } else {
            nextRules = currentRules.filter((_, i) => i !== existingIdx);
          }
        } else {
          nextRules = [...currentRules, { column: colName, direction: 'ASC' }];
        }
        applySortUpdate(nextRules);
        return;
      }

      const soleRule = currentRules.length === 1 ? currentRules[0] : undefined;
      if (soleRule?.column === colName) {
        if (soleRule.direction === 'ASC') {
          applySortUpdate([{ column: colName, direction: 'DESC' }]);
        } else {
          applySortUpdate([]);
        }
      } else {
        applySortUpdate([{ column: colName, direction: 'ASC' }]);
      }
    },
    [data?.columns, activeSortState, applySortUpdate, setGridSelection, setHeaderContextMenu]
  );

  return {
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
  };
}
