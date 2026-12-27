import type { GridCell, Item } from '@glideapps/glide-data-grid';
import type { TableForeignKeyStructure } from '../../api/queryBuilder';
import { computeRowKey, type TablePendingState } from '../../stores/pendingChangesStore';
import type { CellValue, ColumnMeta, QueryResult } from '../../types/db';
import { isDarkTheme, type AppTheme } from '../../types/theme';
import { createCellContentFromExtracted, extractCellValue } from './gridUtils';
import { toCellValue } from './tableEditHelpers';

export interface GridCellProjectorInput {
  data: QueryResult | null;
  theme: AppTheme;
  foreignKeys?: TableForeignKeyStructure[];
  tableChanges?: TablePendingState;
  rowCache?: WeakMap<CellValue[], (GridCell | undefined)[]>;
  rowKeyCache?: WeakMap<CellValue[], string>;
}

export interface GridCellProjector {
  getCellContent: (cell: Item) => GridCell;
  getRowKey: (rowIndex: number) => string | undefined;
}

interface ColumnRenderDescriptor {
  meta: ColumnMeta;
  isFk: boolean;
}

const EMPTY_CELL: GridCell = createCellContentFromExtracted({
  type: 'null',
  rawValue: null,
  displayString: 'NULL',
});

/**
 * Deep module that encapsulates column descriptors, lazy rowKey resolution,
 * single-pass cell extraction, masking, FK badges, conditional formatting,
 * and row-scoped GridCell caching for smooth 60fps scrolling.
 */
export function createGridCellProjector(input: GridCellProjectorInput): GridCellProjector {
  const {
    data,
    theme,
    foreignKeys,
    tableChanges,
    rowCache = new WeakMap<CellValue[], (GridCell | undefined)[]>(),
    rowKeyCache = new WeakMap<CellValue[], string>(),
  } = input;

  const columns = data?.columns ?? [];
  const rows = data?.rows ?? [];
  const baseRowsCount = rows.length;
  const dark = isDarkTheme(theme);

  const fkColSet = new Set<string>();
  if (foreignKeys?.length) {
    for (const fk of foreignKeys) {
      for (const colName of fk.columnNames) {
        fkColSet.add(colName);
      }
    }
  }

  const descriptors: ColumnRenderDescriptor[] = columns.map((meta) => ({
    meta,
    isFk: fkColSet.has(meta.name),
  }));

  const cellEdits = tableChanges?.cellEdits;
  const deletedRows = tableChanges?.deletedRows;
  const deletedRowIndexSet = new Set(tableChanges?.deletedRowIndices ?? []);
  const hasAnyEditsOrDeletes = Boolean(
    (cellEdits && Object.keys(cellEdits).length > 0) ||
      (deletedRows && Object.keys(deletedRows).length > 0) ||
      deletedRowIndexSet.size > 0
  );

  const getRowKey = (rowIndex: number): string | undefined => {
    if (rowIndex < 0 || rowIndex >= baseRowsCount || !columns.length) return undefined;
    const rowArr = rows[rowIndex];
    if (!rowArr) return undefined;
    let cached = rowKeyCache.get(rowArr);
    if (cached === undefined) {
      cached = computeRowKey(rowArr, columns);
      rowKeyCache.set(rowArr, cached);
    }
    return cached;
  };

  const buildDecoratedCell = (
    rawVal: CellValue | undefined,
    desc: ColumnRenderDescriptor
  ): GridCell => {
    const extracted = extractCellValue(rawVal ?? null);
    let cell = createCellContentFromExtracted(extracted, desc.meta);

    if (
      desc.isFk &&
      extracted.type !== 'null' &&
      'displayData' in cell
    ) {
      const fkColor = dark ? '#60a5fa' : '#2563eb';
      cell = {
        ...cell,
        displayData: `${cell.displayData} ↗`,
        themeOverride: {
          ...cell.themeOverride,
          textDark: fkColor,
          textMedium: fkColor,
        },
      } as GridCell;
    }

    return cell;
  };

  const getCellContent = ([col, row]: Item): GridCell => {
    if (!data || col < 0 || col >= descriptors.length || row < 0) {
      return EMPTY_CELL;
    }
    const desc = descriptors[col];

    // 1. Staged added row
    if (row >= baseRowsCount) {
      const addedRow = tableChanges?.addedRows?.[row - baseRowsCount];
      const rawVal = addedRow ? toCellValue(addedRow[desc.meta.name]) : null;
      const cell = createCellContentFromExtracted(extractCellValue(rawVal), desc.meta);
      return {
        ...cell,
        themeOverride: {
          ...cell.themeOverride,
          bgCell: dark ? 'rgba(16, 185, 129, 0.2)' : 'rgba(209, 250, 229, 0.85)',
        },
      };
    }

    const rowArr = rows[row];
    if (!rowArr) return EMPTY_CELL;

    // 2. Fast path for clean rows: check row-scoped WeakMap cache before computing rowKey
    if (!hasAnyEditsOrDeletes) {
      let cachedRow = rowCache.get(rowArr);
      const hit = cachedRow?.[col];
      if (hit !== undefined) return hit;

      const cell = buildDecoratedCell(rowArr[col], desc);
      if (!cachedRow) {
        cachedRow = new Array<GridCell | undefined>(descriptors.length);
        rowCache.set(rowArr, cachedRow);
      }
      cachedRow[col] = cell;
      return cell;
    }

    // 3. Pending edits / deletes active: resolve rowKey lazily for this row
    const rowKey = getRowKey(row);
    const isDeleted = Boolean(
      (rowKey && deletedRows?.[rowKey]) || deletedRowIndexSet.has(row)
    );
    const keyedEdit = rowKey ? cellEdits?.[`${rowKey}::${desc.meta.name}`] : undefined;
    const legacyEdit = cellEdits?.[`${row}:${col}`];
    const cellEdit = keyedEdit ?? (legacyEdit && !legacyEdit.rowKey ? legacyEdit : undefined);

    if (!isDeleted && !cellEdit) {
      let cachedRow = rowCache.get(rowArr);
      const hit = cachedRow?.[col];
      if (hit !== undefined) return hit;

      const cell = buildDecoratedCell(rowArr[col], desc);
      if (!cachedRow) {
        cachedRow = new Array<GridCell | undefined>(descriptors.length);
        rowCache.set(rowArr, cachedRow);
      }
      cachedRow[col] = cell;
      return cell;
    }

    const rawVal = cellEdit ? toCellValue(cellEdit.newValue) : rowArr[col];
    const cell = buildDecoratedCell(rawVal, desc);

    if (isDeleted) {
      return {
        ...cell,
        themeOverride: {
          ...cell.themeOverride,
          bgCell: dark ? 'rgba(239, 68, 68, 0.2)' : 'rgba(254, 226, 226, 0.85)',
        },
      };
    }

    return {
      ...cell,
      themeOverride: {
        ...cell.themeOverride,
        bgCell: dark ? 'rgba(59, 130, 246, 0.25)' : 'rgba(219, 234, 254, 0.85)',
      },
    };
  };

  return {
    getCellContent,
    getRowKey,
  };
}
