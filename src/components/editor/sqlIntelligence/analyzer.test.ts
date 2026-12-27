import { describe, it, expect } from 'vitest';
import { analyzeSqlContext, extractReferencedSchemas, extractReferencedTables } from './analyzer';

describe('sqlIntelligence/analyzer', () => {
  it('detects clauses accurately (select, from_join, join_on, where_having, group_order)', () => {
    const q1 = 'SELECT  FROM users';
    expect(analyzeSqlContext(q1, q1.indexOf('SELECT ') + 7).clause).toBe('select');

    const q2 = 'SELECT * FROM ';
    expect(analyzeSqlContext(q2, q2.length).clause).toBe('from_join');

    const q3 = 'SELECT * FROM orders o JOIN ';
    expect(analyzeSqlContext(q3, q3.length).clause).toBe('from_join');

    const q4 = 'SELECT * FROM orders o JOIN users u ON ';
    const ctx4 = analyzeSqlContext(q4, q4.length);
    expect(ctx4.clause).toBe('join_on');
    expect(ctx4.lastJoinTarget).toEqual({
      schema: undefined,
      table: 'users',
      alias: 'u',
      role: 'join',
    });

    const q5 = 'SELECT * FROM users WHERE ';
    expect(analyzeSqlContext(q5, q5.length).clause).toBe('where_having');

    const q6 = 'SELECT * FROM users GROUP BY ';
    expect(analyzeSqlContext(q6, q6.length).clause).toBe('group_order');
  });

  it('detects DML clauses (insert_columns, set_lhs, set_rhs) and DML table target', () => {
    const ins = 'INSERT INTO users (em';
    const insCtx = analyzeSqlContext(ins, ins.length);
    expect(insCtx.clause).toBe('insert_columns');
    expect(insCtx.tables).toEqual([{ schema: undefined, table: 'users', alias: undefined, role: 'dml' }]);

    const updLhs = 'UPDATE users SET ';
    const updLhsCtx = analyzeSqlContext(updLhs, updLhs.length);
    expect(updLhsCtx.clause).toBe('set_lhs');
    expect(updLhsCtx.tables).toEqual([{ schema: undefined, table: 'users', alias: undefined, role: 'dml' }]);

    const updRhs = 'UPDATE users SET email = ';
    expect(analyzeSqlContext(updRhs, updRhs.length).clause).toBe('set_rhs');

    const updNextCol = 'UPDATE users SET email = "a", ';
    expect(analyzeSqlContext(updNextCol, updNextCol.length).clause).toBe('set_lhs');
  });

  it('marks inNonCode=true inside string literals and comments, and ignores tables inside comments', () => {
    const inStr = "SELECT * FROM users WHERE name = 'emp";
    expect(analyzeSqlContext(inStr, inStr.length).inNonCode).toBe(true);

    const inLineComment = 'SELECT * FROM users -- FROM fake_table\nWHERE ';
    const commentPos = inLineComment.indexOf('fake_table');
    expect(analyzeSqlContext(inLineComment, commentPos).inNonCode).toBe(true);

    const whereCtx = analyzeSqlContext(inLineComment, inLineComment.length);
    expect(whereCtx.inNonCode).toBe(false);
    expect(whereCtx.tables.map((t) => t.table)).toEqual(['users']);

    const inBlockComment = 'SELECT * /* hidden */ FROM users';
    expect(analyzeSqlContext(inBlockComment, inBlockComment.indexOf('hidden')).inNonCode).toBe(true);
  });

  it('extracts CTEs with both explicit and inferred SELECT projection columns', () => {
    const sql = `
      WITH
        explicit_cte (id, full_name) AS (SELECT 1, 'Alice'),
        order_totals AS (SELECT o.user_id, COUNT(*) AS total_orders, SUM(amount) total_amt FROM orders o GROUP BY o.user_id)
      SELECT ot.
      FROM order_totals ot
      JOIN explicit_cte ec ON ot.user_id = ec.id
    `;
    const ctx = analyzeSqlContext(sql, sql.indexOf('ot.') + 3);
    expect(ctx.ctes).toEqual([
      { name: 'explicit_cte', columns: ['id', 'full_name'] },
      { name: 'order_totals', columns: ['user_id', 'total_orders', 'total_amt'] },
    ]);
  });

  it('handles multi-statement scripts with semicolons inside string literals', () => {
    const doc = "SELECT ';FROM fake;' FROM users; SELECT * FROM orders WHERE ";
    const ctx = analyzeSqlContext(doc, doc.length);
    expect(ctx.tables.map((t) => t.table)).toEqual(['orders']);
    expect(ctx.clause).toBe('where_having');
  });

  it('extractReferencedTables & extractReferencedSchemas ignore comments and extract schema.table', () => {
    const sql = `
      -- FROM ignored_schema.ignored_table
      SELECT * FROM analytics.events e JOIN public.users u ON e.user_id = u.id
    `;
    expect(extractReferencedTables(sql)).toEqual([
      { schema: 'analytics', table: 'events', alias: 'e', role: 'from' },
      { schema: 'public', table: 'users', alias: 'u', role: 'join' },
    ]);
    expect(extractReferencedSchemas(sql)).toEqual(['analytics', 'public']);
  });

  it('records starSources for CTE SELECT * and isolates scoped subqueries and derived tables', () => {
    const cteStar = 'WITH u AS (SELECT * FROM users) SELECT u. FROM u';
    const cteCtx = analyzeSqlContext(cteStar, cteStar.indexOf('u.') + 2);
    expect(cteCtx.ctes[0]?.starSources?.map((s) => s.table)).toEqual(['users']);

    const subquerySql =
      'SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id) AND u.';
    const outerCtx = analyzeSqlContext(subquerySql, subquerySql.length);
    expect(outerCtx.tables.map((t) => t.table)).toEqual(['users']);

    const innerPos = subquerySql.indexOf('o.user_id') + 2;
    const innerCtx = analyzeSqlContext(subquerySql, innerPos);
    expect(innerCtx.tables.map((t) => t.table)).toEqual(['orders']);

    const derivedSql = 'SELECT sub. FROM (SELECT id, total AS amt FROM orders) sub';
    const derivedCtx = analyzeSqlContext(derivedSql, derivedSql.indexOf('sub.') + 4);
    expect(derivedCtx.ctes).toContainEqual({ name: 'sub', columns: ['id', 'amt'] });

    const joinKwSql = 'SELECT * FROM users u JOIN ';
    expect(analyzeSqlContext(joinKwSql, joinKwSql.length).isAfterJoinKeyword).toBe(true);
  });
});
