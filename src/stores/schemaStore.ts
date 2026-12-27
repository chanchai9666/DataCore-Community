import { create } from 'zustand';
import { dbApi } from '../api/db';
import { formatCellValue } from '../utils/cellFormatter';
import { formatSqlLiteral } from '../api/queryBuilder';
import type { SchemaNode } from '../types/db';
import type { TableColumnStructure } from '../components/structure/tableStructureHelpers';

export type SchemaMap = Record<string, string[]>;
export interface ColumnMeta {
  name: string;
  dataType?: string;
  isPrimaryKey?: boolean;
  isNullable?: boolean;
}
export type SchemaColumnMetaMap = Record<string, Record<string, ColumnMeta>>;
export interface SchemaForeignKey {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}
export type TableColumnsState = {
  loading: boolean;
  columns?: TableColumnStructure[];
  error?: string;
};

export interface ActiveDbContext {
  databaseName?: string;
  schemaName?: string;
  source: 'explorer' | 'tab';
}

export interface SchemaStoreState {
  schemas: Record<string, SchemaMap>;
  columnMeta: Record<string, SchemaColumnMetaMap>;
  foreignKeys: Record<string, SchemaForeignKey[]>;
  namespaceSchemas: Record<string, Record<string, SchemaMap>>;
  namespaceColumnMeta: Record<string, Record<string, SchemaColumnMetaMap>>;
  schemaTrees: Record<string, SchemaNode[]>;
  databaseErrors: Record<string, string>;
  activeContextByConnection: Record<string, ActiveDbContext>;
  treeOpenState: Record<string, boolean>;
  tableColumnsMap: Record<string, TableColumnsState>;
  isLoading: Record<string, boolean>;
  fetchSchema: (connectionId: string, driver?: string, schemaName?: string) => Promise<SchemaMap>;
  fetchNamespaceSchema: (connectionId: string, driver?: string, schemaName?: string) => Promise<SchemaMap>;
  fetchForeignKeys: (connectionId: string, driver?: string, schemaName?: string) => Promise<SchemaForeignKey[]>;
  fetchSchemaTree: (connectionId: string) => Promise<SchemaNode[]>;
  fetchDatabaseSchema: (connectionId: string, databaseName: string) => Promise<SchemaNode[]>;
  setSchema: (connectionId: string, schema: SchemaMap) => void;
  setSchemaTree: (connectionId: string, tree: SchemaNode[]) => void;
  setActiveDbContext: (connectionId: string, context: ActiveDbContext) => void;
  clearSchemaTree: (connectionId: string) => void;
  setTreeNodeOpen: (nodeId: string, isOpen: boolean) => void;
  setTreeOpenState: (openState: Record<string, boolean>) => void;
  setTableColumns: (tableKey: string, state: TableColumnsState) => void;
  invalidateSchema: (connectionId: string) => void;
  getSchema: (connectionId: string) => SchemaMap;
}

function recordColumnEntry(
  schemaMap: SchemaMap,
  columnMeta: SchemaColumnMetaMap,
  tbl: string,
  col: string,
  meta?: Omit<ColumnMeta, 'name'>
) {
  if (!tbl || !col) return;
  if (!schemaMap[tbl]) schemaMap[tbl] = [];
  if (!schemaMap[tbl].includes(col)) {
    schemaMap[tbl].push(col);
  }
  if (!columnMeta[tbl]) columnMeta[tbl] = {};
  columnMeta[tbl][col] = {
    name: col,
    dataType: meta?.dataType || columnMeta[tbl][col]?.dataType,
    isPrimaryKey: meta?.isPrimaryKey ?? columnMeta[tbl][col]?.isPrimaryKey,
    isNullable: meta?.isNullable ?? columnMeta[tbl][col]?.isNullable,
  };
}

export async function fetchDatabaseSchemaDetail(
  connectionId: string,
  driver?: string,
  schemaName?: string
): Promise<{ schemaMap: SchemaMap; columnMeta: SchemaColumnMetaMap }> {
  const d = (driver || '').toLowerCase();
  const schemaMap: SchemaMap = {};
  const columnMeta: SchemaColumnMetaMap = {};

  if (!connectionId || !dbApi || typeof dbApi.executeMetadataQuery !== 'function') {
    return { schemaMap, columnMeta };
  }

  try {
    if (d.includes('sqlite')) {
      // 1. Fetch tables and views
      const tableRes = await dbApi.executeMetadataQuery(
        connectionId,
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name;"
      );
      if (tableRes && tableRes.rows) {
        for (const row of tableRes.rows) {
          const tbl = formatCellValue(row[0]);
          if (tbl) schemaMap[tbl] = [];
        }
      }

      // 2. Fetch columns + metadata using pragma_table_info JOIN
      const colRes = await dbApi.executeMetadataQuery(
        connectionId,
        'SELECT m.name AS table_name, p.name AS column_name, p.type AS data_type, p.pk AS is_pk, p."notnull" AS not_null FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN (\'table\', \'view\') AND m.name NOT LIKE \'sqlite_%\' ORDER BY m.name, p.cid;'
      );
      if (colRes && colRes.rows) {
        for (const row of colRes.rows) {
          const tbl = formatCellValue(row[0]);
          const col = formatCellValue(row[1]);
          const dataType = row.length > 2 ? formatCellValue(row[2]) || undefined : undefined;
          const pkRaw = row.length > 3 ? formatCellValue(row[3]) : '';
          const isPrimaryKey = row.length > 3 ? pkRaw !== '' && pkRaw !== '0' : undefined;
          const notNullRaw = row.length > 4 ? formatCellValue(row[4]) : '';
          const isNullable = row.length > 4 ? notNullRaw === '0' : undefined;
          recordColumnEntry(schemaMap, columnMeta, tbl, col, { dataType, isPrimaryKey, isNullable });
        }
      }
    } else if (d.includes('mysql') || d.includes('mariadb')) {
      const schemaSql = schemaName ? formatSqlLiteral(schemaName, 'mysql') : 'DATABASE()';
      const tableRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = ${schemaSql} AND table_type IN ('BASE TABLE', 'VIEW') ORDER BY table_name;`
      );
      if (tableRes && tableRes.rows) {
        for (const row of tableRes.rows) {
          const tbl = formatCellValue(row[0]);
          if (tbl) schemaMap[tbl] = [];
        }
      }

      const colRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT table_name, column_name, data_type, column_key, is_nullable FROM information_schema.columns WHERE table_schema = ${schemaSql} ORDER BY table_name, ordinal_position;`
      );
      if (colRes && colRes.rows) {
        for (const row of colRes.rows) {
          const tbl = formatCellValue(row[0]);
          const col = formatCellValue(row[1]);
          const dataType = row.length > 2 ? formatCellValue(row[2]) || undefined : undefined;
          const isPrimaryKey =
            row.length > 3 ? formatCellValue(row[3]).toUpperCase() === 'PRI' : undefined;
          const isNullable =
            row.length > 4 ? formatCellValue(row[4]).toUpperCase() === 'YES' : undefined;
          recordColumnEntry(schemaMap, columnMeta, tbl, col, { dataType, isPrimaryKey, isNullable });
        }
      }
    } else if (d.includes('mssql') || d.includes('sqlserver')) {
      const s = schemaName || 'dbo';
      const schemaLit = formatSqlLiteral(s, 'mssql');
      const tableRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT o.name FROM sys.objects o JOIN sys.schemas sc ON o.schema_id = sc.schema_id WHERE sc.name = ${schemaLit} AND o.type IN ('U', 'V') ORDER BY o.name;`
      );
      if (tableRes && tableRes.rows) {
        for (const row of tableRes.rows) {
          const tbl = formatCellValue(row[0]);
          if (tbl) schemaMap[tbl] = [];
        }
      }

      const colRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT o.name AS table_name, c.name AS column_name, TYPE_NAME(c.user_type_id) AS data_type, c.is_nullable FROM sys.objects o JOIN sys.schemas sc ON o.schema_id = sc.schema_id JOIN sys.columns c ON o.object_id = c.object_id WHERE sc.name = ${schemaLit} AND o.type IN ('U', 'V') ORDER BY o.name, c.column_id;`
      );
      if (colRes && colRes.rows) {
        for (const row of colRes.rows) {
          const tbl = formatCellValue(row[0]);
          const col = formatCellValue(row[1]);
          const dataType = row.length > 2 ? formatCellValue(row[2]) || undefined : undefined;
          const nullableRaw = row.length > 3 ? formatCellValue(row[3]).toLowerCase() : '';
          const isNullable =
            row.length > 3 ? ['1', 'true', 'yes'].includes(nullableRaw) : undefined;
          recordColumnEntry(schemaMap, columnMeta, tbl, col, { dataType, isNullable });
        }
      }
    } else if (d.includes('duckdb')) {
      const s = schemaName || 'main';
      const schemaLit = formatSqlLiteral(s, 'duckdb');
      const tableRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = ${schemaLit} AND table_type IN ('BASE TABLE', 'VIEW') ORDER BY table_name;`
      );
      if (tableRes && tableRes.rows) {
        for (const row of tableRes.rows) {
          const tbl = formatCellValue(row[0]);
          if (tbl) schemaMap[tbl] = [];
        }
      }

      const colRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = ${schemaLit} ORDER BY table_name, ordinal_position;`
      );
      if (colRes && colRes.rows) {
        for (const row of colRes.rows) {
          const tbl = formatCellValue(row[0]);
          const col = formatCellValue(row[1]);
          const dataType = row.length > 2 ? formatCellValue(row[2]) || undefined : undefined;
          const isNullable =
            row.length > 3 ? formatCellValue(row[3]).toUpperCase() === 'YES' : undefined;
          recordColumnEntry(schemaMap, columnMeta, tbl, col, { dataType, isNullable });
        }
      }
    } else {
      // Postgres
      const s = schemaName || 'public';
      const tableRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT table_name FROM information_schema.tables WHERE table_schema = ${formatSqlLiteral(s, 'postgres')} AND table_type IN ('BASE TABLE', 'VIEW') ORDER BY table_name;`
      );
      if (tableRes && tableRes.rows) {
        for (const row of tableRes.rows) {
          const tbl = formatCellValue(row[0]);
          if (tbl) schemaMap[tbl] = [];
        }
      }

      const colRes = await dbApi.executeMetadataQuery(
        connectionId,
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = ${formatSqlLiteral(s, 'postgres')} ORDER BY table_name, ordinal_position;`
      );
      if (colRes && colRes.rows) {
        for (const row of colRes.rows) {
          const tbl = formatCellValue(row[0]);
          const col = formatCellValue(row[1]);
          const dataType = row.length > 2 ? formatCellValue(row[2]) || undefined : undefined;
          const isNullable =
            row.length > 3 ? formatCellValue(row[3]).toUpperCase() === 'YES' : undefined;
          recordColumnEntry(schemaMap, columnMeta, tbl, col, { dataType, isNullable });
        }
      }
    }
  } catch (err) {
    console.warn(`Failed to fetch schema map for ${connectionId}:`, err);
  }

  return { schemaMap, columnMeta };
}

export async function fetchDatabaseSchemaMap(
  connectionId: string,
  driver?: string,
  schemaName?: string
): Promise<SchemaMap> {
  const { schemaMap } = await fetchDatabaseSchemaDetail(connectionId, driver, schemaName);
  return schemaMap;
}

export async function fetchDatabaseForeignKeys(
  connectionId: string,
  driver?: string,
  schemaName?: string
): Promise<SchemaForeignKey[]> {
  if (!connectionId || !dbApi || typeof dbApi.executeMetadataQuery !== 'function') {
    return [];
  }
  const d = (driver || '').toLowerCase();
  if (d.includes('duckdb')) {
    return [];
  }

  let sql: string;
  if (d.includes('sqlite')) {
    sql =
      'SELECT m.name AS from_table, f."from" AS from_column, f."table" AS to_table, f."to" AS to_column FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type = \'table\' AND m.name NOT LIKE \'sqlite_%\';';
  } else if (d.includes('mysql') || d.includes('mariadb')) {
    const schemaSql = schemaName ? formatSqlLiteral(schemaName, 'mysql') : 'DATABASE()';
    sql = `SELECT table_name, column_name, referenced_table_name, referenced_column_name FROM information_schema.key_column_usage WHERE table_schema = ${schemaSql} AND referenced_table_name IS NOT NULL;`;
  } else if (d.includes('mssql') || d.includes('sqlserver')) {
    const schemaLit = formatSqlLiteral(schemaName || 'dbo', 'mssql');
    sql = `SELECT tp.name, cp.name, tr.name, cr.name FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fkc ON fk.object_id = fkc.constraint_object_id JOIN sys.tables tp ON fkc.parent_object_id = tp.object_id JOIN sys.schemas sp ON tp.schema_id = sp.schema_id JOIN sys.columns cp ON fkc.parent_object_id = cp.object_id AND fkc.parent_column_id = cp.column_id JOIN sys.tables tr ON fkc.referenced_object_id = tr.object_id JOIN sys.columns cr ON fkc.referenced_object_id = cr.object_id AND fkc.referenced_column_id = cr.column_id WHERE sp.name = ${schemaLit};`;
  } else {
    const schemaLit = formatSqlLiteral(schemaName || 'public', 'postgres');
    sql = `SELECT kcu.table_name, kcu.column_name, ccu.table_name, ccu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = ${schemaLit};`;
  }

  try {
    const res = await dbApi.executeMetadataQuery(connectionId, sql);
    if (!res?.rows) return [];
    const out: SchemaForeignKey[] = [];
    const seen = new Set<string>();
    for (const row of res.rows) {
      const fromTable = formatCellValue(row[0]);
      const fromColumn = formatCellValue(row[1]);
      const toTable = formatCellValue(row[2]);
      const toColumn = formatCellValue(row[3]) || 'id';
      if (!fromTable || !fromColumn || !toTable) continue;
      const key = `${fromTable}\0${fromColumn}\0${toTable}\0${toColumn}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ fromTable, fromColumn, toTable, toColumn });
      }
    }
    return out;
  } catch (err) {
    console.warn(`Failed to fetch foreign keys for ${connectionId}:`, err);
    return [];
  }
}

const inFlightSchemaFetches = new Map<string, Promise<SchemaMap>>();
const inFlightNamespaceFetches = new Map<string, Promise<SchemaMap>>();
const inFlightFkFetches = new Map<string, Promise<SchemaForeignKey[]>>();
const inFlightTreeFetches = new Map<string, Promise<SchemaNode[]>>();

export const useSchemaStore = create<SchemaStoreState>((set, get) => ({
  schemas: {},
  columnMeta: {},
  foreignKeys: {},
  namespaceSchemas: {},
  namespaceColumnMeta: {},
  schemaTrees: {},
  databaseErrors: {},
  activeContextByConnection: {},
  treeOpenState: {},
  tableColumnsMap: {},
  isLoading: {},

  fetchSchema: async (connectionId: string, driver?: string, schemaName?: string) => {
    if (!connectionId) return {};
    const key = `${connectionId}:${driver || ''}:${schemaName || ''}`;
    const existing = inFlightSchemaFetches.get(key);
    if (existing) return existing;

    const promise = (async () => {
      set((state) => ({
        isLoading: { ...state.isLoading, [connectionId]: true },
      }));

      try {
        const { schemaMap: map, columnMeta: meta } = await fetchDatabaseSchemaDetail(
          connectionId,
          driver,
          schemaName
        );
        set((state) => {
          const nextNamespaceSchemas = { ...state.namespaceSchemas };
          const nextNamespaceColumnMeta = { ...state.namespaceColumnMeta };
          if (schemaName && Object.keys(map).length > 0) {
            nextNamespaceSchemas[connectionId] = {
              ...(nextNamespaceSchemas[connectionId] || {}),
              [schemaName]: map,
            };
            nextNamespaceColumnMeta[connectionId] = {
              ...(nextNamespaceColumnMeta[connectionId] || {}),
              [schemaName]: meta,
            };
          }
          return {
            schemas: { ...state.schemas, [connectionId]: map },
            columnMeta: { ...state.columnMeta, [connectionId]: meta },
            namespaceSchemas: nextNamespaceSchemas,
            namespaceColumnMeta: nextNamespaceColumnMeta,
            isLoading: { ...state.isLoading, [connectionId]: false },
          };
        });
        return map;
      } catch {
        set((state) => ({
          isLoading: { ...state.isLoading, [connectionId]: false },
        }));
        return get().schemas[connectionId] || {};
      } finally {
        inFlightSchemaFetches.delete(key);
      }
    })();

    inFlightSchemaFetches.set(key, promise);
    return promise;
  },

  fetchNamespaceSchema: async (connectionId: string, driver?: string, schemaName?: string) => {
    if (!connectionId || !schemaName) return {};
    const cached = get().namespaceSchemas[connectionId]?.[schemaName];
    if (cached && Object.keys(cached).length > 0) {
      return cached;
    }

    const key = `${connectionId}:${driver || ''}:${schemaName}`;
    const existing = inFlightNamespaceFetches.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const { schemaMap: map, columnMeta: meta } = await fetchDatabaseSchemaDetail(
          connectionId,
          driver,
          schemaName
        );
        set((state) => ({
          namespaceSchemas: {
            ...state.namespaceSchemas,
            [connectionId]: {
              ...(state.namespaceSchemas[connectionId] || {}),
              [schemaName]: map,
            },
          },
          namespaceColumnMeta: {
            ...state.namespaceColumnMeta,
            [connectionId]: {
              ...(state.namespaceColumnMeta[connectionId] || {}),
              [schemaName]: meta,
            },
          },
        }));
        return map;
      } catch {
        return get().namespaceSchemas[connectionId]?.[schemaName] || {};
      } finally {
        inFlightNamespaceFetches.delete(key);
      }
    })();

    inFlightNamespaceFetches.set(key, promise);
    return promise;
  },

  fetchForeignKeys: async (connectionId: string, driver?: string, schemaName?: string) => {
    if (!connectionId) return [];
    const cached = get().foreignKeys[connectionId];
    if (cached) return cached;

    const key = `${connectionId}:${driver || ''}:${schemaName || ''}`;
    const existing = inFlightFkFetches.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const fks = await fetchDatabaseForeignKeys(connectionId, driver, schemaName);
        set((state) => ({
          foreignKeys: { ...state.foreignKeys, [connectionId]: fks },
        }));
        return fks;
      } catch {
        return get().foreignKeys[connectionId] || [];
      } finally {
        inFlightFkFetches.delete(key);
      }
    })();

    inFlightFkFetches.set(key, promise);
    return promise;
  },

  fetchSchemaTree: async (connectionId: string) => {
    if (!connectionId || !dbApi || typeof dbApi.getSchemaTree !== 'function') {
      return get().schemaTrees[connectionId] || [];
    }
    const existing = inFlightTreeFetches.get(connectionId);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const tree = await dbApi.getSchemaTree(connectionId);
        set((state) => ({
          schemaTrees: { ...state.schemaTrees, [connectionId]: tree },
        }));
        return tree;
      } catch (err) {
        console.warn(`Failed to fetch schema tree for ${connectionId}:`, err);
        return get().schemaTrees[connectionId] || [];
      } finally {
        inFlightTreeFetches.delete(connectionId);
      }
    })();

    inFlightTreeFetches.set(connectionId, promise);
    return promise;
  },

  fetchDatabaseSchema: async (connectionId: string, databaseName: string) => {
    if (
      !connectionId ||
      !databaseName ||
      !dbApi ||
      typeof dbApi.fetchDatabaseSchemaTree !== 'function'
    ) {
      return [];
    }
    const key = `${connectionId}\0${databaseName}`;
    const existing = inFlightTreeFetches.get(key);
    if (existing) return existing;

    set((state) => {
      if (!state.databaseErrors[key]) return state;
      const nextErrors = { ...state.databaseErrors };
      delete nextErrors[key];
      return { databaseErrors: nextErrors };
    });

    const promise = (async () => {
      try {
        const children = await dbApi.fetchDatabaseSchemaTree(connectionId, databaseName);
        set((state) => {
          const currentTree = state.schemaTrees[connectionId] || [];
          const updatedTree = currentTree.map((node) => {
            if (node.node_type === 'database' && node.name === databaseName) {
              const nextMeta = node.metadata ? { ...node.metadata } : undefined;
              if (nextMeta) {
                delete nextMeta.lazy;
              }
              return {
                ...node,
                children,
                metadata: nextMeta && Object.keys(nextMeta).length > 0 ? nextMeta : undefined,
              };
            }
            return node;
          });
          const nextErrors = { ...state.databaseErrors };
          delete nextErrors[key];
          return {
            schemaTrees: { ...state.schemaTrees, [connectionId]: updatedTree },
            databaseErrors: nextErrors,
          };
        });
        return children;
      } catch (err) {
        console.warn(`Failed to fetch database schema tree for ${connectionId}/${databaseName}:`, err);
        const msg = err instanceof Error ? err.message : String(err);
        set((state) => ({
          databaseErrors: { ...state.databaseErrors, [key]: msg },
        }));
        return [];
      } finally {
        inFlightTreeFetches.delete(key);
      }
    })();

    inFlightTreeFetches.set(key, promise);
    return promise;
  },

  setSchema: (connectionId: string, schema: SchemaMap) => {
    set((state) => ({
      schemas: { ...state.schemas, [connectionId]: schema },
    }));
  },

  setSchemaTree: (connectionId: string, tree: SchemaNode[]) => {
    set((state) => ({
      schemaTrees: { ...state.schemaTrees, [connectionId]: tree },
    }));
  },

  setActiveDbContext: (connectionId: string, context: ActiveDbContext) => {
    if (!connectionId) return;
    set((state) => {
      const prev = state.activeContextByConnection[connectionId];
      if (
        prev &&
        prev.databaseName === context.databaseName &&
        prev.schemaName === context.schemaName &&
        prev.source === context.source
      ) {
        return state;
      }
      return {
        activeContextByConnection: {
          ...state.activeContextByConnection,
          [connectionId]: context,
        },
      };
    });
  },

  clearSchemaTree: (connectionId: string) => {
    set((state) => {
      const nextTrees = { ...state.schemaTrees };
      delete nextTrees[connectionId];
      const nextContexts = { ...state.activeContextByConnection };
      delete nextContexts[connectionId];
      const dbPrefix = `${connectionId}\0`;
      const nextDbErrors: Record<string, string> = {};
      for (const [k, v] of Object.entries(state.databaseErrors)) {
        if (!k.startsWith(dbPrefix)) nextDbErrors[k] = v;
      }
      return {
        schemaTrees: nextTrees,
        activeContextByConnection: nextContexts,
        databaseErrors: nextDbErrors,
      };
    });
  },

  setTreeNodeOpen: (nodeId: string, isOpen: boolean) => {
    set((state) => {
      if (state.treeOpenState[nodeId] === isOpen) return state;
      return { treeOpenState: { ...state.treeOpenState, [nodeId]: isOpen } };
    });
  },

  setTreeOpenState: (openState: Record<string, boolean>) => {
    set({ treeOpenState: { ...openState } });
  },

  setTableColumns: (tableKey: string, colState: TableColumnsState) => {
    set((state) => ({
      tableColumnsMap: { ...state.tableColumnsMap, [tableKey]: colState },
    }));
  },

  invalidateSchema: (connectionId: string) => {
    set((state) => {
      const nextSchemas = { ...state.schemas };
      delete nextSchemas[connectionId];
      const nextColumnMeta = { ...state.columnMeta };
      delete nextColumnMeta[connectionId];
      const nextForeignKeys = { ...state.foreignKeys };
      delete nextForeignKeys[connectionId];
      const nextNamespaceSchemas = { ...state.namespaceSchemas };
      delete nextNamespaceSchemas[connectionId];
      const nextNamespaceColumnMeta = { ...state.namespaceColumnMeta };
      delete nextNamespaceColumnMeta[connectionId];
      const nextTrees = { ...state.schemaTrees };
      delete nextTrees[connectionId];
      const dbPrefix = `${connectionId}\0`;
      const nextDbErrors: Record<string, string> = {};
      for (const [k, v] of Object.entries(state.databaseErrors)) {
        if (!k.startsWith(dbPrefix)) nextDbErrors[k] = v;
      }
      const prefix = `${connectionId}:`;
      const nextTableColumnsMap: Record<string, TableColumnsState> = {};
      for (const [key, value] of Object.entries(state.tableColumnsMap)) {
        if (!key.startsWith(prefix)) {
          nextTableColumnsMap[key] = value;
        }
      }
      return {
        schemas: nextSchemas,
        columnMeta: nextColumnMeta,
        foreignKeys: nextForeignKeys,
        namespaceSchemas: nextNamespaceSchemas,
        namespaceColumnMeta: nextNamespaceColumnMeta,
        schemaTrees: nextTrees,
        databaseErrors: nextDbErrors,
        tableColumnsMap: nextTableColumnsMap,
      };
    });
  },

  getSchema: (connectionId: string) => {
    return get().schemas[connectionId] || {};
  },
}));
