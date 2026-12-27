import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { buildRichSchemaCatalog } from './catalog';
import { createSmartSqlCompletion } from './completion';
import type { SqlCompletionContext } from './completion';

function makeContext(doc: string, pos = doc.length, explicit = false): SqlCompletionContext {
  const state = EditorState.create({ doc });
  return {
    state,
    pos,
    explicit,
    matchBefore(expr: RegExp) {
      const line = state.doc.lineAt(pos);
      const slice = line.text.slice(0, pos - line.from);
      const m = slice.match(new RegExp(`(?:${expr.source})$`, expr.flags.replace('g', '')));
      if (!m || m.index === undefined) return null;
      return { from: line.from + m.index, to: pos, text: m[0] };
    },
  };
}

const sampleCatalog = buildRichSchemaCatalog({
  connectionId: 'conn-1',
  effectiveSchemaName: 'public',
  schemaMap: {
    users: ['id', 'email', 'name'],
    orders: ['id', 'user_id', 'total', 'created_at'],
  },
  columnMeta: {
    users: {
      id: { name: 'id', dataType: 'int4', isPrimaryKey: true, isNullable: false },
      email: { name: 'email', dataType: 'varchar', isNullable: false },
      name: { name: 'name', dataType: 'varchar', isNullable: true },
    },
    orders: {
      id: { name: 'id', dataType: 'int4', isPrimaryKey: true, isNullable: false },
      user_id: { name: 'user_id', dataType: 'int4', isNullable: false },
      total: { name: 'total', dataType: 'numeric', isNullable: false },
      created_at: { name: 'created_at', dataType: 'timestamp', isNullable: false },
    },
  },
});

describe('sqlIntelligence/completion', () => {
  it('suppresses autocomplete inside string literals and comments', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const inString = "SELECT * FROM users WHERE email = 'em";
    expect(source(makeContext(inString, inString.length, true))).toBeNull();

    const inComment = 'SELECT * FROM users -- em';
    expect(source(makeContext(inComment, inComment.length, true))).toBeNull();
  });

  it('suggests only tables/CTEs/schemas (not columns) after FROM or JOIN', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const doc = 'WITH active_users AS (SELECT id FROM users) SELECT * FROM ';
    const res = source(makeContext(doc, doc.length, true));
    const labels = res?.options.map((o) => o.label) ?? [];
    expect(labels).toContain('active_users');
    expect(labels).toContain('users');
    expect(labels).toContain('orders');
    expect(labels).not.toContain('email');
    expect(labels).not.toContain('user_id');
  });

  it('suggests CTE columns when qualifying CTE alias or CTE name', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const doc = 'WITH order_summary AS (SELECT o.user_id, SUM(o.total) AS grand_total FROM orders o) SELECT os. FROM order_summary os';
    const pos = doc.indexOf('os.') + 3;
    const res = source(makeContext(doc, pos));
    expect(res?.options.map((o) => o.label)).toEqual(['user_id', 'grand_total']);
    expect(res?.options[0]?.detail).toBe('order_summary (CTE)');
  });

  it('suggests rich column metadata (dataType + PK) for table aliases', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const doc = 'SELECT u. FROM users u';
    const pos = doc.indexOf('u.') + 2;
    const res = source(makeContext(doc, pos));
    expect(res?.options).toEqual([
      expect.objectContaining({ label: 'id', detail: 'users • int4 • PK' }),
      expect.objectContaining({ label: 'email', detail: 'users • varchar' }),
      expect.objectContaining({ label: 'name', detail: 'users • varchar' }),
    ]);
  });

  it('generates Smart JOIN ON suggestions from PK/FK naming conventions', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const doc = 'SELECT * FROM orders o JOIN users u ON ';
    const res = source(makeContext(doc, doc.length, true));
    const labels = res?.options.map((o) => o.label) ?? [];
    expect(labels[0]).toBe('u.id = o.user_id');
    expect(res?.options[0]?.detail).toBe('Smart JOIN ON');
  });

  it('suggests target table columns in INSERT INTO (...) and UPDATE ... SET', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const ins = 'INSERT INTO users (';
    const insRes = source(makeContext(ins, ins.length, true));
    expect(insRes?.options.map((o) => o.label)).toEqual(['id', 'email', 'name']);

    const upd = 'UPDATE orders SET ';
    const updRes = source(makeContext(upd, upd.length, true));
    expect(updRes?.options.map((o) => o.label)).toEqual(['id', 'user_id', 'total', 'created_at']);
  });

  it('includes dialect functions and matching saved snippets in SELECT/WHERE clauses', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'duckdb',
      defaultSchema: 'public',
      connectionId: 'conn-1',
      snippets: [
        {
          id: 's1',
          title: 'Active Users Snippet',
          sql: 'SELECT * FROM users WHERE email IS NOT NULL;',
          scope: 'global',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 's2',
          title: 'Other Connection Snippet',
          sql: 'SELECT 1;',
          scope: 'connection',
          connectionId: 'conn-other',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    const doc = 'SELECT  FROM users';
    const res = source(makeContext(doc, doc.indexOf('SELECT ') + 7, true));
    const labels = res?.options.map((o) => o.label) ?? [];
    expect(labels).toContain('read_parquet');
    expect(labels).toContain('Active Users Snippet');
    expect(labels).not.toContain('Other Connection Snippet');
  });

  it('expands CTE SELECT * columns with rich metadata and supports derived tables', () => {
    const source = createSmartSqlCompletion(sampleCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const cteStarDoc = 'WITH u AS (SELECT * FROM users) SELECT u. FROM u';
    const cteRes = source(makeContext(cteStarDoc, cteStarDoc.indexOf('u.') + 2));
    expect(cteRes?.options).toEqual([
      expect.objectContaining({ label: 'id', detail: 'u (CTE) • int4 • PK' }),
      expect.objectContaining({ label: 'email', detail: 'u (CTE) • varchar' }),
      expect.objectContaining({ label: 'name', detail: 'u (CTE) • varchar' }),
    ]);

    const derivedDoc = 'SELECT sub. FROM (SELECT id, total AS amt FROM orders) sub';
    const derivedRes = source(makeContext(derivedDoc, derivedDoc.indexOf('sub.') + 4));
    expect(derivedRes?.options.map((o) => o.label)).toEqual(['id', 'amt']);
  });

  it('uses real FK metadata for JOIN table ranking and non-standard FK JOIN ON', () => {
    const fkCatalog = buildRichSchemaCatalog({
      connectionId: 'conn-fk',
      effectiveSchemaName: 'public',
      schemaMap: {
        users: ['uid', 'email'],
        posts: ['pid', 'author_ref', 'title'],
        audit_logs: ['id', 'msg'],
      },
      foreignKeys: [
        { fromTable: 'posts', fromColumn: 'author_ref', toTable: 'users', toColumn: 'uid' },
      ],
    });

    const source = createSmartSqlCompletion(fkCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
    });

    const joinTblDoc = 'SELECT * FROM users u JOIN ';
    const tblRes = source(makeContext(joinTblDoc, joinTblDoc.length, true));
    const postsOpt = tblRes?.options.find((o) => o.label === 'posts');
    const logsOpt = tblRes?.options.find((o) => o.label === 'audit_logs');
    expect(postsOpt?.detail).toBe('FK → users');
    expect((postsOpt?.boost ?? 0)).toBeGreaterThan(logsOpt?.boost ?? 0);

    const joinOnDoc = 'SELECT * FROM users u JOIN posts p ON ';
    const onRes = source(makeContext(joinOnDoc, joinOnDoc.length, true));
    expect(onRes?.options[0]).toEqual(
      expect.objectContaining({ label: 'p.author_ref = u.uid', detail: 'FK JOIN ON' })
    );
  });

  it('boosts frequently queried tables from queryHistory and includes interactive SQL templates', () => {
    const fkCatalog = buildRichSchemaCatalog({
      connectionId: 'conn-1',
      effectiveSchemaName: 'public',
      schemaMap: {
        users: ['id'],
        orders: ['id'],
      },
    });
    const source = createSmartSqlCompletion(fkCatalog, {
      driver: 'postgres',
      defaultSchema: 'public',
      connectionId: 'conn-1',
      tableUsageScores: new Map([['orders', 8]]),
    });

    const fromDoc = 'SELECT * FROM ';
    const fromRes = source(makeContext(fromDoc, fromDoc.length, true));
    const ordersOpt = fromRes?.options.find((o) => o.label === 'orders');
    const usersOpt = fromRes?.options.find((o) => o.label === 'users');
    expect((ordersOpt?.boost ?? 0)).toBeGreaterThan(usersOpt?.boost ?? 0);

    const tmplDoc = 'sel';
    const tmplRes = source(makeContext(tmplDoc, tmplDoc.length, true));
    const selOpt = tmplRes?.options.find((o) => o.label === 'sel');
    expect(typeof selOpt?.apply).toBe('function');
  });
});
