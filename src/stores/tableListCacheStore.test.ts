import { describe, it, expect, beforeEach } from 'vitest';
import {
  getTableListCacheKey,
  useTableListCacheStore,
} from './tableListCacheStore';
import { resolveOpenTableListTarget } from '../App';

describe('tableListCacheStore', () => {
  beforeEach(() => {
    useTableListCacheStore.setState({ entries: {} });
  });

  it('separates cache keys by databaseName and schemaName', () => {
    const k1 = getTableListCacheKey('conn-1', 'public', 'db_a');
    const k2 = getTableListCacheKey('conn-1', 'public', 'db_b');
    const k3 = getTableListCacheKey('conn-1', undefined, undefined);

    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);

    useTableListCacheStore.getState().setCachedTables(
      'conn-1',
      'public',
      [{ name: 'users_a', approxRowCount: 1, dataSizeBytes: 0, indexSizeBytes: 0, totalSizeBytes: 0 }],
      'db_a'
    );
    useTableListCacheStore.getState().setCachedTables(
      'conn-1',
      'public',
      [{ name: 'users_b', approxRowCount: 2, dataSizeBytes: 0, indexSizeBytes: 0, totalSizeBytes: 0 }],
      'db_b'
    );

    const entries = useTableListCacheStore.getState().entries;
    expect(entries[k1].tables[0].name).toBe('users_a');
    expect(entries[k2].tables[0].name).toBe('users_b');

    useTableListCacheStore.getState().clearCache('conn-1', 'public', 'db_a');
    expect(useTableListCacheStore.getState().entries[k1]).toBeUndefined();
    expect(useTableListCacheStore.getState().entries[k2]).toBeDefined();
  });
});

describe('resolveOpenTableListTarget', () => {
  it('resolves MariaDB first user database from schemaTree when connection has no default database', () => {
    const target = resolveOpenTableListTarget({
      connectionId: 'conn-ma',
      connection: { driver: 'mariadb', database: '' },
      schemaTree: [
        { name: 'information_schema', node_type: 'database', children: [] },
        { name: 'POS', node_type: 'database', children: [] },
        { name: 'employees', node_type: 'database', children: [] },
      ],
    });

    expect(target).toEqual({
      connectionId: 'conn-ma',
      databaseName: 'POS',
      schemaName: 'POS',
    });
  });

  it('prefers activeTab databaseName and schemaName on the same connection', () => {
    const target = resolveOpenTableListTarget({
      connectionId: 'conn-pg',
      connection: { driver: 'postgres', database: 'postgres' },
      activeTab: {
        connectionId: 'conn-pg',
        databaseName: 'analytics',
        schemaName: 'reporting',
      },
      schemaTree: [],
    });

    expect(target).toEqual({
      connectionId: 'conn-pg',
      databaseName: 'analytics',
      schemaName: 'reporting',
    });
  });

  it('resolves PostgreSQL public schema from schemaTree when no activeTab', () => {
    const target = resolveOpenTableListTarget({
      connectionId: 'conn-pg',
      connection: { driver: 'postgres', database: 'postgres' },
      schemaTree: [
        {
          name: 'postgres',
          node_type: 'database',
          children: [
            { name: 'pg_catalog', node_type: 'schema', children: [] },
            { name: 'public', node_type: 'schema', children: [] },
          ],
        },
      ],
    });

    expect(target).toEqual({
      connectionId: 'conn-pg',
      databaseName: 'postgres',
      schemaName: 'public',
    });
  });

  it('prefers activeDbContext from Explorer over stale activeTab databaseName', () => {
    const target = resolveOpenTableListTarget({
      connectionId: 'conn-ma',
      connection: { driver: 'mariadb', database: '' },
      activeDbContext: {
        databaseName: 'employees',
        schemaName: 'employees',
      },
      activeTab: {
        connectionId: 'conn-ma',
        databaseName: 'POS',
        schemaName: 'POS',
      },
      schemaTree: [
        { name: 'POS', node_type: 'database', children: [] },
        { name: 'employees', node_type: 'database', children: [] },
      ],
    });

    expect(target).toEqual({
      connectionId: 'conn-ma',
      databaseName: 'employees',
      schemaName: 'employees',
    });
  });

  it('omits schema and database for SQLite', () => {
    const target = resolveOpenTableListTarget({
      connectionId: 'conn-sqlite',
      connection: { driver: 'sqlite', database: '/tmp/test.db' },
    });

    expect(target).toEqual({ connectionId: 'conn-sqlite' });
  });
});
