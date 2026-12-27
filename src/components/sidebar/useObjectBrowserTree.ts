import { useMemo } from 'react';
import type { ConnectionConfig, SchemaNode, ServerProfile } from '../../types/db';
import type { TableColumnStructure } from '../structure/tableStructureHelpers';
import type { BrowserNodeType, BrowserTreeNode } from './ConnectionTreeNode';

export type ObjectTypeFilter = 'all' | 'table' | 'view' | 'routine';

const FILTER_TARGET_NODE_TYPES: Record<Exclude<ObjectTypeFilter, 'all'>, Set<BrowserNodeType>> = {
  table: new Set<BrowserNodeType>(['table']),
  view: new Set<BrowserNodeType>(['view', 'materialized_view']),
  routine: new Set<BrowserNodeType>(['function', 'procedure', 'trigger']),
};

const CONTAINER_NODE_TYPES = new Set<BrowserNodeType>([
  'connection-folder',
  'connection',
  'database',
  'schema',
  'folder',
]);

const SYSTEM_SCHEMA_NAMES = new Set([
  'auth',
  'extensions',
  'graphql',
  'graphql_public',
  'net',
  'pgbouncer',
  'realtime',
  'storage',
  'vault',
  'supabase_functions',
  'supabase_migrations',
  'tiger',
  'tiger_data',
  'topology',
  'pg_catalog',
  'information_schema',
]);

export function isSystemSchema(name: string): boolean {
  const lower = name.toLowerCase();
  return SYSTEM_SCHEMA_NAMES.has(lower) || lower.startsWith('pg_');
}

const SYSTEM_DATABASE_NAMES = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
  'master',
  'tempdb',
  'model',
  'msdb',
  'postgres',
]);

export function isSystemDatabase(name: string): boolean {
  return SYSTEM_DATABASE_NAMES.has(name.trim().toLowerCase());
}

export function supportsCreateDatabase(driver?: string): boolean {
  const d = (driver || '').toLowerCase();
  return d.includes('mysql') || d.includes('mariadb') || d.includes('postgres') || d.includes('mssql');
}

export function supportsCreateSchema(driver?: string): boolean {
  const d = (driver || '').toLowerCase();
  return d.includes('postgres') || d.includes('mssql');
}

export type TableColumnsState = {
  loading: boolean;
  columns?: TableColumnStructure[];
  error?: string;
};

export function groupTablesAndViews(
  rawChildren: SchemaNode[],
  connectionId: string,
  connectionName: string,
  parentPath: string,
  schemaName: string | undefined,
  driver?: string,
  tableColumnsMap?: Record<string, TableColumnsState>,
  databaseName?: string
): BrowserTreeNode[] {
  const tables = rawChildren.filter((c) => c.node_type === 'table');
  const views = rawChildren.filter((c) => c.node_type === 'view' || c.node_type === 'materialized_view');
  const functions = rawChildren.filter((c) => c.node_type === 'function' || c.node_type === 'procedure');
  const triggers = rawChildren.filter((c) => c.node_type === 'trigger');
  const sequences = rawChildren.filter((c) => c.node_type === 'sequence');
  const customTypes = rawChildren.filter((c) => c.node_type === 'custom_type');

  if (
    tables.length === 0 &&
    views.length === 0 &&
    functions.length === 0 &&
    triggers.length === 0 &&
    sequences.length === 0 &&
    customTypes.length === 0
  ) {
    return [
      {
        id: `${connectionId}-${parentPath}/empty`,
        name: '(No objects found)',
        nodeType: 'empty',
        connectionId,
        connectionName,
        databaseName,
        schemaName,
        driver,
      },
    ];
  }

  const result: BrowserTreeNode[] = [];

  if (
    tables.length > 0 ||
    (views.length === 0 &&
      functions.length === 0 &&
      triggers.length === 0 &&
      sequences.length === 0 &&
      customTypes.length === 0)
  ) {
    result.push({
      id: `${connectionId}-${parentPath}/folder-tables`,
      name: `Tables (${tables.length})`,
      nodeType: 'folder',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      driver,
      children: tables.map((t) =>
        mapSchemaNodeToTreeNode(
          t,
          connectionId,
          connectionName,
          `${parentPath}/tables`,
          driver,
          tableColumnsMap,
          databaseName
        )
      ),
    });
  }

  if (views.length > 0) {
    result.push({
      id: `${connectionId}-${parentPath}/folder-views`,
      name: `Views (${views.length})`,
      nodeType: 'folder',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      driver,
      children: views.map((v) =>
        mapSchemaNodeToTreeNode(
          v,
          connectionId,
          connectionName,
          `${parentPath}/views`,
          driver,
          tableColumnsMap,
          databaseName
        )
      ),
    });
  }

  if (functions.length > 0) {
    result.push({
      id: `${connectionId}-${parentPath}/folder-functions`,
      name: `Functions & Procedures (${functions.length})`,
      nodeType: 'folder',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      driver,
      children: functions.map((f) =>
        mapSchemaNodeToTreeNode(
          f,
          connectionId,
          connectionName,
          `${parentPath}/functions`,
          driver,
          tableColumnsMap,
          databaseName
        )
      ),
    });
  }

  if (triggers.length > 0) {
    result.push({
      id: `${connectionId}-${parentPath}/folder-triggers`,
      name: `Triggers (${triggers.length})`,
      nodeType: 'folder',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      driver,
      children: triggers.map((tr) =>
        mapSchemaNodeToTreeNode(
          tr,
          connectionId,
          connectionName,
          `${parentPath}/triggers`,
          driver,
          tableColumnsMap,
          databaseName
        )
      ),
    });
  }

  if (sequences.length > 0) {
    result.push({
      id: `${connectionId}-${parentPath}/folder-sequences`,
      name: `Sequences (${sequences.length})`,
      nodeType: 'folder',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      driver,
      children: sequences.map((s) =>
        mapSchemaNodeToTreeNode(
          s,
          connectionId,
          connectionName,
          `${parentPath}/sequences`,
          driver,
          tableColumnsMap,
          databaseName
        )
      ),
    });
  }

  if (customTypes.length > 0) {
    result.push({
      id: `${connectionId}-${parentPath}/folder-types`,
      name: `Types (${customTypes.length})`,
      nodeType: 'folder',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      driver,
      children: customTypes.map((ct) =>
        mapSchemaNodeToTreeNode(
          ct,
          connectionId,
          connectionName,
          `${parentPath}/types`,
          driver,
          tableColumnsMap,
          databaseName
        )
      ),
    });
  }

  return result;
}

function buildColumnChildren(
  node: SchemaNode,
  connectionId: string,
  connectionName: string,
  currentPath: string,
  schemaName: string | undefined,
  driver?: string,
  tableColumnsMap?: Record<string, TableColumnsState>,
  databaseName?: string
): BrowserTreeNode[] {
  const tableKey = `${connectionId}:${databaseName ? `${databaseName}:` : ''}${schemaName || ''}:${node.name}`;
  const colState = tableColumnsMap?.[tableKey];

  if (colState?.loading) {
    return [
      {
        id: `${connectionId}-${currentPath}/loading`,
        name: 'Loading columns...',
        nodeType: 'loading',
        connectionId,
        connectionName,
        databaseName,
        schemaName,
        tableName: node.name,
        driver,
      },
    ];
  }

  if (colState?.error) {
    return [
      {
        id: `${connectionId}-${currentPath}/error`,
        name: colState.error,
        nodeType: 'error',
        connectionId,
        connectionName,
        databaseName,
        schemaName,
        tableName: node.name,
        driver,
        errorMessage: colState.error,
        retryTarget: 'columns',
      },
    ];
  }

  if (colState?.columns) {
    if (colState.columns.length === 0) {
      return [
        {
          id: `${connectionId}-${currentPath}/empty`,
          name: '(No columns)',
          nodeType: 'empty',
          connectionId,
          connectionName,
          databaseName,
          schemaName,
          tableName: node.name,
          driver,
        },
      ];
    }
    return colState.columns.map((c) => ({
      id: `${connectionId}-${currentPath}/col-${c.name}`,
      name: c.name,
      nodeType: 'column',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      tableName: node.name,
      driver,
      dataType: c.dataType,
      isPrimaryKey: c.isPrimaryKey,
      isNullable: c.isNullable,
    }));
  }

  if (node.children && node.children.length > 0) {
    return node.children.map((child) =>
      mapSchemaNodeToTreeNode(child, connectionId, connectionName, currentPath, driver, tableColumnsMap, databaseName)
    );
  }

  return [];
}

export function mapSchemaNodeToTreeNode(
  node: SchemaNode,
  connectionId: string,
  connectionName: string,
  parentPath = '',
  driver?: string,
  tableColumnsMap?: Record<string, TableColumnsState>,
  databaseName?: string,
  databaseErrors?: Record<string, string>
): BrowserTreeNode {
  const currentPath = `${parentPath}/${node.node_type}-${node.name}`;
  const extendedNode = node as typeof node & { schema_name?: string; tableName?: string };
  const schemaName = node.schema || extendedNode.schema_name;

  if (node.node_type === 'table') {
    return {
      id: `${connectionId}-${currentPath}`,
      name: node.name,
      nodeType: 'table',
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      tableName: node.name,
      driver,
      children: buildColumnChildren(
        node,
        connectionId,
        connectionName,
        currentPath,
        schemaName,
        driver,
        tableColumnsMap,
        databaseName
      ),
    };
  }

  if (node.node_type === 'column') {
    return {
      id: `${connectionId}-${currentPath}`,
      name: node.name,
      nodeType: 'column',
      connectionId,
      connectionName,
      schemaName,
      tableName: extendedNode.tableName,
      driver,
      dataType: node.metadata?.data_type || node.metadata?.dataType,
      isPrimaryKey: node.metadata?.is_primary_key === 'true' || node.metadata?.isPrimaryKey === 'true',
      isForeignKey: node.metadata?.is_foreign_key === 'true' || node.metadata?.isForeignKey === 'true',
    };
  }

  if (node.node_type === 'view' || node.node_type === 'materialized_view') {
    return {
      id: `${connectionId}-${currentPath}`,
      name: node.name,
      nodeType: node.node_type as BrowserNodeType,
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      tableName: node.name,
      driver,
      children: buildColumnChildren(
        node,
        connectionId,
        connectionName,
        currentPath,
        schemaName,
        driver,
        tableColumnsMap,
        databaseName
      ),
    };
  }

  if (
    node.node_type === 'trigger' ||
    node.node_type === 'function' ||
    node.node_type === 'procedure' ||
    node.node_type === 'sequence' ||
    node.node_type === 'custom_type'
  ) {
    return {
      id: `${connectionId}-${currentPath}`,
      name: node.name,
      nodeType: node.node_type as BrowserNodeType,
      connectionId,
      connectionName,
      databaseName,
      schemaName,
      tableName: node.metadata?.table_name || node.name,
      ...(node.metadata?.identity_args ? { identityArgs: node.metadata.identity_args } : {}),
      driver,
    };
  }

  if (node.node_type === 'schema') {
    const resolvedSchemaName = schemaName || node.name;
    return {
      id: `${connectionId}-${currentPath}`,
      name: node.name,
      nodeType: 'schema',
      connectionId,
      connectionName,
      databaseName,
      schemaName: resolvedSchemaName,
      driver,
      children: groupTablesAndViews(
        node.children || [],
        connectionId,
        connectionName,
        currentPath,
        resolvedSchemaName,
        driver,
        tableColumnsMap,
        databaseName
      ),
    };
  }

  if (node.node_type === 'database') {
    const rawChildren = node.children || [];
    if (node.metadata?.lazy === 'true' && rawChildren.length === 0) {
      const dbErr = databaseErrors?.[`${connectionId}\0${node.name}`];
      return {
        id: `${connectionId}-${currentPath}`,
        name: node.name,
        nodeType: 'database',
        connectionId,
        connectionName,
        databaseName: node.name,
        isLazy: true,
        driver,
        children: dbErr
          ? [
              {
                id: `${connectionId}-${currentPath}/lazy-error`,
                name: dbErr,
                nodeType: 'error',
                connectionId,
                connectionName,
                databaseName: node.name,
                errorMessage: dbErr,
                retryTarget: 'database',
                driver,
              },
            ]
          : [
              {
                id: `${connectionId}-${currentPath}/lazy-loading`,
                name: 'Loading...',
                nodeType: 'loading',
                connectionId,
                connectionName,
                databaseName: node.name,
                driver,
              },
            ],
      };
    }

    const hasSchemaChildren = rawChildren.some((c) => c.node_type === 'schema');

    if (hasSchemaChildren) {
      const userSchemas: SchemaNode[] = [];
      const systemSchemas: SchemaNode[] = [];

      for (const child of rawChildren) {
        if (child.node_type === 'schema') {
          if (isSystemSchema(child.name) && child.name.toLowerCase() !== 'public') {
            systemSchemas.push(child);
          } else {
            userSchemas.push(child);
          }
        }
      }

      userSchemas.sort((a, b) => {
        if (a.name.toLowerCase() === 'public') return -1;
        if (b.name.toLowerCase() === 'public') return 1;
        return a.name.localeCompare(b.name);
      });

      const mappedUserSchemas = userSchemas.map((child) =>
        mapSchemaNodeToTreeNode(child, connectionId, connectionName, currentPath, driver, tableColumnsMap, node.name)
      );

      const dbChildren: BrowserTreeNode[] = [...mappedUserSchemas];

      if (systemSchemas.length > 0) {
        systemSchemas.sort((a, b) => a.name.localeCompare(b.name));
        const mappedSystemSchemas = systemSchemas.map((child) =>
          mapSchemaNodeToTreeNode(
            child,
            connectionId,
            connectionName,
            `${currentPath}/system-schemas`,
            driver,
            tableColumnsMap,
            node.name
          )
        );

        dbChildren.push({
          id: `${connectionId}-${currentPath}/folder-system-schemas`,
          name: `System Schemas (${systemSchemas.length})`,
          nodeType: 'folder',
          connectionId,
          connectionName,
          driver,
          children: mappedSystemSchemas,
        });
      }

      return {
        id: `${connectionId}-${currentPath}`,
        name: node.name,
        nodeType: 'database',
        connectionId,
        connectionName,
        databaseName: node.name,
        driver,
        children: dbChildren,
      };
    } else {
      const isMysqlLike = driver === 'mysql' || driver === 'mariadb';
      const dbSchemaName = isMysqlLike ? node.name : undefined;
      return {
        id: `${connectionId}-${currentPath}`,
        name: node.name,
        nodeType: 'database',
        connectionId,
        connectionName,
        databaseName: node.name,
        schemaName: dbSchemaName,
        driver,
        children: groupTablesAndViews(
          rawChildren,
          connectionId,
          connectionName,
          currentPath,
          dbSchemaName,
          driver,
          tableColumnsMap,
          node.name
        ),
      };
    }
  }

  return {
    id: `${connectionId}-${currentPath}`,
    name: node.name,
    nodeType: node.node_type,
    connectionId,
    connectionName,
    schemaName,
    tableName: undefined,
    driver,
    children: (node.children || []).map((child) =>
      mapSchemaNodeToTreeNode(child, connectionId, connectionName, currentPath, driver, tableColumnsMap)
    ),
  };
}

export interface BuildObjectBrowserTreeParams {
  connections: ConnectionConfig[];
  schemas: Record<string, SchemaNode[]>;
  loadingMap: Record<string, boolean>;
  errorMap: Record<string, string | null | undefined>;
  connectedConnectionIds: string[];
  allFolderNames: string[];
  folderMetadata: Record<string, { color?: string }>;
  tableColumnsMap: Record<string, TableColumnsState>;
  databaseErrors?: Record<string, string>;
  serverProfiles?: Record<string, ServerProfile>;
}

/** Pure builder that transforms connections, schemas, and folder metadata into react-arborist tree nodes. */
export function buildObjectBrowserTreeData({
  connections,
  schemas,
  loadingMap,
  errorMap,
  connectedConnectionIds,
  allFolderNames,
  folderMetadata,
  tableColumnsMap,
  databaseErrors,
  serverProfiles,
}: BuildObjectBrowserTreeParams): BrowserTreeNode[] {
  const connMap = new Map<string, BrowserTreeNode>();

  (connections || []).forEach((conn) => {
    const isConnected = connectedConnectionIds.includes(conn.id);
    const connSchema = schemas[conn.id] || [];
    const isLoading = Boolean(loadingMap[conn.id]);
    const errorMsg = errorMap[conn.id];
    const isDisconnected = !isConnected && !isLoading && !errorMsg;

    let children: BrowserTreeNode[];

    if (isDisconnected) {
      children = [];
    } else if (errorMsg) {
      children = [
        {
          id: `${conn.id}-error`,
          name: errorMsg,
          nodeType: 'error',
          connectionId: conn.id,
          connectionName: conn.name,
          errorMessage: errorMsg ?? undefined,
          retryTarget: 'connection',
        },
      ];
    } else if (isLoading || (isConnected && schemas[conn.id] === undefined)) {
      children = [
        {
          id: `${conn.id}-loading`,
          name: 'Loading schema...',
          nodeType: 'loading',
          connectionId: conn.id,
          connectionName: conn.name,
        },
      ];
    } else if (connSchema.length === 0) {
      children = [
        {
          id: `${conn.id}-empty`,
          name: '(No tables or views found)',
          nodeType: 'empty',
          connectionId: conn.id,
          connectionName: conn.name,
        },
      ];
    } else {
      children = connSchema.map((schemaNode) =>
        mapSchemaNodeToTreeNode(
          schemaNode,
          conn.id,
          conn.name,
          '',
          conn.driver,
          tableColumnsMap,
          undefined,
          databaseErrors
        )
      );
    }

    connMap.set(conn.id, {
      id: `conn-${conn.id}`,
      name: conn.name,
      nodeType: 'connection',
      connectionId: conn.id,
      connectionName: conn.name,
      driver: conn.driver,
      errorMessage: errorMsg ?? undefined,
      isLoading,
      isConnected,
      isDisconnected,
      readOnly: conn.readOnly ?? conn.read_only,
      serverProfile: isConnected ? serverProfiles?.[conn.id] : undefined,
      children,
    });
  });

  if (allFolderNames.length === 0) {
    return Array.from(connMap.values());
  }

  const folderNodes: BrowserTreeNode[] = allFolderNames.map((folderName) => {
    const connsInFolder = (connections || [])
      .filter((c) => c.folder === folderName)
      .map((c) => connMap.get(c.id)!)
      .filter(Boolean);

    const color = folderMetadata[folderName]?.color || '#eab308';

    return {
      id: `conn-folder-${folderName}`,
      name: folderName,
      nodeType: 'connection-folder',
      connectionId: '',
      folderColor: color,
      isConnectionFolder: true,
      children:
        connsInFolder.length > 0
          ? connsInFolder
          : [
              {
                id: `empty-folder-${folderName}`,
                name: '(Empty folder)',
                nodeType: 'empty',
                connectionId: '',
              },
            ],
    };
  });

  const rootConns = (connections || [])
    .filter((c) => !c.folder || !c.folder.trim())
    .map((c) => connMap.get(c.id)!)
    .filter(Boolean);

  return [...folderNodes, ...rootConns];
}

export function findNodeInTree(
  nodes: BrowserTreeNode[],
  predicate: (node: BrowserTreeNode) => boolean
): BrowserTreeNode | null {
  for (const node of nodes) {
    if (predicate(node)) return node;
    if (node.children && node.children.length > 0) {
      const found = findNodeInTree(node.children, predicate);
      if (found) return found;
    }
  }
  return null;
}

export function getAncestorNodeIds(
  nodes: BrowserTreeNode[],
  targetId: string,
  ancestors: string[] = []
): string[] | null {
  for (const node of nodes) {
    if (node.id === targetId) {
      return ancestors;
    }
    if (node.children && node.children.length > 0) {
      const res = getAncestorNodeIds(node.children, targetId, [...ancestors, node.id]);
      if (res) return res;
    }
  }
  return null;
}

export function findActiveTargetNode(
  nodes: BrowserTreeNode[],
  target: {
    connectionId: string;
    tableName?: string;
    schemaName?: string;
    tabType?: string;
  }
): BrowserTreeNode | null {
  const { connectionId, tableName, schemaName, tabType } = target;
  return findNodeInTree(nodes, (node) => {
    if (node.connectionId !== connectionId) return false;
    if (tableName) {
      const matchesTable =
        (node.nodeType === 'table' ||
          node.nodeType === 'view' ||
          node.nodeType === 'materialized_view') &&
        (node.tableName === tableName || node.name === tableName);
      if (matchesTable) {
        if (!schemaName || !node.schemaName || node.schemaName === schemaName) {
          return true;
        }
      }
      return false;
    }
    if (tabType === 'table-list') {
      const isTableFolder =
        node.nodeType === 'folder' &&
        (node.name.startsWith('Tables') || node.id.includes('tables')) &&
        (!schemaName || !node.schemaName || node.schemaName === schemaName);
      if (isTableFolder) return true;
    }
    return node.nodeType === 'connection' && node.connectionId === connectionId;
  });
}

export function filterTreeByObjectType(
  nodes: BrowserTreeNode[],
  filter: ObjectTypeFilter
): BrowserTreeNode[] {
  if (filter === 'all') return nodes;
  const targetTypes = FILTER_TARGET_NODE_TYPES[filter];

  const filterNode = (node: BrowserTreeNode): BrowserTreeNode | null => {
    if (targetTypes.has(node.nodeType)) {
      return node;
    }
    if (node.nodeType === 'connection' && (node.isDisconnected || node.isLoading || node.errorMessage)) {
      return node;
    }
    if (CONTAINER_NODE_TYPES.has(node.nodeType) && node.children) {
      const filteredChildren = node.children
        .map(filterNode)
        .filter((child): child is BrowserTreeNode => child !== null);
      if (filteredChildren.length > 0) {
        return { ...node, children: filteredChildren };
      }
    }
    return null;
  };

  return nodes.map(filterNode).filter((n): n is BrowserTreeNode => n !== null);
}

export function matchTreeNode(node: BrowserTreeNode, term: string): boolean {
  const lower = term.trim().toLowerCase();
  if (!lower) return true;
  if (node.name.toLowerCase().includes(lower)) return true;
  if (node.tableName && node.tableName.toLowerCase().includes(lower)) return true;
  return false;
}

export function countMatchingNodes(nodes: BrowserTreeNode[], term: string): number {
  const lower = term.trim().toLowerCase();
  if (!lower) return 0;

  let count = 0;
  const walk = (list: BrowserTreeNode[]) => {
    for (const node of list) {
      if (node.nodeType !== 'empty' && node.nodeType !== 'loading' && node.nodeType !== 'error') {
        if (matchTreeNode(node, lower)) {
          count += 1;
        }
      }
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return count;
}

export interface UseObjectBrowserTreeParams {
  connections: ConnectionConfig[];
  customFolders: string[];
  folderMetadata: Record<string, { color?: string }>;
  schemas: Record<string, SchemaNode[]>;
  loadingMap: Record<string, boolean>;
  errorMap: Record<string, string | null | undefined>;
  connectedConnectionIds: string[];
  tableColumnsMap: Record<string, TableColumnsState>;
  databaseErrors?: Record<string, string>;
  serverProfiles?: Record<string, ServerProfile>;
  objectTypeFilter?: ObjectTypeFilter;
}

/** Memoizes folder list and react-arborist tree nodes for ObjectBrowser. */
export function useObjectBrowserTree({
  connections,
  customFolders,
  folderMetadata,
  schemas,
  loadingMap,
  errorMap,
  connectedConnectionIds,
  tableColumnsMap,
  databaseErrors,
  serverProfiles,
  objectTypeFilter = 'all',
}: UseObjectBrowserTreeParams) {
  const allFolderNames = useMemo(() => {
    const set = new Set<string>();
    customFolders.forEach((f) => set.add(f));
    (connections || []).forEach((c) => {
      if (c.folder && c.folder.trim()) {
        set.add(c.folder.trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [customFolders, connections]);

  const rawTreeData = useMemo<BrowserTreeNode[]>(
    () =>
      buildObjectBrowserTreeData({
        connections,
        schemas,
        loadingMap,
        errorMap,
        connectedConnectionIds,
        allFolderNames,
        folderMetadata,
        tableColumnsMap,
        databaseErrors,
        serverProfiles,
      }),
    [
      connections,
      schemas,
      loadingMap,
      errorMap,
      connectedConnectionIds,
      allFolderNames,
      folderMetadata,
      tableColumnsMap,
      databaseErrors,
      serverProfiles,
    ]
  );

  const treeData = useMemo<BrowserTreeNode[]>(
    () => filterTreeByObjectType(rawTreeData, objectTypeFilter),
    [rawTreeData, objectTypeFilter]
  );

  return { allFolderNames, treeData };
}
