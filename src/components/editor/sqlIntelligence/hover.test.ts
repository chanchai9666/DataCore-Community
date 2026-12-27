import { describe, it, expect } from 'vitest';
import { buildRichSchemaCatalog } from './catalog';
import { resolveHoverInfo } from './hover';

const catalog = buildRichSchemaCatalog({
  connectionId: 'conn-1',
  effectiveSchemaName: 'public',
  schemaMap: {
    users: ['id', 'email'],
  },
  columnMeta: {
    users: {
      id: { name: 'id', dataType: 'int4', isPrimaryKey: true, isNullable: false },
      email: { name: 'email', dataType: 'varchar', isNullable: false },
    },
  },
});

describe('sqlIntelligence/hover', () => {
  it('resolves table, alias, CTE, and qualified column hover info', () => {
    const sql = 'WITH cte_u AS (SELECT id, email FROM users) SELECT u.email FROM users u JOIN cte_u c ON c.id = u.id';

    const aliasPos = sql.indexOf('u.email');
    const colPos = sql.indexOf('email', aliasPos);
    const colInfo = resolveHoverInfo(sql, colPos, catalog, { defaultSchema: 'public' });
    expect(colInfo?.kind).toBe('column');
    expect(colInfo?.title).toBe('users.email');
    expect(colInfo?.column?.dataType).toBe('varchar');

    const tblAliasPos = sql.indexOf('users u') + 6;
    const aliasInfo = resolveHoverInfo(sql, tblAliasPos, catalog, { defaultSchema: 'public' });
    expect(aliasInfo?.kind).toBe('table');
    expect(aliasInfo?.columns?.map((c) => c.name)).toEqual(['id', 'email']);

    const ctePos = sql.indexOf('cte_u c');
    const cteInfo = resolveHoverInfo(sql, ctePos, catalog, { defaultSchema: 'public' });
    expect(cteInfo?.kind).toBe('cte');
    expect(cteInfo?.columns?.map((c) => c.name)).toEqual(['id', 'email']);
  });

  it('returns null when hovering inside string literals or comments', () => {
    const sql = "SELECT * FROM users WHERE email = 'users'";
    const strPos = sql.indexOf("'users'") + 2;
    expect(resolveHoverInfo(sql, strPos, catalog, { defaultSchema: 'public' })).toBeNull();
  });

  it('resolves hover info for CTE with SELECT * including real column metadata', () => {
    const sql = 'WITH u AS (SELECT * FROM users) SELECT u.email FROM u';
    const pos = sql.indexOf('u.email') + 2;
    const info = resolveHoverInfo(sql, pos, catalog, { defaultSchema: 'public' });
    expect(info?.kind).toBe('column');
    expect(info?.title).toBe('u.email');
    expect(info?.column?.dataType).toBe('varchar');
  });
});
