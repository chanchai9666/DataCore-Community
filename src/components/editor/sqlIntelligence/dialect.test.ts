import { describe, it, expect } from 'vitest';
import { MSSQL, MariaSQL, MySQL, PostgreSQL, SQLite, StandardSQL } from '@codemirror/lang-sql';
import { DuckDBDialect, getDialectFunctions, resolveSqlDialect } from './dialect';

describe('sqlIntelligence/dialect', () => {
  it('maps all 6 supported database drivers to their dialects', () => {
    expect(resolveSqlDialect('sqlite')).toBe(SQLite);
    expect(resolveSqlDialect('postgres')).toBe(PostgreSQL);
    expect(resolveSqlDialect('postgresql')).toBe(PostgreSQL);
    expect(resolveSqlDialect('mysql')).toBe(MySQL);
    expect(resolveSqlDialect('mariadb')).toBe(MariaSQL);
    expect(resolveSqlDialect('mssql')).toBe(MSSQL);
    expect(resolveSqlDialect('sqlserver')).toBe(MSSQL);
    expect(resolveSqlDialect('duckdb')).toBe(DuckDBDialect);
    expect(resolveSqlDialect(undefined)).toBe(StandardSQL);
  });

  it('includes dialect-specific SQL functions alongside common functions', () => {
    const pgNames = getDialectFunctions('postgres').map((f) => f.name);
    expect(pgNames).toContain('DATE_TRUNC');
    expect(pgNames).toContain('COUNT');

    const mysqlNames = getDialectFunctions('mariadb').map((f) => f.name);
    expect(mysqlNames).toContain('GROUP_CONCAT');

    const mssqlNames = getDialectFunctions('mssql').map((f) => f.name);
    expect(mssqlNames).toContain('ISNULL');
    expect(mssqlNames).toContain('DATEADD');

    const duckNames = getDialectFunctions('duckdb').map((f) => f.name);
    expect(duckNames).toContain('read_parquet');
    expect(duckNames).toContain('read_csv');
  });
});
