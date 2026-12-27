import type { ColumnMeta, FilterCondition, CellValue } from '../../types/db';
import { escapeSqlStringLiteral, quoteIdentifier } from '../../api/queryBuilder';
import { parseMultiValues } from '../../utils/multiValueParser';

/**
 * Determines if a string value can safely be emitted as an unquoted numeric literal in SQL.
 * Values with leading zeros (e.g. "0123", "-0123") must retain quotes to prevent type coercion
 * errors on PostgreSQL or loss of leading zeros in SQLite/MySQL.
 */
export const isSafeUnquotedNumber = (val: string): boolean => {
  if (/^-?0\d+/.test(val)) return false;
  return /^-?\d+(\.\d+)?$/.test(val);
};

export const isNumericDataType = (dataType?: string): boolean => {
  if (!dataType) return false;
  const upper = dataType.toUpperCase();
  return /\b(INT|INT2|INT4|INT8|SMALLINT|INTEGER|BIGINT|TINYINT|MEDIUMINT|REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL|NUMBER|MONEY|SMALLMONEY)\b/.test(
    upper
  );
};

export function isFilterConditionActive(c: FilterCondition): boolean {
  if (c.enabled === false || !c.column) return false;
  if (c.operator === 'IS NULL' || c.operator === 'IS NOT NULL') return true;
  if (c.operator === 'IN' || c.operator === 'NOT IN') {
    return parseMultiValues(c.value ?? '').length > 0;
  }
  if (c.operator === 'BETWEEN') {
    return (
      c.value !== undefined &&
      c.value.trim() !== '' &&
      c.valueTo !== undefined &&
      c.valueTo.trim() !== ''
    );
  }
  return c.value !== undefined && c.value.trim() !== '';
}

/**
 * Builds an escaped SQL WHERE clause string from a list of filter conditions.
 */
export function buildSqlWhereClause(
  conditions: FilterCondition[],
  conjunction: 'AND' | 'OR' = 'AND',
  driver?: string
): string {
  const activeConditions = conditions.filter(isFilterConditionActive);

  if (activeConditions.length === 0) return '';

  const quoteId = (name: string) => quoteIdentifier(name, driver);

  const escapeString = (s: string) => escapeSqlStringLiteral(s, driver);

  const formatScalarLiteral = (raw: string) => {
    if (isSafeUnquotedNumber(raw)) {
      return raw;
    }
    return `'${escapeString(raw)}'`;
  };

  const parts = activeConditions.map((cond) => {
    const col = quoteId(cond.column);
    const val = cond.value?.trim() ?? '';

    switch (cond.operator) {
      case 'IS NULL':
        return `${col} IS NULL`;
      case 'IS NOT NULL':
        return `${col} IS NOT NULL`;
      case 'IN':
      case 'NOT IN': {
        const items = parseMultiValues(val);
        return `${col} ${cond.operator} (${items.map(formatScalarLiteral).join(', ')})`;
      }
      case 'BETWEEN': {
        const valTo = cond.valueTo?.trim() ?? '';
        return `${col} BETWEEN ${formatScalarLiteral(val)} AND ${formatScalarLiteral(valTo)}`;
      }
      case 'LIKE %%': {
        const escaped = escapeString(val);
        return `${col} LIKE '%${escaped}%'`;
      }
      case 'LIKE':
      case 'NOT LIKE': {
        const escaped = escapeString(val);
        const pattern = escaped.includes('%') || escaped.includes('_') ? escaped : `%${escaped}%`;
        return `${col} ${cond.operator} '${pattern}'`;
      }
      default: {
        const ALLOWED_SCALAR_OPS = new Set(['=', '!=', '<>', '<', '>', '<=', '>=']);
        const op = String(cond.operator).trim();
        if (!ALLOWED_SCALAR_OPS.has(op)) {
          throw new Error(`Unsupported filter operator: ${op}`);
        }
        return `${col} ${op} ${formatScalarLiteral(val)}`;
      }
    }
  });

  return parts.reduce((acc, part, idx) => {
    if (idx === 0) return part;
    const rowConj = activeConditions[idx].conjunction ?? conjunction;
    return `${acc} ${rowConj} ${part}`;
  }, '');
}

/**
 * Extracts plain string representation from CellValue.
 */
function extractRawCellValue(val: CellValue): unknown {
  if (val === null || val === undefined || val === 'Null') return null;
  if (typeof val === 'object') {
    const record = val as Record<string, unknown>;
    if ('Text' in record && typeof record.Text === 'string') return record.Text;
    if ('Integer' in record && typeof record.Integer === 'number') return record.Integer;
    if ('Float' in record && typeof record.Float === 'number') return record.Float;
    if ('Boolean' in record && typeof record.Boolean === 'boolean') return record.Boolean;
  }
  return val;
}

function compareScalarValues(cellRaw: unknown, filterVal: string): number {
  const cellRawTrimmed = String(cellRaw).trim();
  // Exact BigInt comparison when both sides are integers (prevents BIGINT > 2^53-1 rounding collisions)
  if (/^[+-]?\d+$/.test(cellRawTrimmed) && /^[+-]?\d+$/.test(filterVal)) {
    const biCell = BigInt(cellRawTrimmed);
    const biFilter = BigInt(filterVal);
    return biCell < biFilter ? -1 : biCell > biFilter ? 1 : 0;
  }

  const numCell = Number(cellRaw);
  const numFilter = Number(filterVal);
  if (!isNaN(numCell) && !isNaN(numFilter) && filterVal !== '') {
    return numCell < numFilter ? -1 : numCell > numFilter ? 1 : 0;
  }

  return String(cellRaw).toLowerCase().localeCompare(filterVal.toLowerCase());
}

interface PreparedInMatcher {
  intValues: Set<bigint>;
  floatValues: Set<number>;
  strValues: Set<string>;
}

interface PreparedCondition {
  cond: FilterCondition;
  colIdx: number | undefined;
  filterVal: string;
  filterStr: string;
  likeNeedle: string;
  valTo: string;
  inMatcher?: PreparedInMatcher;
}

function prepareInMatcher(rawValue: string): PreparedInMatcher {
  const intValues = new Set<bigint>();
  const floatValues = new Set<number>();
  const strValues = new Set<string>();
  const items = parseMultiValues(rawValue);

  for (const item of items) {
    if (/^[+-]?\d+$/.test(item)) {
      intValues.add(BigInt(item));
      const num = Number(item);
      if (Number.isSafeInteger(num)) {
        floatValues.add(num);
      }
    } else if (item !== '') {
      const num = Number(item);
      if (!Number.isNaN(num)) {
        floatValues.add(num);
      }
    }
    strValues.add(item.toLowerCase());
  }

  return { intValues, floatValues, strValues };
}

function matchesPreparedIn(cellRaw: unknown, matcher: PreparedInMatcher): boolean {
  const cellStr = String(cellRaw);
  const cellTrimmed = cellStr.trim();

  if (/^[+-]?\d+$/.test(cellTrimmed)) {
    if (matcher.intValues.has(BigInt(cellTrimmed))) {
      return true;
    }
    if (matcher.floatValues.size > 0) {
      const numCell = Number(cellTrimmed);
      if (Number.isSafeInteger(numCell) && matcher.floatValues.has(numCell)) {
        return true;
      }
    }
    return false;
  }

  if (cellTrimmed !== '' && typeof cellRaw !== 'boolean') {
    const numCell = Number(cellRaw);
    if (!Number.isNaN(numCell) && matcher.floatValues.has(numCell)) {
      return true;
    }
  }

  return matcher.strValues.has(cellStr.toLowerCase());
}

/**
 * Evaluates a single pre-parsed filter condition against a row value in memory.
 */
function evaluateCondition(cellRaw: unknown, prepared: PreparedCondition): boolean {
  const { cond, filterVal, likeNeedle, valTo, inMatcher } = prepared;
  const isNull = cellRaw === null || cellRaw === undefined;

  if (cond.operator === 'IS NULL') return isNull;
  if (cond.operator === 'IS NOT NULL') return !isNull;

  if (isNull) return false;

  switch (cond.operator) {
    case 'IN':
    case 'NOT IN': {
      const matched = inMatcher ? matchesPreparedIn(cellRaw, inMatcher) : false;
      return cond.operator === 'IN' ? matched : !matched;
    }
    case 'LIKE':
    case 'LIKE %%':
      return String(cellRaw).toLowerCase().includes(likeNeedle);
    case 'NOT LIKE':
      return !String(cellRaw).toLowerCase().includes(likeNeedle);
    case 'BETWEEN': {
      return (
        compareScalarValues(cellRaw, filterVal) >= 0 &&
        compareScalarValues(cellRaw, valTo) <= 0
      );
    }
    case '=':
    case '!=':
    case '>':
    case '<':
    case '>=':
    case '<=': {
      const cmp = compareScalarValues(cellRaw, filterVal);
      if (cond.operator === '=') return cmp === 0;
      if (cond.operator === '!=') return cmp !== 0;
      if (cond.operator === '>') return cmp > 0;
      if (cond.operator === '<') return cmp < 0;
      if (cond.operator === '>=') return cmp >= 0;
      if (cond.operator === '<=') return cmp <= 0;
      return false;
    }
    default:
      return true;
  }
}

/**
 * Filters rows in memory based on conditions.
 */
export function filterInMemoryRows(
  columns: ColumnMeta[],
  rows: CellValue[][],
  conditions: FilterCondition[],
  conjunction: 'AND' | 'OR' = 'AND'
): CellValue[][] {
  const activeConditions = conditions.filter(isFilterConditionActive);

  if (activeConditions.length === 0) return rows;

  const colIndexMap = new Map<string, number>();
  columns.forEach((col, idx) => colIndexMap.set(col.name, idx));

  // Pre-parse condition metadata and IN/NOT IN Sets once before iterating rows (O(R + V))
  const orGroups: PreparedCondition[][] = [[]];
  activeConditions.forEach((cond, idx) => {
    const filterVal = (cond.value ?? '').trim();
    const filterStr = filterVal.toLowerCase();
    const prepared: PreparedCondition = {
      cond,
      colIdx: colIndexMap.get(cond.column),
      filterVal,
      filterStr,
      likeNeedle: filterStr.replace(/%/g, ''),
      valTo: (cond.valueTo ?? '').trim(),
      inMatcher:
        cond.operator === 'IN' || cond.operator === 'NOT IN'
          ? prepareInMatcher(cond.value ?? '')
          : undefined,
    };

    if (idx > 0 && (cond.conjunction ?? conjunction) === 'OR') {
      orGroups.push([prepared]);
    } else {
      orGroups[orGroups.length - 1].push(prepared);
    }
  });

  return rows.filter((row) =>
    orGroups.some((andGroup) =>
      andGroup.every((prepared) => {
        if (prepared.colIdx === undefined) return false;
        const cellVal = extractRawCellValue(row[prepared.colIdx]);
        return evaluateCondition(cellVal, prepared);
      })
    )
  );
}
