// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import {
  extractTargetDatabasesFromTree,
  extractTargetSchemasFromTree,
  useTargetSchemaOptions,
} from './useTargetSchemaOptions';
import { useSchemaStore } from '../stores/schemaStore';
import { dbApi } from '../api/db';
import type { SchemaNode } from '../types/db';

vi.mock('../api/db', () => ({
  dbApi: {
    getSchemaTree: vi.fn(),
  },
}));

describe('useTargetSchemaOptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSchemaStore.setState({ schemaTrees: {} });
  });

  it('extracts non-system databases for MySQL/MariaDB', () => {
    const tree: SchemaNode[] = [
      { name: 'information_schema', node_type: 'database', children: [] },
      { name: 'mysql', node_type: 'database', children: [] },
      { name: 'performance_schema', node_type: 'database', children: [] },
      { name: 'sys', node_type: 'database', children: [] },
      { name: 'pos_prod', node_type: 'database', children: [] },
      { name: 'analytics', node_type: 'database', children: [] },
    ];

    expect(extractTargetSchemasFromTree(tree, 'mariadb')).toEqual(['pos_prod', 'analytics']);
  });

  it('extracts non-system schemas for PostgreSQL', () => {
    const tree: SchemaNode[] = [
      {
        name: 'proddb',
        node_type: 'database',
        children: [
          { name: 'pg_catalog', node_type: 'schema', children: [] },
          { name: 'information_schema', node_type: 'schema', children: [] },
          { name: 'public', node_type: 'schema', children: [] },
          { name: 'billing', node_type: 'schema', children: [] },
        ],
      },
    ];

    expect(extractTargetSchemasFromTree(tree, 'postgres')).toEqual(['public', 'billing']);
  });

  it('fetches schema tree when not cached in schemaStore', async () => {
    vi.mocked(dbApi.getSchemaTree).mockResolvedValue([
      { name: 'shop_db', node_type: 'database', children: [] },
      { name: 'warehouse_db', node_type: 'database', children: [] },
    ]);

    const { result } = renderHook(() =>
      useTargetSchemaOptions({
        isOpen: true,
        targetConnectionId: 'conn-gcp',
        driver: 'mariadb',
      })
    );

    await waitFor(() => {
      expect(dbApi.getSchemaTree).toHaveBeenCalledWith('conn-gcp');
      expect(result.current.options).toEqual(['shop_db', 'warehouse_db']);
    });
  });

  it('extracts PostgreSQL databases and scopes schemas to the selected targetDatabase', () => {
    const pgTree: SchemaNode[] = [
      {
        name: 'postgres',
        node_type: 'database',
        children: [{ name: 'public', node_type: 'schema', children: [] }],
      },
      {
        name: 'employees',
        node_type: 'database',
        children: [
          { name: 'public', node_type: 'schema', children: [] },
          { name: 'hr', node_type: 'schema', children: [] },
        ],
      },
    ];

    expect(extractTargetDatabasesFromTree(pgTree, 'postgres')).toEqual(['postgres', 'employees']);
    expect(extractTargetSchemasFromTree(pgTree, 'postgres', 'postgres', 'postgres')).toEqual([
      'public',
    ]);
    expect(extractTargetSchemasFromTree(pgTree, 'postgres', 'postgres', 'employees')).toEqual([
      'public',
      'hr',
    ]);
  });
});
