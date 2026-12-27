import { describe, it, expect } from 'vitest';
import {
  buildObjectBrowserTreeData,
  countMatchingNodes,
  filterTreeByObjectType,
  findActiveTargetNode,
  getAncestorNodeIds,
  isSystemDatabase,
  isSystemSchema,
  matchTreeNode,
  supportsCreateDatabase,
  supportsCreateSchema,
} from './useObjectBrowserTree';
import type { ConnectionConfig, SchemaNode } from '../../types/db';

const makeConn = (overrides: Partial<ConnectionConfig> = {}): ConnectionConfig => ({
  id: 'conn-1',
  name: 'Local PG',
  driver: 'postgres',
  host: 'localhost',
  port: 5432,
  database: 'app',
  ...overrides,
});

describe('useObjectBrowserTree helpers', () => {
  it('detects system schemas and databases accurately', () => {
    expect(isSystemSchema('pg_catalog')).toBe(true);
    expect(isSystemSchema('pg_temp_1')).toBe(true);
    expect(isSystemSchema('information_schema')).toBe(true);
    expect(isSystemSchema('public')).toBe(false);

    expect(isSystemDatabase('postgres')).toBe(true);
    expect(isSystemDatabase('MASTER')).toBe(true);
    expect(isSystemDatabase('myapp')).toBe(false);
  });

  it('checks driver capabilities for database and schema creation', () => {
    expect(supportsCreateDatabase('postgres')).toBe(true);
    expect(supportsCreateDatabase('mysql')).toBe(true);
    expect(supportsCreateDatabase('sqlite')).toBe(false);

    expect(supportsCreateSchema('postgres')).toBe(true);
    expect(supportsCreateSchema('mssql')).toBe(true);
    expect(supportsCreateSchema('mysql')).toBe(false);
  });

  it('builds disconnected, loading, error, and empty connection states', () => {
    const nodes = buildObjectBrowserTreeData({
      connections: [
        makeConn({ id: 'c-disc', name: 'Disconnected' }),
        makeConn({ id: 'c-load', name: 'Loading' }),
        makeConn({ id: 'c-err', name: 'Errored' }),
        makeConn({ id: 'c-empty', name: 'Empty' }),
      ],
      schemas: {
        'c-empty': [],
      },
      loadingMap: { 'c-load': true },
      errorMap: { 'c-err': 'Connection refused' },
      connectedConnectionIds: ['c-empty'],
      allFolderNames: [],
      folderMetadata: {},
      tableColumnsMap: {},
    });

    expect(nodes).toHaveLength(4);
    expect(nodes[0].isDisconnected).toBe(true);
    expect(nodes[0].children).toEqual([]);

    expect(nodes[1].isLoading).toBe(true);
    expect(nodes[1].children?.[0].nodeType).toBe('loading');

    expect(nodes[2].children?.[0].nodeType).toBe('error');
    expect(nodes[2].children?.[0].errorMessage).toBe('Connection refused');

    expect(nodes[3].children?.[0].nodeType).toBe('empty');
  });

  it('groups connections into folders and sorts schemas with public first and system schemas grouped', () => {
    const schemaNodes: SchemaNode[] = [
      {
        name: 'app_db',
        node_type: 'database',
        children: [
          { name: 'analytics', node_type: 'schema', children: [] },
          {
            name: 'public',
            node_type: 'schema',
            children: [
              { name: 'users', node_type: 'table', schema: 'public', children: [] },
              { name: 'active_users', node_type: 'view', schema: 'public', children: [] },
            ],
          },
          { name: 'pg_catalog', node_type: 'schema', children: [] },
        ],
      },
    ];

    const nodes = buildObjectBrowserTreeData({
      connections: [
        makeConn({ id: 'c-1', name: 'Prod', folder: 'Production' }),
        makeConn({ id: 'c-2', name: 'Local' }),
      ],
      schemas: { 'c-1': schemaNodes },
      loadingMap: {},
      errorMap: {},
      connectedConnectionIds: ['c-1'],
      allFolderNames: ['EmptyFolder', 'Production'],
      folderMetadata: { Production: { color: '#ff0000' } },
      tableColumnsMap: {
        'c-1:app_db:public:users': {
          loading: false,
          columns: [
            {
              name: 'id',
              dataType: 'integer',
              isPrimaryKey: true,
              isNullable: false,
              defaultValue: null,
              ordinalPosition: 1,
            },
          ],
        },
      },
    });

    // Folders come before root connections
    expect(nodes.map((n) => n.name)).toEqual(['EmptyFolder', 'Production', 'Local']);
    expect(nodes[0].children?.[0].nodeType).toBe('empty');
    expect(nodes[1].folderColor).toBe('#ff0000');

    const prodConn = nodes[1].children?.[0];
    const dbNode = prodConn?.children?.[0];
    expect(dbNode?.children?.map((c) => c.name)).toEqual([
      'public',
      'analytics',
      'System Schemas (1)',
    ]);

    const publicFolders = dbNode?.children?.[0].children;
    expect(publicFolders?.map((f) => f.name)).toEqual(['Tables (1)', 'Views (1)']);
    const usersTable = publicFolders?.[0].children?.[0];
    expect(usersTable?.children?.[0].name).toBe('id');
    expect(usersTable?.children?.[0].isPrimaryKey).toBe(true);
  });

  it('propagates databaseName to MySQL/MariaDB folder and table child nodes', () => {
    const schemaNodes: SchemaNode[] = [
      {
        name: 'employees',
        node_type: 'database',
        children: [
          { name: 'salaries', node_type: 'table', schema: 'employees', children: [] },
        ],
      },
    ];

    const nodes = buildObjectBrowserTreeData({
      connections: [makeConn({ id: 'c-ma', name: 'Localhost-MariaDB', driver: 'mariadb' })],
      schemas: { 'c-ma': schemaNodes },
      loadingMap: {},
      errorMap: {},
      connectedConnectionIds: ['c-ma'],
      allFolderNames: [],
      folderMetadata: {},
      tableColumnsMap: {},
    });

    const dbNode = nodes[0]?.children?.[0];
    expect(dbNode?.name).toBe('employees');
    const tablesFolder = dbNode?.children?.[0];
    expect(tablesFolder?.databaseName).toBe('employees');
    const salariesTable = tablesFolder?.children?.[0];
    expect(salariesTable?.name).toBe('salaries');
    expect(salariesTable?.databaseName).toBe('employees');
  });

  it('builds column children for views and records column/database error nodes with retryTarget', () => {
    const schemaNodes: SchemaNode[] = [
      {
        name: 'lazy_db',
        node_type: 'database',
        children: [],
        metadata: { lazy: 'true' },
      },
      {
        name: 'app_db',
        node_type: 'database',
        children: [
          {
            name: 'public',
            node_type: 'schema',
            children: [
              { name: 'broken_tbl', node_type: 'table', schema: 'public', children: [] },
              { name: 'active_users_v', node_type: 'view', schema: 'public', children: [] },
            ],
          },
        ],
      },
    ];

    const nodes = buildObjectBrowserTreeData({
      connections: [makeConn({ id: 'c-1', name: 'PG' })],
      schemas: { 'c-1': schemaNodes },
      loadingMap: {},
      errorMap: {},
      connectedConnectionIds: ['c-1'],
      allFolderNames: [],
      folderMetadata: {},
      tableColumnsMap: {
        'c-1:app_db:public:broken_tbl': { loading: false, error: 'Column query failed' },
        'c-1:app_db:public:active_users_v': {
          loading: false,
          columns: [
            {
              name: 'email',
              dataType: 'text',
              isPrimaryKey: false,
              isNullable: true,
              defaultValue: null,
              ordinalPosition: 1,
            },
          ],
        },
      },
      databaseErrors: {
        'c-1\0lazy_db': 'Database unreachable',
      },
    });

    const conn = nodes[0];
    const lazyDb = conn.children?.[0];
    expect(lazyDb?.children?.[0]).toMatchObject({
      nodeType: 'error',
      name: 'Database unreachable',
      retryTarget: 'database',
      databaseName: 'lazy_db',
    });

    const publicSchema = conn.children?.[1].children?.[0];
    const brokenTbl = publicSchema?.children?.[0].children?.[0];
    expect(brokenTbl?.children?.[0]).toMatchObject({
      nodeType: 'error',
      name: 'Column query failed',
      retryTarget: 'columns',
      tableName: 'broken_tbl',
    });

    const viewNode = publicSchema?.children?.[1].children?.[0];
    expect(viewNode?.nodeType).toBe('view');
    expect(viewNode?.children?.map((c) => c.name)).toEqual(['email']);
  });

  it('filters by object type, counts matches, and locates active target node with ancestors', () => {
    const schemaNodes: SchemaNode[] = [
      {
        name: 'public',
        node_type: 'schema',
        children: [
          { name: 'users', node_type: 'table', schema: 'public', children: [] },
          { name: 'user_summary', node_type: 'view', schema: 'public', children: [] },
          { name: 'sync_users', node_type: 'function', schema: 'public', children: [] },
        ],
      },
    ];

    const nodes = buildObjectBrowserTreeData({
      connections: [makeConn({ id: 'c-1', name: 'PG' })],
      schemas: { 'c-1': schemaNodes },
      loadingMap: {},
      errorMap: {},
      connectedConnectionIds: ['c-1'],
      allFolderNames: [],
      folderMetadata: {},
      tableColumnsMap: {},
    });

    const viewsOnly = filterTreeByObjectType(nodes, 'view');
    const viewFolders = viewsOnly[0].children?.[0].children;
    expect(viewFolders?.map((f) => f.name)).toEqual(['Views (1)']);

    const routinesOnly = filterTreeByObjectType(nodes, 'routine');
    const routineFolders = routinesOnly[0].children?.[0].children;
    expect(routineFolders?.map((f) => f.name)).toEqual(['Functions & Procedures (1)']);

    expect(matchTreeNode({ id: '1', name: 'users', nodeType: 'table', connectionId: 'c-1' }, 'USR')).toBe(false);
    expect(matchTreeNode({ id: '1', name: 'users', nodeType: 'table', connectionId: 'c-1' }, 'USE')).toBe(true);
    expect(countMatchingNodes(nodes, 'user')).toBe(3);

    const target = findActiveTargetNode(nodes, {
      connectionId: 'c-1',
      schemaName: 'public',
      tableName: 'user_summary',
    });
    expect(target?.name).toBe('user_summary');
    const ancestors = target ? getAncestorNodeIds(nodes, target.id) : null;
    expect(ancestors).toEqual([
      'conn-c-1',
      'c-1-/schema-public',
      'c-1-/schema-public/folder-views',
    ]);
  });
});
