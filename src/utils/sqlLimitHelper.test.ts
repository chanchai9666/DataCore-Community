import { describe, it, expect } from 'vitest';
import { applySafeLimit, applyQueryPagination, buildQueryCountSql, buildServerPivotSql } from './sqlLimitHelper';

describe('sqlLimitHelper', () => {
  it('applies default limit of 1000 to SELECT queries without limit', () => {
    const sql = 'SELECT * FROM users;';
    const result = applySafeLimit(sql, 1000);
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('SELECT * FROM users LIMIT 1000;');
  });

  it('handles query without trailing semicolon', () => {
    const sql = 'SELECT id, name FROM customers';
    const result = applySafeLimit(sql, 5000);
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('SELECT id, name FROM customers LIMIT 5000;');
  });

  it('does not modify query if it already has a LIMIT clause', () => {
    const sql = 'SELECT * FROM orders LIMIT 50;';
    const result = applySafeLimit(sql, 1000);
    expect(result.isLimited).toBe(false);
    expect(result.modifiedSql).toBe(sql);
  });

  it('does not modify DDL, INSERT, UPDATE, or DELETE queries', () => {
    expect(applySafeLimit('INSERT INTO users VALUES (1);', 1000).isLimited).toBe(false);
    expect(applySafeLimit('UPDATE users SET name = "test";', 1000).isLimited).toBe(false);
    expect(applySafeLimit('DELETE FROM users WHERE id = 1;', 1000).isLimited).toBe(false);
    expect(applySafeLimit('DROP TABLE users;', 1000).isLimited).toBe(false);
    expect(applySafeLimit('CREATE TABLE t (id INT);', 1000).isLimited).toBe(false);
  });

  it('applies limit to WITH CTE queries ending in SELECT', () => {
    const sql = 'WITH active AS (SELECT * FROM users) SELECT * FROM active;';
    const result = applySafeLimit(sql, 1000);
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('WITH active AS (SELECT * FROM users) SELECT * FROM active LIMIT 1000;');
  });

  it('returns original query when limit is set to "none"', () => {
    const sql = 'SELECT * FROM very_large_table;';
    const result = applySafeLimit(sql, 'none');
    expect(result.isLimited).toBe(false);
    expect(result.modifiedSql).toBe(sql);
  });

  it('does not append LIMIT for mssql driver', () => {
    const sql = 'SELECT * FROM users;';
    const result = applySafeLimit(sql, 1000, 'mssql');
    expect(result.isLimited).toBe(false);
    expect(result.modifiedSql).toBe(sql);
  });

  it('appends LIMIT for postgres, mysql, sqlite, and duckdb drivers', () => {
    const sql = 'SELECT * FROM users;';
    for (const driver of ['postgres', 'mysql', 'sqlite', 'duckdb'] as const) {
      const result = applySafeLimit(sql, 1000, driver);
      expect(result.isLimited).toBe(true);
      expect(result.modifiedSql).toBe('SELECT * FROM users LIMIT 1000;');
    }
  });

  it('handles trailing single-line comment without semicolon by inserting newline before LIMIT', () => {
    const sql = 'SELECT * FROM users -- fetch all users';
    const result = applySafeLimit(sql, 1000, 'postgres');
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('SELECT * FROM users -- fetch all users\nLIMIT 1000;');
  });

  it('handles trailing single-line comment after semicolon by placing LIMIT before semicolon', () => {
    const sql = 'SELECT * FROM users; -- fetch all users';
    const result = applySafeLimit(sql, 1000, 'postgres');
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('SELECT * FROM users LIMIT 1000; -- fetch all users');
  });

  it('handles trailing block comment', () => {
    const sql = 'SELECT * FROM users /* all users */';
    const result = applySafeLimit(sql, 1000, 'postgres');
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('SELECT * FROM users /* all users */ LIMIT 1000;');
  });

  it('applies outer LIMIT even when a subquery contains LIMIT', () => {
    const sql = 'SELECT * FROM (SELECT * FROM orders LIMIT 10) AS sub;';
    const result = applySafeLimit(sql, 1000, 'postgres');
    expect(result.isLimited).toBe(true);
    expect(result.modifiedSql).toBe('SELECT * FROM (SELECT * FROM orders LIMIT 10) AS sub LIMIT 1000;');
  });

  it('applies LIMIT even when string literal or comment contains LIMIT', () => {
    const sql1 = "SELECT * FROM logs WHERE message = 'LIMIT 10';";
    const res1 = applySafeLimit(sql1, 1000);
    expect(res1.isLimited).toBe(true);
    expect(res1.modifiedSql).toBe("SELECT * FROM logs WHERE message = 'LIMIT 10' LIMIT 1000;");

    const sql2 = 'SELECT * FROM logs -- LIMIT 10';
    const res2 = applySafeLimit(sql2, 1000);
    expect(res2.isLimited).toBe(true);
    expect(res2.modifiedSql).toBe('SELECT * FROM logs -- LIMIT 10\nLIMIT 1000;');
  });

  it('skips multi-statement scripts, FETCH FIRST, parameterized LIMIT, FOR UPDATE, and WITH...DML (#293)', () => {
    expect(applySafeLimit('SELECT 1; SELECT 2;', 1000, 'postgres').isLimited).toBe(false);
    expect(applySafeLimit('SELECT * FROM users FETCH FIRST 10 ROWS ONLY;', 1000, 'postgres').isLimited).toBe(false);
    expect(applySafeLimit('SELECT * FROM users LIMIT $1;', 1000, 'postgres').isLimited).toBe(false);
    expect(applySafeLimit('SELECT * FROM users LIMIT ALL;', 1000, 'postgres').isLimited).toBe(false);
    expect(applySafeLimit('SELECT * FROM users FOR UPDATE;', 1000, 'postgres').isLimited).toBe(false);
    expect(
      applySafeLimit('WITH doomed AS (SELECT id FROM users) DELETE FROM users USING doomed WHERE users.id = doomed.id;', 1000, 'postgres')
        .isLimited
    ).toBe(false);
  });

  it('handles dialect-specific comments and string escapes accurately (#293)', () => {
    const pgBackslash = "SELECT * FROM paths WHERE dir = 'C:\\';";
    expect(applySafeLimit(pgBackslash, 1000, 'postgres')).toEqual({
      modifiedSql: "SELECT * FROM paths WHERE dir = 'C:\\' LIMIT 1000;",
      isLimited: true,
    });

    const pgDollar = 'SELECT $$LIMIT 5;$$ AS note FROM users;';
    expect(applySafeLimit(pgDollar, 1000, 'postgres')).toEqual({
      modifiedSql: 'SELECT $$LIMIT 5;$$ AS note FROM users LIMIT 1000;',
      isLimited: true,
    });

    const mysqlHash = 'SELECT * FROM users # LIMIT 5';
    expect(applySafeLimit(mysqlHash, 1000, 'mysql')).toEqual({
      modifiedSql: 'SELECT * FROM users # LIMIT 5\nLIMIT 1000;',
      isLimited: true,
    });
  });

  it('skips LIMIT injection when safeLimit is lazy', () => {
    expect(applySafeLimit('SELECT * FROM users;', 'lazy', 'postgres')).toEqual({
      modifiedSql: 'SELECT * FROM users;',
      isLimited: false,
    });
  });
});

describe('applyQueryPagination', () => {
  it('injects LIMIT (limit + 1) OFFSET offset onto single SELECT queries', () => {
    expect(applyQueryPagination('SELECT * FROM users;', 500, 0, 'mysql')).toEqual({
      modifiedSql: 'SELECT * FROM users LIMIT 501 OFFSET 0;',
      isPaginated: true,
    });

    expect(applyQueryPagination('SELECT * FROM users', 500, 500, 'postgres')).toEqual({
      modifiedSql: 'SELECT * FROM users LIMIT 501 OFFSET 500;',
      isPaginated: true,
    });
  });

  it('skips pagination when query already has LIMIT, is multi-statement, non-SELECT, or MSSQL', () => {
    expect(applyQueryPagination('SELECT * FROM users LIMIT 10;', 500, 0, 'postgres').isPaginated).toBe(false);
    expect(applyQueryPagination('SELECT 1; SELECT 2;', 500, 0, 'postgres').isPaginated).toBe(false);
    expect(applyQueryPagination('DELETE FROM users;', 500, 0, 'postgres').isPaginated).toBe(false);
    expect(applyQueryPagination('SELECT * FROM users;', 500, 0, 'mssql').isPaginated).toBe(false);
  });
});

describe('buildQueryCountSql', () => {
  it('wraps single SELECT/WITH queries in SELECT COUNT(*)', () => {
    expect(buildQueryCountSql('SELECT id FROM users JOIN salaries ON true;', 'mysql')).toBe(
      'SELECT COUNT(*) AS total_count FROM (SELECT id FROM users JOIN salaries ON true) AS _datacore_cnt;'
    );
  });

  it('returns null for non-SELECT or multi-statement SQL', () => {
    expect(buildQueryCountSql('DELETE FROM users;', 'postgres')).toBeNull();
    expect(buildQueryCountSql('SELECT 1; SELECT 2;', 'postgres')).toBeNull();
  });
});

describe('buildServerPivotSql', () => {
  it('builds 1D count GROUP BY query with dialect quoting', () => {
    expect(
      buildServerPivotSql({
        baseSql: 'SELECT * FROM employees;',
        rowField: 'gender',
        colField: '',
        valueField: 'emp_no',
        aggregation: 'count',
        driver: 'mysql',
      })
    ).toBe(
      'SELECT `gender` AS _dc_row, COUNT(*) AS _dc_val FROM (SELECT * FROM employees) AS _datacore_piv GROUP BY `gender`;'
    );
  });

  it('builds 2D sum and avg GROUP BY queries for postgres', () => {
    expect(
      buildServerPivotSql({
        baseSql: 'SELECT * FROM sales',
        rowField: 'region',
        colField: 'category',
        valueField: 'amount',
        aggregation: 'sum',
        driver: 'postgres',
      })
    ).toBe(
      'SELECT "region" AS _dc_row, "category" AS _dc_col, SUM("amount") AS _dc_val FROM (SELECT * FROM sales) AS _datacore_piv GROUP BY "region", "category";'
    );

    expect(
      buildServerPivotSql({
        baseSql: 'SELECT * FROM sales',
        rowField: 'region',
        colField: 'category',
        valueField: 'amount',
        aggregation: 'avg',
        driver: 'postgres',
      })
    ).toBe(
      'SELECT "region" AS _dc_row, "category" AS _dc_col, SUM("amount") AS _dc_sum, COUNT("amount") AS _dc_ncnt FROM (SELECT * FROM sales) AS _datacore_piv GROUP BY "region", "category";'
    );
  });

  it('returns null for unsafe or incomplete inputs', () => {
    expect(
      buildServerPivotSql({
        baseSql: 'DELETE FROM employees;',
        rowField: 'gender',
        colField: '',
        valueField: '',
        aggregation: 'count',
      })
    ).toBeNull();
    expect(
      buildServerPivotSql({
        baseSql: 'SELECT 1; SELECT 2;',
        rowField: 'a',
        colField: '',
        valueField: '',
        aggregation: 'count',
      })
    ).toBeNull();
    expect(
      buildServerPivotSql({
        baseSql: 'SELECT * FROM employees',
        rowField: '',
        colField: '',
        valueField: '',
        aggregation: 'count',
      })
    ).toBeNull();
    expect(
      buildServerPivotSql({
        baseSql: 'SELECT * FROM employees',
        rowField: 'gender',
        colField: '',
        valueField: '',
        aggregation: 'sum',
      })
    ).toBeNull();
  });

  it('handles MSSQL bracketed identifiers with semicolons or escaped ]] in buildQueryCountSql', () => {
    const countSql = buildQueryCountSql('SELECT [order;date], [col]]name] FROM [dbo].[tbl]', 'mssql');
    expect(countSql).toContain('SELECT COUNT(*) AS total_count FROM');
  });
});
