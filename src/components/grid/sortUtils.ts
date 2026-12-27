import { CellValue, ColumnMeta, SortRule } from '../../types/db';

/**
 * Checks whether a CellValue represents a SQL NULL.
 */
export function isNullCellValue(val: CellValue): boolean {
  return val === null || val === undefined || val === 'Null';
}

/**
 * Extracts a normalized raw primitive for comparison.
 */
export function normalizeForSort(val: CellValue): number | boolean | string | null {
  if (isNullCellValue(val)) return null;

  if (typeof val === 'number') return val;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return val;

  if (typeof val === 'object') {
    const record = val as Record<string, unknown>;
    if (typeof record.Integer === 'number') return record.Integer;
    if (typeof record.Float === 'number') return record.Float;
    if (typeof record.Boolean === 'boolean') return record.Boolean;
    if (typeof record.Text === 'string') return record.Text;
    if ('Json' in record) return JSON.stringify(record.Json);
    if (typeof record.Bytes === 'string') return record.Bytes;
    return JSON.stringify(val);
  }

  return String(val);
}

const stringCollator = new Intl.Collator();

/**
 * Compares two CellValues.
 * Returns negative if a < b, positive if a > b, 0 if equal.
 * Note: NULL values are considered equal to each other.
 */
export function comparePrimitives(
  aNorm: number | boolean | string,
  bNorm: number | boolean | string
): number {
  if (typeof aNorm === 'number' && typeof bNorm === 'number') {
    return aNorm - bNorm;
  }
  if (typeof aNorm === 'boolean' && typeof bNorm === 'boolean') {
    return aNorm === bNorm ? 0 : aNorm ? 1 : -1;
  }
  return stringCollator.compare(String(aNorm), String(bNorm));
}

/**
 * Sorts in-memory rows based on one or more sort rules (or a single column name + direction).
 * NULL values are positioned at the bottom regardless of sort direction.
 */
export function sortInMemoryRows(
  columns: ColumnMeta[],
  rows: CellValue[][],
  sortColOrRules: string | SortRule[],
  sortDir: 'ASC' | 'DESC' = 'ASC'
): CellValue[][] {
  const rules: SortRule[] =
    typeof sortColOrRules === 'string'
      ? [{ column: sortColOrRules, direction: sortDir }]
      : sortColOrRules;

  const resolvedRules = rules
    .map((r) => ({
      colIndex: columns.findIndex((c) => c.name === r.column),
      direction: r.direction,
    }))
    .filter((r) => r.colIndex !== -1);

  if (resolvedRules.length === 0 || rows.length <= 1) {
    return [...rows];
  }

  // Schwartzian transform: normalize sort keys once in O(N) instead of O(N log N) inside comparator.
  const n = rows.length;
  const indices = new Array<number>(n);
  for (let i = 0; i < n; i++) indices[i] = i;

  if (resolvedRules.length === 1) {
    const { colIndex, direction } = resolvedRules[0];
    const dirSign = direction === 'DESC' ? -1 : 1;
    const keys = new Array<number | boolean | string | null>(n);
    for (let i = 0; i < n; i++) {
      keys[i] = normalizeForSort(rows[i][colIndex]);
    }
    indices.sort((ia, ib) => {
      const aNorm = keys[ia];
      const bNorm = keys[ib];
      if (aNorm === null && bNorm === null) return 0;
      if (aNorm === null) return 1;
      if (bNorm === null) return -1;
      const cmp = comparePrimitives(aNorm, bNorm);
      return cmp === 0 ? 0 : cmp * dirSign;
    });
  } else {
    const ruleCount = resolvedRules.length;
    const keyMatrix = new Array<Array<number | boolean | string | null>>(n);
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      const rowKeys = new Array<number | boolean | string | null>(ruleCount);
      for (let r = 0; r < ruleCount; r++) {
        rowKeys[r] = normalizeForSort(row[resolvedRules[r].colIndex]);
      }
      keyMatrix[i] = rowKeys;
    }
    indices.sort((ia, ib) => {
      const ka = keyMatrix[ia];
      const kb = keyMatrix[ib];
      for (let r = 0; r < ruleCount; r++) {
        const aNorm = ka[r];
        const bNorm = kb[r];
        if (aNorm === null && bNorm === null) continue;
        if (aNorm === null) return 1;
        if (bNorm === null) return -1;
        const cmp = comparePrimitives(aNorm, bNorm);
        if (cmp !== 0) {
          return resolvedRules[r].direction === 'DESC' ? -cmp : cmp;
        }
      }
      return 0;
    });
  }

  const sorted = new Array<CellValue[]>(n);
  for (let i = 0; i < n; i++) {
    sorted[i] = rows[indices[i]];
  }
  return sorted;
}
