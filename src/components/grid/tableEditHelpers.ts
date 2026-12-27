import type { CellValue, ColumnMeta } from '../../types/db';
import { computeRowKey, type CellChange } from '../../stores/pendingChangesStore';
import { isDateTimeType, isNumericType } from '../../api/queryBuilder';

export {
  quoteIdentifier as escapeIdentifier,
  qualifyTable as formatTableName,
  formatSqlLiteral,
  buildUpdateSql,
  buildDeleteSql,
  buildInsertSql,
} from '../../api/queryBuilder';

/**
 * Returns true if the column data type represents a boolean type.
 */
export function isBooleanType(dataType: string): boolean {
  const lower = dataType.toLowerCase();
  return lower === 'bool' || lower.includes('boolean') || lower === 'tinyint(1)' || lower === 'bit';
}

const STRICT_INT_RE = /^[+-]?\d+$/;
const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

function isIntegerDataType(dataType: string): boolean {
  const lower = dataType.toLowerCase();
  return (
    lower.includes('int') ||
    lower.includes('serial') ||
    lower === 'bigint' ||
    lower === 'smallint' ||
    lower === 'tinyint' ||
    lower === 'mediumint'
  );
}

/**
 * Parses a numeric string while preserving full precision for BIGINT (> 2^53-1)
 * and high-precision DECIMAL/NUMERIC strings (> 15 significant digits) as strings.
 */
export function parseNumericPreservingPrecision(
  trimmed: string,
  isIntegerCol: boolean
): number | string | null {
  if (STRICT_INT_RE.test(trimmed)) {
    try {
      const bi = BigInt(trimmed);
      if (bi >= MIN_SAFE_BIGINT && bi <= MAX_SAFE_BIGINT) {
        return Number(trimmed);
      }
      return trimmed;
    } catch {
      return null;
    }
  }
  if (isIntegerCol) {
    return null;
  }
  if (!STRICT_DECIMAL_RE.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return null;
  }
  const sigDigits = trimmed.replace(/^[+-]/, '').replace(/[eE].*$/, '').replace('.', '').replace(/^0+/, '');
  if (sigDigits.length > 15) {
    return trimmed;
  }
  return num;
}

/**
 * Sanitizes and coerces user input from grid editing based on column type.
 * Converts '0' or empty inputs on nullable date/time columns to null.
 * Normalizes NOW/CURRENT_TIMESTAMP keywords.
 * Converts empty strings on nullable numeric columns to null.
 * Preserves BIGINT > 2^53-1 as strings and preserves literal "NULL" strings on text columns.
 */
export function sanitizeEditedCellValue(
  val: unknown,
  column?: ColumnMeta
): unknown {
  if (val === null || val === undefined) {
    return null;
  }

  const dataType = column?.data_type || '';
  const isDateTime = isDateTimeType(dataType);
  const isNumeric = isNumericType(dataType);
  const isBool = isBooleanType(dataType);
  const isNullable = column?.nullable !== false;

  if (typeof val === 'string') {
    const trimmed = val.trim();
    const upper = trimmed.toUpperCase();

    if (isDateTime) {
      if (upper === 'NULL' || trimmed === '' || trimmed === '0') {
        return isNullable ? null : val;
      }
      if (upper === 'NOW' || upper === 'NOW()' || upper === 'CURRENT_TIMESTAMP') {
        return 'NOW()';
      }
      return trimmed;
    }

    if (isNumeric) {
      if (upper === 'NULL' || trimmed === '') {
        return isNullable ? null : 0;
      }
      const parsed = parseNumericPreservingPrecision(trimmed, isIntegerDataType(dataType));
      if (parsed !== null) {
        return parsed;
      }
      return val;
    }

    if (isBool) {
      if (upper === 'NULL' || trimmed === '') {
        return isNullable ? null : val;
      }
      const lower = trimmed.toLowerCase();
      if (lower === 'true' || lower === '1' || lower === 't') return true;
      if (lower === 'false' || lower === '0' || lower === 'f') return false;
      return val;
    }

    // Text / JSON / untyped columns: NEVER coerce literal "NULL" string to SQL null
    return val;
  }

  if (typeof val === 'number') {
    if (isNaN(val)) return null;
    if (isDateTime && val === 0) {
      return isNullable ? null : val;
    }
    return val;
  }

  return val;
}

/**
 * Converts a plain JS value into the tagged CellValue representation used in table rows.
 */
export function toCellValue(val: unknown): CellValue {
  if (val === null || val === undefined) {
    return 'Null';
  }
  if (typeof val === 'boolean') {
    return { Boolean: val };
  }
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { Integer: val } : { Float: val };
  }
  if (typeof val === 'object') {
    return val as CellValue;
  }
  return { Text: String(val) };
}

export interface ApplyTableMutationsParams {
  rows: CellValue[][];
  columns: ColumnMeta[];
  cellEdits?: Record<string, CellChange>;
  addedRows?: Record<string, unknown>[];
  /** Pre-resolved full rows returned from INSERT RETURNING * / OUTPUT INSERTED.* / LAST_INSERT_ID */
  resolvedAddedRows?: CellValue[][];
  deletedRowIndices?: number[];
  deletedRowKeys?: string[];
}

/**
 * Maps a returned QueryResult row into the target table's column order.
 */
export function mapReturnedRowToTableRow(
  returnedRow: CellValue[],
  returnedColumns: ColumnMeta[],
  tableColumns: ColumnMeta[],
  fallbackRecord: Record<string, unknown> = {}
): CellValue[] {
  const indexByName = new Map<string, number>();
  returnedColumns.forEach((col, idx) => {
    indexByName.set(col.name.toLowerCase(), idx);
  });

  return tableColumns.map((col, colIdx) => {
    const retIdx = indexByName.get(col.name.toLowerCase());
    if (retIdx !== undefined && retIdx < returnedRow.length) {
      return returnedRow[retIdx];
    }
    if (returnedColumns.length === 0 && colIdx < returnedRow.length) {
      return returnedRow[colIdx];
    }
    return toCellValue(fallbackRecord[col.name]);
  });
}

/**
 * Applies committed cell edits, row deletions, and row additions to the in-memory
 * grid rows without reloading the table from the database.
 */
export function applyTableMutations(params: ApplyTableMutationsParams): {
  rows: CellValue[][];
  rowDelta: number;
} {
  const {
    rows,
    columns,
    cellEdits = {},
    addedRows = [],
    resolvedAddedRows,
    deletedRowIndices = [],
    deletedRowKeys = [],
  } = params;

  const nextRows: CellValue[][] = rows.map((row) => [...row]);

  const editList = Object.values(cellEdits);
  const needsRowKeyIndex =
    deletedRowKeys.length > 0 || editList.some((edit) => Boolean(edit.rowKey));
  const rowKeyToIdx = new Map<string, number>();
  if (needsRowKeyIndex) {
    rows.forEach((row, idx) => {
      rowKeyToIdx.set(computeRowKey(row, columns), idx);
    });
  }

  for (const edit of editList) {
    const targetRowIdx = edit.rowKey ? rowKeyToIdx.get(edit.rowKey) : edit.rowIndex;
    if (targetRowIdx === undefined || targetRowIdx < 0 || targetRowIdx >= nextRows.length) {
      continue;
    }
    const namedColIdx = edit.colName
      ? columns.findIndex((c) => c.name === edit.colName)
      : -1;
    const targetColIdx = namedColIdx >= 0 ? namedColIdx : edit.colIndex;
    if (targetColIdx >= 0 && targetColIdx < columns.length) {
      nextRows[targetRowIdx][targetColIdx] = toCellValue(edit.newValue);
    }
  }

  const deletedIdxSet = new Set<number>(deletedRowIndices);
  for (const dk of deletedRowKeys) {
    const idx = rowKeyToIdx.get(dk);
    if (idx !== undefined) {
      deletedIdxSet.add(idx);
    }
  }

  const survivingRows =
    deletedIdxSet.size > 0
      ? nextRows.filter((_, idx) => !deletedIdxSet.has(idx))
      : nextRows;

  const appendedRows: CellValue[][] = resolvedAddedRows
    ? resolvedAddedRows
    : addedRows.map((record) => columns.map((col) => toCellValue(record[col.name])));

  const finalRows = [...survivingRows, ...appendedRows];
  const removedFromPage = nextRows.length - survivingRows.length;
  const totalDeletedCount = Math.max(
    removedFromPage,
    deletedRowIndices.length + deletedRowKeys.length
  );
  const rowDelta = appendedRows.length - totalDeletedCount;

  return { rows: finalRows, rowDelta };
}
