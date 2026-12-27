import { describe, expect, it } from 'vitest';
import {
  isDuckdbDriver,
  isMssqlDriver,
  isMysqlLikeDriver,
  isPostgresDriver,
  isSqliteDriver,
  normalizeSqlDriver,
} from './dialect';

describe('normalized SQL driver helpers', () => {
  it('normalizes known driver aliases accurately', () => {
    expect(normalizeSqlDriver('postgres')).toBe('postgres');
    expect(normalizeSqlDriver('PostgreSQL')).toBe('postgres');
    expect(normalizeSqlDriver('pg')).toBe('postgres');
    expect(normalizeSqlDriver('MySQL')).toBe('mysql');
    expect(normalizeSqlDriver('MariaDB')).toBe('mariadb');
    expect(normalizeSqlDriver('sqlite3')).toBe('sqlite');
    expect(normalizeSqlDriver('DuckDB')).toBe('duckdb');
    expect(normalizeSqlDriver('mssql')).toBe('mssql');
    expect(normalizeSqlDriver('sqlserver')).toBe('mssql');
    expect(normalizeSqlDriver('')).toBe('unknown');
    expect(normalizeSqlDriver(undefined)).toBe('unknown');
  });

  it('evaluates dialect predicate helpers consistently', () => {
    expect(isPostgresDriver('pg')).toBe(true);
    expect(isMysqlLikeDriver('mariadb')).toBe(true);
    expect(isMysqlLikeDriver('mysql')).toBe(true);
    expect(isSqliteDriver('sqlite')).toBe(true);
    expect(isDuckdbDriver('duckdb')).toBe(true);
    expect(isMssqlDriver('sqlserver')).toBe(true);
  });
});
