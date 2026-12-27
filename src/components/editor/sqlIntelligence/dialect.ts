import {
  MSSQL,
  MariaSQL,
  MySQL,
  PostgreSQL,
  SQLDialect,
  SQLite,
  StandardSQL,
} from '@codemirror/lang-sql';

export interface SqlFunctionSpec {
  name: string;
  signature: string;
}

const DUCKDB_KEYWORDS = [
  'all', 'alter', 'and', 'any', 'as', 'asc', 'attach', 'between', 'by', 'case',
  'cast', 'conflict', 'copy', 'create', 'cross', 'default', 'delete', 'desc',
  'describe', 'detach', 'distinct', 'do', 'drop', 'else', 'end', 'except',
  'exclude', 'exists', 'false', 'filter', 'first', 'from', 'full', 'group',
  'having', 'ilike', 'in', 'index', 'inner', 'insert', 'install', 'intersect',
  'into', 'is', 'join', 'last', 'lateral', 'left', 'like', 'limit', 'load',
  'not', 'nothing', 'null', 'nulls', 'offset', 'on', 'or', 'order', 'outer',
  'over', 'partition', 'pivot', 'qualify', 'recursive', 'replace', 'returning',
  'right', 'select', 'set', 'some', 'summarize', 'table', 'then', 'true',
  'union', 'unpivot', 'update', 'using', 'values', 'view', 'when', 'where',
  'window', 'with',
].join(' ');

export const DuckDBDialect = SQLDialect.define({
  keywords: DUCKDB_KEYWORDS,
  builtin: 'true false null',
  types:
    'bigint boolean date decimal double float int integer json smallint text time timestamp uuid varchar',
  charSetCasts: true,
  doubleDollarQuotedStrings: true,
  operatorChars: '+-*/<>=~!@#%^&|`?',
  identifierQuotes: '"',
});

/**
 * Resolves the CodeMirror SQLDialect for a given DataCore connection driver.
 */
export function resolveSqlDialect(driver?: string): SQLDialect {
  const d = (driver || '').toLowerCase();
  if (d.includes('sqlite')) return SQLite;
  if (d.includes('postgres')) return PostgreSQL;
  if (d.includes('mariadb')) return MariaSQL;
  if (d.includes('mysql')) return MySQL;
  if (d.includes('mssql') || d.includes('sqlserver') || d === 'tds') return MSSQL;
  if (d.includes('duckdb')) return DuckDBDialect;
  return StandardSQL;
}

const COMMON_FUNCTIONS: readonly SqlFunctionSpec[] = [
  { name: 'COUNT', signature: 'COUNT(expr)' },
  { name: 'SUM', signature: 'SUM(expr)' },
  { name: 'AVG', signature: 'AVG(expr)' },
  { name: 'MIN', signature: 'MIN(expr)' },
  { name: 'MAX', signature: 'MAX(expr)' },
  { name: 'COALESCE', signature: 'COALESCE(val1, val2, ...)' },
  { name: 'NULLIF', signature: 'NULLIF(a, b)' },
  { name: 'CAST', signature: 'CAST(expr AS type)' },
  { name: 'LOWER', signature: 'LOWER(str)' },
  { name: 'UPPER', signature: 'UPPER(str)' },
  { name: 'LENGTH', signature: 'LENGTH(str)' },
  { name: 'SUBSTRING', signature: 'SUBSTRING(str, start, len)' },
  { name: 'TRIM', signature: 'TRIM(str)' },
  { name: 'REPLACE', signature: 'REPLACE(str, from, to)' },
  { name: 'ROUND', signature: 'ROUND(num, decimals)' },
  { name: 'ABS', signature: 'ABS(num)' },
  { name: 'CURRENT_DATE', signature: 'CURRENT_DATE' },
  { name: 'CURRENT_TIMESTAMP', signature: 'CURRENT_TIMESTAMP' },
  { name: 'ROW_NUMBER', signature: 'ROW_NUMBER() OVER (...)' },
  { name: 'RANK', signature: 'RANK() OVER (...)' },
  { name: 'DENSE_RANK', signature: 'DENSE_RANK() OVER (...)' },
  { name: 'LAG', signature: 'LAG(expr, offset)' },
  { name: 'LEAD', signature: 'LEAD(expr, offset)' },
  { name: 'FIRST_VALUE', signature: 'FIRST_VALUE(expr) OVER (...)' },
  { name: 'LAST_VALUE', signature: 'LAST_VALUE(expr) OVER (...)' },
];

const POSTGRES_FUNCTIONS: readonly SqlFunctionSpec[] = [
  { name: 'NOW', signature: 'NOW()' },
  { name: 'DATE_TRUNC', signature: 'DATE_TRUNC(field, source)' },
  { name: 'STRING_AGG', signature: 'STRING_AGG(expr, delimiter)' },
  { name: 'ARRAY_AGG', signature: 'ARRAY_AGG(expr)' },
  { name: 'JSONB_EXTRACT_PATH_TEXT', signature: 'JSONB_EXTRACT_PATH_TEXT(target, ...path)' },
  { name: 'TO_CHAR', signature: 'TO_CHAR(expr, format)' },
  { name: 'GENERATE_SERIES', signature: 'GENERATE_SERIES(start, stop, step)' },
];

const MYSQL_FUNCTIONS: readonly SqlFunctionSpec[] = [
  { name: 'NOW', signature: 'NOW()' },
  { name: 'GROUP_CONCAT', signature: 'GROUP_CONCAT(expr)' },
  { name: 'IFNULL', signature: 'IFNULL(expr1, expr2)' },
  { name: 'DATE_FORMAT', signature: 'DATE_FORMAT(date, format)' },
  { name: 'JSON_EXTRACT', signature: 'JSON_EXTRACT(doc, path)' },
  { name: 'CONCAT_WS', signature: 'CONCAT_WS(sep, str1, str2)' },
  { name: 'STR_TO_DATE', signature: 'STR_TO_DATE(str, format)' },
];

const SQLITE_FUNCTIONS: readonly SqlFunctionSpec[] = [
  { name: 'IFNULL', signature: 'IFNULL(x, y)' },
  { name: 'GROUP_CONCAT', signature: 'GROUP_CONCAT(x, sep)' },
  { name: 'STRFTIME', signature: 'STRFTIME(format, timestring)' },
  { name: 'JSON_EXTRACT', signature: 'JSON_EXTRACT(json, path)' },
  { name: 'TYPEOF', signature: 'TYPEOF(expr)' },
  { name: 'INSTR', signature: 'INSTR(str, substr)' },
];

const MSSQL_FUNCTIONS: readonly SqlFunctionSpec[] = [
  { name: 'ISNULL', signature: 'ISNULL(expr, replacement)' },
  { name: 'DATEADD', signature: 'DATEADD(part, num, date)' },
  { name: 'DATEDIFF', signature: 'DATEDIFF(part, start, end)' },
  { name: 'STRING_AGG', signature: 'STRING_AGG(expr, sep)' },
  { name: 'GETDATE', signature: 'GETDATE()' },
  { name: 'CONVERT', signature: 'CONVERT(type, expr)' },
  { name: 'FORMAT', signature: 'FORMAT(value, format)' },
];

const DUCKDB_FUNCTIONS: readonly SqlFunctionSpec[] = [
  { name: 'read_csv', signature: 'read_csv(path)' },
  { name: 'read_parquet', signature: 'read_parquet(path)' },
  { name: 'read_json', signature: 'read_json(path)' },
  { name: 'date_trunc', signature: 'date_trunc(part, timestamp)' },
  { name: 'strftime', signature: 'strftime(timestamp, format)' },
  { name: 'list_agg', signature: 'list_agg(expr)' },
  { name: 'string_agg', signature: 'string_agg(expr, sep)' },
  { name: 'regexp_matches', signature: 'regexp_matches(str, pattern)' },
  { name: 'unnest', signature: 'unnest(list)' },
  { name: 'struct_pack', signature: 'struct_pack(k := v, ...)' },
];

/**
 * Returns standard and dialect-specific SQL functions for autocomplete.
 */
export function getDialectFunctions(driver?: string): readonly SqlFunctionSpec[] {
  const d = (driver || '').toLowerCase();
  let extra: readonly SqlFunctionSpec[] = [];
  if (d.includes('postgres')) extra = POSTGRES_FUNCTIONS;
  else if (d.includes('mysql') || d.includes('mariadb')) extra = MYSQL_FUNCTIONS;
  else if (d.includes('sqlite')) extra = SQLITE_FUNCTIONS;
  else if (d.includes('mssql') || d.includes('sqlserver') || d === 'tds') extra = MSSQL_FUNCTIONS;
  else if (d.includes('duckdb')) extra = DUCKDB_FUNCTIONS;

  if (extra.length === 0) return COMMON_FUNCTIONS;

  const seen = new Set<string>();
  const merged: SqlFunctionSpec[] = [];
  for (const fn of [...extra, ...COMMON_FUNCTIONS]) {
    const key = fn.name.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(fn);
    }
  }
  return merged;
}
