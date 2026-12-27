import { describe, it, expect } from 'vitest';
import { expandSelectStar } from './actions';
import { buildRichSchemaCatalog } from './catalog';

const catalog = buildRichSchemaCatalog({
  connectionId: 'conn-1',
  effectiveSchemaName: 'public',
  schemaMap: {
    users: ['id', 'email', 'name'],
    orders: ['id', 'user_id', 'total'],
  },
});

describe('sqlIntelligence/actions (expandSelectStar)', () => {
  it('expands bare SELECT * for single table without qualifier', () => {
    const sql = 'SELECT * FROM users';
    const res = expandSelectStar(sql, 7, catalog, { defaultSchema: 'public' });
    expect(res).toEqual({
      from: 7,
      to: 8,
      replacement: 'id, email, name',
    });
  });

  it('expands qualified alias.* and multi-table bare * with qualifiers', () => {
    const qualifiedSql = 'SELECT u.* FROM users u JOIN orders o ON o.user_id = u.id';
    const qRes = expandSelectStar(qualifiedSql, 8, catalog, { defaultSchema: 'public' });
    expect(qRes?.replacement).toBe('u.id, u.email, u.name');

    const multiSql = 'SELECT * FROM users u JOIN orders o ON o.user_id = u.id';
    const mRes = expandSelectStar(multiSql, 7, catalog, { defaultSchema: 'public' });
    expect(mRes?.replacement).toBe('u.id, u.email, u.name, o.id, o.user_id, o.total');
  });

  it('returns null when there is no * or no resolved columns', () => {
    expect(expandSelectStar('SELECT id FROM users', 7, catalog, { defaultSchema: 'public' })).toBeNull();
    expect(expandSelectStar('SELECT * FROM missing_tbl', 7, catalog, { defaultSchema: 'public' })).toBeNull();
  });
});
