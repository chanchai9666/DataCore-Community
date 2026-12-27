import type { SQLNamespace } from '@codemirror/lang-sql';
import type {
  ActiveDbContext,
  ColumnMeta,
  SchemaColumnMetaMap,
  SchemaForeignKey,
  SchemaMap,
  TableColumnsState,
} from '../../../stores/schemaStore';
import type { SchemaNode } from '../../../types/db';
import type { CteRef } from './analyzer';

export interface CatalogColumn {
  name: string;
  dataType?: string;
  isPrimaryKey?: boolean;
  isNullable?: boolean;
}

export interface TableCatalogEntry {
  schema?: string;
  table: string;
  columns: CatalogColumn[];
}

export interface SqlSchemaCatalog {
  cmSchema: SQLNamespace;
  lookupTable: (
    ref: { schema?: string; table: string },
    defaultSchema?: string
  ) => TableCatalogEntry | null;
  listTables: (schema?: string) => { name: string; schema?: string }[];
  listNamespaces: () => string[];
  hasNamespace: (name: string) => boolean;
  getForeignKeys: () => readonly SchemaForeignKey[];
}

export interface BuildSchemaParams {
  schemaMap: SchemaMap;
  columnMeta?: SchemaColumnMetaMap;
  foreignKeys?: readonly SchemaForeignKey[];
  namespaceSchemas?: Record<string, SchemaMap>;
  namespaceColumnMeta?: Record<string, SchemaColumnMetaMap>;
  schemaTree?: SchemaNode[];
  tableColumnsMap?: Record<string, TableColumnsState>;
  connectionId?: string;
  effectiveSchemaName?: string;
}

/**
 * Resolves the effective schema/database name to query for autocomplete metadata.
 * MySQL and MariaDB store the active database on `tab.databaseName` / `activeContext.databaseName`,
 * whereas Postgres, MSSQL, and DuckDB use `schemaName`.
 */
export function resolveEffectiveSchemaName(
  driver?: string,
  tabSchemaName?: string,
  tabDatabaseName?: string,
  activeContext?: ActiveDbContext,
  connectionDatabase?: string
): string | undefined {
  const d = (driver || '').toLowerCase();
  const isMySqlLike = d.includes('mysql') || d.includes('mariadb');
  if (isMySqlLike) {
    return (
      tabSchemaName ||
      tabDatabaseName ||
      activeContext?.databaseName ||
      activeContext?.schemaName ||
      connectionDatabase ||
      undefined
    );
  }
  return tabSchemaName || activeContext?.schemaName || undefined;
}

function mergeCatalogColumns(
  existing: CatalogColumn[] | undefined,
  incoming: CatalogColumn[]
): CatalogColumn[] {
  if (!existing || existing.length === 0) {
    const seen = new Set<string>();
    const out: CatalogColumn[] = [];
    for (const col of incoming) {
      if (col.name && !seen.has(col.name)) {
        seen.add(col.name);
        out.push({ ...col });
      }
    }
    return out;
  }
  if (incoming.length === 0) return existing;

  const byName = new Map<string, number>();
  const merged = existing.map((c, idx) => {
    byName.set(c.name, idx);
    return { ...c };
  });

  for (const col of incoming) {
    if (!col.name) continue;
    const idx = byName.get(col.name);
    if (idx === undefined) {
      byName.set(col.name, merged.length);
      merged.push({ ...col });
    } else {
      const prev = merged[idx];
      merged[idx] = {
        name: prev.name,
        dataType: prev.dataType || col.dataType,
        isPrimaryKey: prev.isPrimaryKey ?? col.isPrimaryKey,
        isNullable: prev.isNullable ?? col.isNullable,
      };
    }
  }
  return merged;
}

function toCatalogColumns(
  colNames: string[],
  metaByCol?: Record<string, ColumnMeta>
): CatalogColumn[] {
  return colNames.map((name) => {
    const m = metaByCol?.[name];
    return {
      name,
      dataType: m?.dataType,
      isPrimaryKey: m?.isPrimaryKey,
      isNullable: m?.isNullable,
    };
  });
}

function getEntryCaseInsensitive<T>(
  map: Record<string, T> | undefined,
  target: string
): { key: string; value: T } | undefined {
  if (!map) return undefined;
  if (Object.prototype.hasOwnProperty.call(map, target)) {
    return { key: target, value: map[target] };
  }
  const lower = target.toLowerCase();
  for (const [key, value] of Object.entries(map)) {
    if (key.toLowerCase() === lower) {
      return { key, value };
    }
  }
  return undefined;
}

/**
 * Builds a rich SQL schema catalog combining `schemaMap`, `columnMeta`, `namespaceSchemas`,
 * `schemaTree`, and `tableColumnsMap`.
 */
export function buildRichSchemaCatalog(params: BuildSchemaParams): SqlSchemaCatalog {
  const {
    schemaMap,
    columnMeta,
    foreignKeys = [],
    namespaceSchemas,
    namespaceColumnMeta,
    schemaTree,
    tableColumnsMap,
    connectionId,
    effectiveSchemaName,
  } = params;

  const namespaces: Record<string, Record<string, CatalogColumn[]>> = {};
  const rootTables: Record<string, CatalogColumn[]> = {};

  const lookupCachedColumns = (
    tableName: string,
    dbName?: string,
    schemaName?: string
  ): CatalogColumn[] => {
    if (!tableColumnsMap || !connectionId) return [];
    const key = `${connectionId}:${dbName ? `${dbName}:` : ''}${schemaName || ''}:${tableName}`;
    const cols = tableColumnsMap[key]?.columns;
    if (!cols || cols.length === 0) return [];
    return cols
      .filter((c) => Boolean(c.name))
      .map((c) => ({
        name: c.name,
        dataType: c.dataType || undefined,
        isPrimaryKey: c.isPrimaryKey,
        isNullable: c.isNullable,
      }));
  };

  const collectNodes = (nodes: SchemaNode[], currentDb?: string, currentSchema?: string) => {
    for (const node of nodes) {
      if (node.node_type === 'database') {
        if (node.name && !namespaces[node.name]) {
          namespaces[node.name] = {};
        }
        if (node.children?.length) {
          collectNodes(node.children, node.name, currentSchema);
        }
        continue;
      }

      if (node.node_type === 'schema') {
        if (node.name && !namespaces[node.name]) {
          namespaces[node.name] = {};
        }
        if (node.children?.length) {
          collectNodes(node.children, currentDb, node.name);
        }
        continue;
      }

      if (
        node.node_type === 'table' ||
        node.node_type === 'view' ||
        node.node_type === 'materialized_view'
      ) {
        const scope = currentSchema || currentDb || node.schema_name || node.schema;
        const cols = lookupCachedColumns(
          node.name,
          currentDb,
          currentSchema || node.schema_name || node.schema
        );
        if (scope) {
          if (!namespaces[scope]) namespaces[scope] = {};
          namespaces[scope][node.name] = mergeCatalogColumns(namespaces[scope][node.name], cols);
        } else {
          rootTables[node.name] = mergeCatalogColumns(rootTables[node.name], cols);
        }
        continue;
      }

      if (node.children?.length) {
        collectNodes(node.children, currentDb, currentSchema);
      }
    }
  };

  if (schemaTree && schemaTree.length > 0) {
    collectNodes(schemaTree);
  }

  if (namespaceSchemas) {
    for (const [nsName, nsMap] of Object.entries(namespaceSchemas)) {
      if (!namespaces[nsName]) namespaces[nsName] = {};
      const nsMeta = namespaceColumnMeta?.[nsName];
      for (const [tableName, cols] of Object.entries(nsMap)) {
        const richCols = toCatalogColumns(cols, nsMeta?.[tableName]);
        namespaces[nsName][tableName] = mergeCatalogColumns(namespaces[nsName][tableName], richCols);
      }
    }
  }

  for (const [tableName, cols] of Object.entries(schemaMap)) {
    const richCols = toCatalogColumns(cols, columnMeta?.[tableName]);
    if (effectiveSchemaName) {
      if (!namespaces[effectiveSchemaName]) namespaces[effectiveSchemaName] = {};
      namespaces[effectiveSchemaName][tableName] = mergeCatalogColumns(
        namespaces[effectiveSchemaName][tableName],
        richCols
      );
    } else {
      rootTables[tableName] = mergeCatalogColumns(rootTables[tableName], richCols);
    }
  }

  const cmNamespaces: Record<string, Record<string, string[]>> = {};
  for (const [ns, tables] of Object.entries(namespaces)) {
    cmNamespaces[ns] = {};
    for (const [tbl, cols] of Object.entries(tables)) {
      cmNamespaces[ns][tbl] = cols.map((c) => c.name);
    }
  }
  const cmRoot: Record<string, string[]> = {};
  for (const [tbl, cols] of Object.entries(rootTables)) {
    cmRoot[tbl] = cols.map((c) => c.name);
  }

  const cmSchema: SQLNamespace =
    Object.keys(cmNamespaces).length === 0 ? cmRoot : { ...cmRoot, ...cmNamespaces };

  const lookupTable = (
    ref: { schema?: string; table: string },
    defaultSchema?: string
  ): TableCatalogEntry | null => {
    if (ref.schema) {
      const nsMatch = getEntryCaseInsensitive(namespaces, ref.schema);
      if (nsMatch) {
        const tblMatch = getEntryCaseInsensitive(nsMatch.value, ref.table);
        if (tblMatch) {
          return { schema: nsMatch.key, table: tblMatch.key, columns: tblMatch.value };
        }
      }
    }

    if (defaultSchema) {
      const nsMatch = getEntryCaseInsensitive(namespaces, defaultSchema);
      if (nsMatch) {
        const tblMatch = getEntryCaseInsensitive(nsMatch.value, ref.table);
        if (tblMatch) {
          return { schema: nsMatch.key, table: tblMatch.key, columns: tblMatch.value };
        }
      }
    }

    const rootMatch = getEntryCaseInsensitive(rootTables, ref.table);
    if (rootMatch) {
      return { table: rootMatch.key, columns: rootMatch.value };
    }

    return null;
  };

  const listTables = (schema?: string): { name: string; schema?: string }[] => {
    const out: { name: string; schema?: string }[] = [];
    const seen = new Set<string>();

    if (schema) {
      const nsMatch = getEntryCaseInsensitive(namespaces, schema);
      if (nsMatch) {
        for (const name of Object.keys(nsMatch.value)) {
          if (!seen.has(name)) {
            seen.add(name);
            out.push({ name, schema: nsMatch.key });
          }
        }
      }
    }

    for (const name of Object.keys(rootTables)) {
      if (!seen.has(name)) {
        seen.add(name);
        out.push({ name });
      }
    }
    return out;
  };

  const listNamespaces = (): string[] => Object.keys(namespaces);

  const hasNamespace = (name: string): boolean => Boolean(getEntryCaseInsensitive(namespaces, name));

  const getForeignKeys = (): readonly SchemaForeignKey[] => foreignKeys;

  return {
    cmSchema,
    lookupTable,
    listTables,
    listNamespaces,
    hasNamespace,
    getForeignKeys,
  };
}

/**
 * Resolves a CTE's columns, expanding any `SELECT *` starSources from the schema catalog.
 */
export function resolveCteColumns(
  cte: CteRef,
  catalog: SqlSchemaCatalog,
  defaultSchema?: string
): CatalogColumn[] {
  let cols: CatalogColumn[] = cte.columns.map((name) => ({ name }));
  if (cte.starSources && cte.starSources.length > 0) {
    for (const src of cte.starSources) {
      const entry = catalog.lookupTable(src, defaultSchema);
      if (entry) {
        cols = mergeCatalogColumns(cols, entry.columns);
      }
    }
  }
  return cols;
}

/**
 * Compatibility helper returning a CodeMirror-compatible SQLNamespace.
 */
export function buildEditorSqlSchema(params: BuildSchemaParams): SQLNamespace {
  return buildRichSchemaCatalog(params).cmSchema;
}
