import type { DatabaseDriver, ColumnMeta } from '../../types/db';

export type NormalizedSqlDriver =
  | 'postgres'
  | 'mysql'
  | 'mariadb'
  | 'sqlite'
  | 'duckdb'
  | 'mssql'
  | 'unknown';

export function normalizeSqlDriver(driver?: string): NormalizedSqlDriver {
  const d = driver?.trim().toLowerCase() || '';
  if (!d) return 'unknown';
  if (d.includes('mariadb')) return 'mariadb';
  if (d.includes('mysql')) return 'mysql';
  if (d.includes('postgres') || d === 'pg') return 'postgres';
  if (d.includes('sqlite')) return 'sqlite';
  if (d.includes('duckdb')) return 'duckdb';
  if (d === 'mssql' || d === 'sqlserver' || d.includes('sql server')) return 'mssql';
  return 'unknown';
}

export function isMysqlLikeDriver(driver?: string): boolean {
  const n = normalizeSqlDriver(driver);
  return n === 'mysql' || n === 'mariadb';
}

export function isMssqlDriver(driver?: string): boolean {
  return normalizeSqlDriver(driver) === 'mssql';
}

export function isPostgresDriver(driver?: string): boolean {
  return normalizeSqlDriver(driver) === 'postgres';
}

export function isSqliteDriver(driver?: string): boolean {
  return normalizeSqlDriver(driver) === 'sqlite';
}

export function isDuckdbDriver(driver?: string): boolean {
  return normalizeSqlDriver(driver) === 'duckdb';
}

const SAFE_SQL_TYPE_RE =
  /^[A-Za-z][A-Za-z0-9_ ]*(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\)|\(\s*MAX\s*\))?(?:\s+(?:UNSIGNED|SIGNED|ZEROFILL|VARYING|WITH\s+TIME\s+ZONE|WITHOUT\s+TIME\s+ZONE|PRECISION))*(?:\[\s*\])*$/i;
const SAFE_SQL_ENUM_TYPE_RE =
  /^(?:ENUM|SET)\(\s*(?:'(?:[^'\\]|''|\\.)*')(?:\s*,\s*'(?:[^'\\]|''|\\.)*')*\s*\)$/i;

export function assertSafeSqlDataType(rawType: string): string {
  const trimmed = rawType.trim();
  if (!trimmed) {
    throw new Error('Column data type cannot be empty');
  }
  if (SAFE_SQL_TYPE_RE.test(trimmed) || SAFE_SQL_ENUM_TYPE_RE.test(trimmed)) {
    return trimmed;
  }
  throw new Error(`Unsafe or invalid SQL data type: "${trimmed}"`);
}

function matchDollarQuoteTag(str: string, start: number): string | null {
  if (str[start] !== '$') return null;
  let j = start + 1;
  if (str[j] === '$') return '$$';
  if (j < str.length && /[A-Za-z_]/.test(str[j])) {
    j++;
    while (j < str.length && /[A-Za-z0-9_]/.test(str[j])) {
      j++;
    }
    if (j < str.length && str[j] === '$') {
      return str.slice(start, j + 1);
    }
  }
  return null;
}

export function assertSafeSqlExpression(
  expr: string,
  label = 'SQL expression',
  driver?: string
): string {
  const trimmed = expr.trim();
  if (!trimmed) {
    throw new Error(`${label} cannot be empty`);
  }
  if (trimmed.includes('\0')) {
    throw new Error(`Unsafe ${label}: contains NUL byte`);
  }
  const d = (driver || '').toLowerCase();
  const isMysql = isMysqlLikeDriver(driver);
  const isMssql = isMssqlDriver(driver);
  const isSqlite = d.includes('sqlite');
  const allowsDollarQuote = !isMysql && !isMssql && !isSqlite;
  const allowsEString = !isMysql && !isMssql && !isSqlite;
  const allowsBacktick = isMysql || isSqlite || !d;
  const allowsBracketIdent = isMssql || isSqlite;

  let depth = 0;
  let inSingleQuote = false;
  let singleQuoteBackslash = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inSingleQuote) {
      if (singleQuoteBackslash && ch === '\\') {
        if (i + 1 >= trimmed.length) {
          throw new Error(`Unsafe ${label}: unterminated escape sequence in string literal`);
        }
        i++;
        continue;
      }
      if (ch === "'") {
        if (trimmed[i + 1] === "'") {
          i++;
        } else {
          inSingleQuote = false;
          singleQuoteBackslash = false;
        }
      }
      continue;
    }

    if (inDoubleQuote) {
      if (isMysql && ch === '\\') {
        if (i + 1 >= trimmed.length) {
          throw new Error(`Unsafe ${label}: unterminated escape sequence in double-quoted token`);
        }
        if (trimmed[i + 1] === '"') {
          throw new Error(`Unsafe ${label}: ambiguous backslash-quote in double-quoted token`);
        }
        i++;
        continue;
      }
      if (ch === '"') {
        if (trimmed[i + 1] === '"') {
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }

    if (inBacktick) {
      if (ch === '`') {
        if (trimmed[i + 1] === '`') {
          i++;
        } else {
          inBacktick = false;
        }
      }
      continue;
    }

    if (inBracket) {
      if (ch === ']') {
        if (isMssql && trimmed[i + 1] === ']') {
          i++;
        } else {
          inBracket = false;
        }
      }
      continue;
    }

    // PostgreSQL / DuckDB escape string literal: E'...' or e'...'
    if (
      allowsEString &&
      (ch === 'E' || ch === 'e') &&
      trimmed[i + 1] === "'" &&
      (i === 0 || !/[A-Za-z0-9_]/.test(trimmed[i - 1]))
    ) {
      inSingleQuote = true;
      singleQuoteBackslash = true;
      i++;
      continue;
    }

    // PostgreSQL / DuckDB dollar-quoted string literal: $$...$$ or $tag$...$tag$
    if (allowsDollarQuote && ch === '$') {
      const tag = matchDollarQuoteTag(trimmed, i);
      if (tag) {
        const closeIdx = trimmed.indexOf(tag, i + tag.length);
        if (closeIdx === -1) {
          throw new Error(`Unsafe ${label}: unterminated dollar-quoted string literal`);
        }
        i = closeIdx + tag.length - 1;
        continue;
      }
    }

    if (ch === "'") {
      inSingleQuote = true;
      singleQuoteBackslash = isMysql;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      continue;
    }
    if (allowsBacktick && ch === '`') {
      inBacktick = true;
      continue;
    }
    if (allowsBracketIdent && ch === '[') {
      inBracket = true;
      continue;
    }
    if (ch === ';') {
      throw new Error(`Unsafe ${label}: statement terminator ';' is not allowed`);
    }
    if (ch === '-' && trimmed[i + 1] === '-') {
      throw new Error(`Unsafe ${label}: line comment '--' is not allowed`);
    }
    if (isMysql && ch === '#') {
      throw new Error(`Unsafe ${label}: line comment '#' is not allowed`);
    }
    if (ch === '/' && trimmed[i + 1] === '*') {
      throw new Error(`Unsafe ${label}: block comment '/*' is not allowed`);
    }
    if (ch === '*' && trimmed[i + 1] === '/') {
      throw new Error(`Unsafe ${label}: block comment '*/' is not allowed`);
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) {
        throw new Error(`Unsafe ${label}: unbalanced parentheses`);
      }
    }
  }
  if (inSingleQuote) {
    throw new Error(`Unsafe ${label}: unterminated string literal`);
  }
  if (inDoubleQuote || inBacktick || inBracket) {
    throw new Error(`Unsafe ${label}: unterminated quoted identifier`);
  }
  if (depth !== 0) {
    throw new Error(`Unsafe ${label}: unbalanced parentheses`);
  }
  return trimmed;
}

/**
 * Quotes an identifier correctly per database driver, escaping embedded quotes.
 */
export function quoteIdentifier(name: string, driver?: string): string {
  if (isMysqlLikeDriver(driver)) {
    return `\`${name.replace(/`/g, '``')}\``;
  }
  if (isMssqlDriver(driver)) {
    return `[${name.replace(/\]/g, ']]')}]`;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Formats a fully-qualified table name with schema if supported.
 */
export function qualifyTable(tableName: string, schemaName?: string, driver?: string): string {
  const d = driver?.toLowerCase();
  const isPostgres = !driver || d === 'postgres' || d === 'postgresql';
  const isMysql = isMysqlLikeDriver(driver);
  const isMssql = d === 'mssql' || d === 'sqlserver';
  const qTable = quoteIdentifier(tableName, driver);

  if (schemaName && schemaName.trim() && (isPostgres || isMysql || isMssql)) {
    const trimmed = schemaName.trim();
    if (isMssql && trimmed.includes('.')) {
      const dotIdx = trimmed.indexOf('.');
      const dbPart = trimmed.slice(0, dotIdx).trim();
      const schPart = trimmed.slice(dotIdx + 1).trim();
      if (dbPart && schPart) {
        return `${quoteIdentifier(dbPart, driver)}.${quoteIdentifier(schPart, driver)}.${qTable}`;
      }
    }
    const qSchema = quoteIdentifier(trimmed, driver);
    return `${qSchema}.${qTable}`;
  }

  return qTable;
}

/**
 * Helpers to identify SQL data types
 */
export function isDateTimeType(dataType?: string): boolean {
  if (!dataType) return false;
  const lower = dataType.toLowerCase();
  return (
    lower.includes('time') ||
    lower.includes('date') ||
    lower.includes('year')
  );
}

export function isNumericType(dataType?: string): boolean {
  if (!dataType) return false;
  const lower = dataType.toLowerCase();
  return (
    lower.includes('int') ||
    lower.includes('float') ||
    lower.includes('double') ||
    lower.includes('decimal') ||
    lower.includes('numeric') ||
    lower.includes('real')
  );
}

export function escapeSqlStringLiteral(val: string, driver?: DatabaseDriver | string): string {
  const isMysql = isMysqlLikeDriver(driver);
  const s = isMysql ? val.replace(/\\/g, '\\\\') : val;
  return s.replace(/'/g, "''");
}

export function unquoteIdentifier(identifier: string): string {
  const trimmed = identifier.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  if (trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/``/g, '`');
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\]\]/g, ']');
  }
  return trimmed;
}

const STRICT_NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Formats a JavaScript value as a safe SQL literal according to driver and type.
 * Preserves BIGINT (> 2^53-1) and high-precision DECIMAL strings without rounding via Number(),
 * and never coerces the literal string "NULL" into SQL NULL (only JS null/undefined produce NULL).
 */
export function formatSqlLiteral(
  val: unknown,
  driver?: DatabaseDriver | string,
  dataType?: string
): string {
  if (val === null || val === undefined) {
    return 'NULL';
  }

  const isDateTime = isDateTimeType(dataType);
  const isNumeric = isNumericType(dataType);

  if (typeof val === 'string') {
    const trimmed = val.trim();
    const upper = trimmed.toUpperCase();

    if (isDateTime) {
      if (trimmed === '' || trimmed === '0') {
        return 'NULL';
      }
      if (upper === 'NOW' || upper === 'NOW()' || upper === 'CURRENT_TIMESTAMP') {
        if (driver && driver.toLowerCase().includes('sqlite')) {
          return "datetime('now')";
        }
        if (isMssqlDriver(driver)) {
          return 'CURRENT_TIMESTAMP';
        }
        return 'NOW()';
      }
    }

    if (isNumeric) {
      if (trimmed === '') {
        return 'NULL';
      }
      if (STRICT_NUMERIC_LITERAL_RE.test(trimmed)) {
        // Emit validated numeric string verbatim to avoid Number() precision loss on BIGINT / DECIMAL
        return trimmed;
      }
    }

    const escaped = escapeSqlStringLiteral(val, driver);
    return isMssqlDriver(driver) ? `N'${escaped}'` : `'${escaped}'`;
  }

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return 'NULL';
    if (isDateTime && val === 0) {
      return 'NULL';
    }
    return String(val);
  }

  if (typeof val === 'boolean') {
    const isPostgres = !driver || driver.toLowerCase().includes('postgres');
    if (isPostgres) {
      return val ? 'TRUE' : 'FALSE';
    }
    return val ? '1' : '0';
  }

  if (typeof val === 'object') {
    const jsonStr = escapeSqlStringLiteral(JSON.stringify(val), driver);
    return `'${jsonStr}'`;
  }

  return `'${escapeSqlStringLiteral(String(val), driver)}'`;
}

/**
 * Finds all indices of primary key columns from metadata.
 * Prioritizes explicit primary key flags.
 * Falls back to an exact 'id' column if no column has is_primary_key === true.
 */
export function findPrimaryKeyIndexes(columns: ColumnMeta[]): number[] {
  const explicitPks = columns
    .map((c, idx) => (c.is_primary_key === true ? idx : -1))
    .filter((idx) => idx >= 0);

  if (explicitPks.length > 0) {
    return explicitPks;
  }

  const fallbackId = columns.findIndex((c) => c.name.toLowerCase() === 'id');
  if (fallbackId >= 0) {
    return [fallbackId];
  }

  return [];
}

export function isNonComparableFallbackType(dataType?: string, driver?: string): boolean {
  const t = (dataType || '').toLowerCase().trim();
  if (!t) return false;
  const d = driver?.toLowerCase();
  const isMssql = d === 'mssql' || d === 'sqlserver';
  return (
    t === 'json' ||
    t === 'xml' ||
    t === 'image' ||
    t === 'ntext' ||
    t === 'bytea' ||
    t.includes('blob') ||
    t.startsWith('varbinary') ||
    t.startsWith('binary') ||
    (isMssql && t === 'text')
  );
}

/**
 * Builds a WHERE clause identifying a single row by PK (including composite PKs) or all comparable non-PK values.
 */
