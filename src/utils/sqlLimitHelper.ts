import type { DatabaseDriver } from '../types/db';
import { quoteIdentifier } from '../api/queryBuilder';

export type SafeLimitOption = 1000 | 5000 | 10000 | 'lazy' | 'none';

interface ScanResult {
  firstKeyword: string | null;
  hasOuterLimitOrFetch: boolean;
  hasLockingOrIntoOrWrite: boolean;
  hasMultipleStatements: boolean;
  lastSemicolonIdx: number | null;
  endsWithLineComment: boolean;
}

const CTE_WRITE_KEYWORDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'UPSERT']);

/**
 * Scans SQL outside of string literals, quoted identifiers, comments, and parenthesized subqueries
 * using dialect-aware lexing rules to inspect top-level keywords, LIMIT/FETCH/locking clauses,
 * multi-statement scripts, trailing semicolons, and trailing line comments.
 */
function scanTopLevelSql(sql: string, driver?: DatabaseDriver): ScanResult {
  const d = (driver || '').toLowerCase();
  const isMysql = d === 'mysql' || d === 'mariadb';
  const isPostgresOrDuck = !driver || d === 'postgres' || d === 'duckdb';
  const isSqlite = d === 'sqlite';
  const isMssql = d === 'mssql' || d === 'sqlserver';
  const allowHashComment = isMysql;
  const allowBackslashInSingle = isMysql;
  const allowDollarQuote = isPostgresOrDuck;
  const allowEString = isPostgresOrDuck;
  const allowNestedBlockComment = isPostgresOrDuck;
  const allowBracketIdent = isSqlite || isMssql;

  let depth = 0;
  let i = 0;
  const len = sql.length;
  let firstKeyword: string | null = null;
  const outerTokens: string[] = [];
  let lastSemicolonIdx: number | null = null;
  let sawCodeAfterSemicolon = false;
  let lastSignificantKind: 'code' | 'line_comment' | 'block_comment' | null = null;

  const markCode = () => {
    lastSignificantKind = 'code';
    if (lastSemicolonIdx !== null && depth === 0) {
      sawCodeAfterSemicolon = true;
    }
  };

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // Whitespace
    if (/\s/.test(ch)) {
      if (ch === '\n' && lastSignificantKind === 'line_comment') {
        lastSignificantKind = 'code';
      }
      i++;
      continue;
    }

    // Single-line comment: -- ...
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') {
        i++;
      }
      lastSignificantKind = i < len && sql[i] === '\n' ? 'code' : 'line_comment';
      if (i < len && sql[i] === '\n') i++;
      continue;
    }

    // MySQL single-line comment: # ...
    if (allowHashComment && ch === '#') {
      i++;
      while (i < len && sql[i] !== '\n') {
        i++;
      }
      lastSignificantKind = i < len && sql[i] === '\n' ? 'code' : 'line_comment';
      if (i < len && sql[i] === '\n') i++;
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      let commentDepth = 1;
      while (i < len && commentDepth > 0) {
        if (allowNestedBlockComment && sql[i] === '/' && sql[i + 1] === '*') {
          commentDepth++;
          i += 2;
          continue;
        }
        if (sql[i] === '*' && sql[i + 1] === '/') {
          commentDepth--;
          i += 2;
          continue;
        }
        i++;
      }
      lastSignificantKind = 'block_comment';
      continue;
    }

    // PostgreSQL / DuckDB dollar-quoted string: $$ ... $$ or $tag$ ... $tag$
    if (allowDollarQuote && ch === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        markCode();
        const tag = m[0];
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx !== -1 ? closeIdx + tag.length : len;
        continue;
      }
    }

    // PostgreSQL / DuckDB escape string: E'...' / e'...'
    const isEString =
      allowEString &&
      (ch === 'E' || ch === 'e') &&
      next === "'" &&
      (i === 0 || !/[A-Za-z0-9_]/.test(sql[i - 1]));
    if (ch === "'" || isEString) {
      markCode();
      const useBackslash = allowBackslashInSingle || isEString;
      i += isEString ? 2 : 1;
      while (i < len) {
        if (useBackslash && sql[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Double-quoted or backtick-quoted identifier
    if (ch === '"' || ch === '`') {
      markCode();
      const quote = ch;
      i++;
      while (i < len) {
        if (isMysql && quote === '"' && sql[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === quote && sql[i + 1] === quote) {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // SQLite / MSSQL bracketed identifier [...] (supports MSSQL ]] escaping)
    if (allowBracketIdent && ch === '[') {
      markCode();
      i++;
      while (i < len) {
        if (sql[i] === ']') {
          if (isMssql && sql[i + 1] === ']') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Parentheses
    if (ch === '(') {
      markCode();
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      markCode();
      if (depth > 0) depth--;
      i++;
      continue;
    }

    // Semicolon at top level
    if (ch === ';' && depth === 0) {
      lastSignificantKind = 'code';
      lastSemicolonIdx = i;
      i++;
      continue;
    }

    // Identifier / keyword / number token
    if (/[A-Za-z0-9_$]/.test(ch)) {
      markCode();
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(sql[i])) {
        i++;
      }
      if (depth === 0) {
        const token = sql.slice(start, i);
        const upper = token.toUpperCase();
        if (firstKeyword === null) {
          firstKeyword = upper;
        }
        outerTokens.push(upper);
      }
      continue;
    }

    markCode();
    i++;
  }

  let hasOuterLimitOrFetch = false;
  let hasLockingOrIntoOrWrite = false;

  for (let t = 0; t < outerTokens.length; t++) {
    const tok = outerTokens[t];
    const nextTok = outerTokens[t + 1];

    if (tok === 'LIMIT') {
      hasOuterLimitOrFetch = true;
    }
    if (tok === 'FETCH' && (nextTok === 'FIRST' || nextTok === 'NEXT')) {
      hasOuterLimitOrFetch = true;
    }
    if (tok === 'INTO' || tok === 'OUTFILE' || tok === 'DUMPFILE') {
      hasLockingOrIntoOrWrite = true;
    }
    if (
      tok === 'FOR' &&
      (nextTok === 'UPDATE' || nextTok === 'SHARE' || nextTok === 'NO' || nextTok === 'KEY')
    ) {
      hasLockingOrIntoOrWrite = true;
    }
    if (tok === 'LOCK' && nextTok === 'IN') {
      hasLockingOrIntoOrWrite = true;
    }
    if (firstKeyword === 'WITH' && CTE_WRITE_KEYWORDS.has(tok)) {
      hasLockingOrIntoOrWrite = true;
    }
  }

  return {
    firstKeyword,
    hasOuterLimitOrFetch,
    hasLockingOrIntoOrWrite,
    hasMultipleStatements: sawCodeAfterSemicolon,
    lastSemicolonIdx,
    endsWithLineComment: lastSignificantKind === 'line_comment',
  };
}

/**
 * Checks if the SQL statement is a single SELECT/WITH query that doesn't already specify a LIMIT/FETCH clause.
 * If so, appends a LIMIT clause to prevent memory exhaustion.
 * Driver-aware: skips LIMIT injection on MSSQL (which uses TOP / backend hard cap instead).
 */
export function applySafeLimit(
  sql: string,
  limit: SafeLimitOption,
  driver?: DatabaseDriver
): { modifiedSql: string; isLimited: boolean } {
  if (limit === 'none' || limit === 'lazy' || driver === 'mssql') {
    return { modifiedSql: sql, isLimited: false };
  }

  const trimmed = sql.trim();
  if (!trimmed) {
    return { modifiedSql: sql, isLimited: false };
  }

  const scan = scanTopLevelSql(trimmed, driver);

  if (scan.firstKeyword !== 'SELECT' && scan.firstKeyword !== 'WITH') {
    return { modifiedSql: sql, isLimited: false };
  }

  if (scan.hasOuterLimitOrFetch || scan.hasLockingOrIntoOrWrite || scan.hasMultipleStatements) {
    return { modifiedSql: sql, isLimited: false };
  }

  if (scan.lastSemicolonIdx !== null) {
    const before = trimmed.slice(0, scan.lastSemicolonIdx).replace(/\s+$/, '');
    const after = trimmed.slice(scan.lastSemicolonIdx);
    return {
      modifiedSql: `${before} LIMIT ${limit}${after}`,
      isLimited: true,
    };
  }

  if (scan.endsWithLineComment) {
    return {
      modifiedSql: `${trimmed}\nLIMIT ${limit};`,
      isLimited: true,
    };
  }

  return {
    modifiedSql: `${trimmed} LIMIT ${limit};`,
    isLimited: true,
  };
}

/**
 * Wraps or injects `LIMIT (limit + 1) OFFSET offset` onto a single outer SELECT/WITH query
 * so the caller can detect whether more rows exist (`rows.length > limit`) without running `COUNT(*)`.
 */
export function applyQueryPagination(
  sql: string,
  limit: number,
  offset: number,
  driver?: DatabaseDriver
): { modifiedSql: string; isPaginated: boolean } {
  if (driver === 'mssql' || limit <= 0 || offset < 0) {
    return { modifiedSql: sql, isPaginated: false };
  }

  const trimmed = sql.trim();
  if (!trimmed) {
    return { modifiedSql: sql, isPaginated: false };
  }

  const scan = scanTopLevelSql(trimmed, driver);
  if (scan.firstKeyword !== 'SELECT' && scan.firstKeyword !== 'WITH') {
    return { modifiedSql: sql, isPaginated: false };
  }

  if (scan.hasOuterLimitOrFetch || scan.hasLockingOrIntoOrWrite || scan.hasMultipleStatements) {
    return { modifiedSql: sql, isPaginated: false };
  }

  const fetchSize = limit + 1;
  const clause = `LIMIT ${fetchSize} OFFSET ${offset}`;

  if (scan.lastSemicolonIdx !== null) {
    const before = trimmed.slice(0, scan.lastSemicolonIdx).replace(/\s+$/, '');
    const after = trimmed.slice(scan.lastSemicolonIdx);
    return {
      modifiedSql: `${before} ${clause}${after}`,
      isPaginated: true,
    };
  }

  if (scan.endsWithLineComment) {
    return {
      modifiedSql: `${trimmed}\n${clause};`,
      isPaginated: true,
    };
  }

  return {
    modifiedSql: `${trimmed} ${clause};`,
    isPaginated: true,
  };
}

/**
 * Builds an exact `SELECT COUNT(*) AS total_count FROM (...)` wrapper for a single outer SELECT/WITH query.
 * Returns null if the query cannot be safely wrapped (e.g. non-SELECT or multi-statement).
 */
export function buildQueryCountSql(sql: string, driver?: DatabaseDriver): string | null {
  const trimmed = sql.trim();
  if (!trimmed) return null;

  const scan = scanTopLevelSql(trimmed, driver);
  if (scan.firstKeyword !== 'SELECT' && scan.firstKeyword !== 'WITH') {
    return null;
  }
  if (scan.hasLockingOrIntoOrWrite || scan.hasMultipleStatements) {
    return null;
  }

  const inner =
    scan.lastSemicolonIdx !== null
      ? trimmed.slice(0, scan.lastSemicolonIdx).replace(/\s+$/, '')
      : trimmed;

  const needsNewline = scan.endsWithLineComment ? '\n' : '';
  return `SELECT COUNT(*) AS total_count FROM (${inner}${needsNewline}) AS _datacore_cnt;`;
}

/**
 * Wraps a single SELECT/WITH query in a server-side GROUP BY query so Pivot views
 * can summarize the full dataset without loading every row into browser memory.
 */
export function buildServerPivotSql(params: {
  baseSql: string;
  rowField: string;
  colField: string;
  valueField: string;
  aggregation: 'count' | 'sum' | 'avg' | 'min' | 'max';
  driver?: DatabaseDriver;
}): string | null {
  const trimmed = params.baseSql.trim();
  if (!trimmed || !params.rowField) return null;
  if (params.aggregation !== 'count' && !params.valueField) return null;

  const scan = scanTopLevelSql(trimmed, params.driver);
  if (scan.firstKeyword !== 'SELECT' && scan.firstKeyword !== 'WITH') {
    return null;
  }
  if (scan.hasLockingOrIntoOrWrite || scan.hasMultipleStatements) {
    return null;
  }

  const inner =
    scan.lastSemicolonIdx !== null
      ? trimmed.slice(0, scan.lastSemicolonIdx).replace(/\s+$/, '')
      : trimmed;
  const needsNewline = scan.endsWithLineComment ? '\n' : '';

  const qRow = quoteIdentifier(params.rowField, params.driver);
  const qCol = params.colField ? quoteIdentifier(params.colField, params.driver) : null;
  const qVal = params.valueField ? quoteIdentifier(params.valueField, params.driver) : null;

  const selectParts = [`${qRow} AS _dc_row`];
  const groupParts = [qRow];
  if (qCol) {
    selectParts.push(`${qCol} AS _dc_col`);
    groupParts.push(qCol);
  }

  if (params.aggregation === 'count') {
    selectParts.push('COUNT(*) AS _dc_val');
  } else if (params.aggregation === 'avg') {
    selectParts.push(`SUM(${qVal}) AS _dc_sum`, `COUNT(${qVal}) AS _dc_ncnt`);
  } else {
    const fn = params.aggregation.toUpperCase();
    selectParts.push(`${fn}(${qVal}) AS _dc_val`);
  }

  return `SELECT ${selectParts.join(', ')} FROM (${inner}${needsNewline}) AS _datacore_piv GROUP BY ${groupParts.join(', ')};`;
}
