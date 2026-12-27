import { useState, useEffect, useCallback, useMemo } from 'react';
import { dbApi } from '../api/db';
import { useSchemaStore } from '../stores/schemaStore';
import type { SchemaNode } from '../types/db';

const SYSTEM_MYSQL_DBS = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
]);

const SYSTEM_PG_SCHEMAS = new Set(['pg_catalog', 'information_schema']);

const SYSTEM_MSSQL_DBS = new Set([
  'master',
  'tempdb',
  'model',
  'msdb',
  'sys',
  'information_schema',
]);

/**
 * Extracts selectable database names from a connection's SchemaNode tree (for PostgreSQL multi-DB).
 */
export function extractTargetDatabasesFromTree(
  tree: SchemaNode[] | undefined,
  driver?: string,
  configuredDatabase?: string
): string[] {
  const d = (driver || '').toLowerCase();
  if (!d.includes('postgres')) {
    return [];
  }
  const results = new Set<string>();
  if (tree && tree.length > 0) {
    for (const node of tree) {
      if (node.node_type === 'database' && node.name) {
        results.add(node.name);
      }
    }
  }
  if (results.size === 0 && configuredDatabase?.trim()) {
    results.add(configuredDatabase.trim());
  }
  return Array.from(results);
}

/**
 * Extracts selectable target database/schema names from a connection's SchemaNode tree.
 */
export function extractTargetSchemasFromTree(
  tree: SchemaNode[] | undefined,
  driver?: string,
  configuredDatabase?: string,
  targetDatabase?: string
): string[] {
  const d = (driver || '').toLowerCase();
  if (d.includes('sqlite') || d.includes('duckdb')) {
    return [];
  }

  const results = new Set<string>();

  if (tree && tree.length > 0) {
    if (d.includes('mysql') || d.includes('mariadb')) {
      for (const node of tree) {
        if (
          node.node_type === 'database' &&
          node.name &&
          !SYSTEM_MYSQL_DBS.has(node.name.toLowerCase())
        ) {
          results.add(node.name);
        }
      }
    } else if (d.includes('postgres')) {
      const collectSchemas = (nodes: SchemaNode[]) => {
        for (const node of nodes) {
          if (node.node_type === 'schema' && node.name) {
            const lower = node.name.toLowerCase();
            if (
              !SYSTEM_PG_SCHEMAS.has(lower) &&
              !lower.startsWith('pg_toast') &&
              !lower.startsWith('pg_temp')
            ) {
              results.add(node.name);
            }
          }
          if (node.children && node.children.length > 0) {
            collectSchemas(node.children);
          }
        }
      };
      const scopedNodes =
        targetDatabase?.trim()
          ? tree.filter((n) => n.node_type === 'database' && n.name === targetDatabase.trim())
          : tree;
      collectSchemas(scopedNodes.length > 0 ? scopedNodes : tree);
    } else if (d.includes('mssql')) {
      const collectMssql = (nodes: SchemaNode[]) => {
        for (const node of nodes) {
          if (
            (node.node_type === 'database' || node.node_type === 'schema') &&
            node.name &&
            !SYSTEM_MSSQL_DBS.has(node.name.toLowerCase())
          ) {
            results.add(node.name);
          }
          if (node.children && node.children.length > 0) {
            collectMssql(node.children);
          }
        }
      };
      collectMssql(tree);
    }
  }

  if (results.size === 0) {
    if ((d.includes('mysql') || d.includes('mariadb')) && configuredDatabase?.trim()) {
      results.add(configuredDatabase.trim());
    } else if (d.includes('postgres')) {
      results.add('public');
    }
  }

  return Array.from(results);
}

export interface UseTargetSchemaOptionsParams {
  isOpen: boolean;
  targetConnectionId: string;
  driver?: string;
  configuredDatabase?: string;
  targetDatabase?: string;
}

export function useTargetSchemaOptions({
  isOpen,
  targetConnectionId,
  driver,
  configuredDatabase,
  targetDatabase,
}: UseTargetSchemaOptionsParams) {
  const cachedTree = useSchemaStore((s) => s.schemaTrees[targetConnectionId]);
  const setSchemaTree = useSchemaStore((s) => s.setSchemaTree);
  const fetchDatabaseSchema = useSchemaStore((s) => s.fetchDatabaseSchema);
  const [loading, setLoading] = useState(false);

  const d = (driver || '').toLowerCase();
  const isEmbedded = d.includes('sqlite') || d.includes('duckdb');

  const fetchTree = useCallback(async () => {
    if (!targetConnectionId || isEmbedded) return;
    if (typeof dbApi?.getSchemaTree !== 'function') return;

    setLoading(true);
    try {
      const tree = await dbApi.getSchemaTree(targetConnectionId);
      if (Array.isArray(tree)) {
        setSchemaTree(targetConnectionId, tree);
      }
    } catch {
      // Fallback gracefully to configuredDatabase / custom text input
    } finally {
      setLoading(false);
    }
  }, [targetConnectionId, isEmbedded, setSchemaTree]);

  useEffect(() => {
    if (!isOpen || !targetConnectionId || isEmbedded) return;
    if (!cachedTree) {
      void fetchTree();
    }
  }, [isOpen, targetConnectionId, isEmbedded, cachedTree, fetchTree]);

  useEffect(() => {
    if (!isOpen || !targetConnectionId || !d.includes('postgres') || !targetDatabase?.trim()) {
      return;
    }
    const dbNode = cachedTree?.find(
      (n) => n.node_type === 'database' && n.name === targetDatabase.trim()
    );
    if (dbNode?.metadata?.lazy === 'true' && typeof fetchDatabaseSchema === 'function') {
      void fetchDatabaseSchema(targetConnectionId, targetDatabase.trim());
    }
  }, [isOpen, targetConnectionId, d, targetDatabase, cachedTree, fetchDatabaseSchema]);

  const databaseOptions = useMemo(
    () => extractTargetDatabasesFromTree(cachedTree, driver, configuredDatabase),
    [cachedTree, driver, configuredDatabase]
  );
  const options = useMemo(
    () => extractTargetSchemasFromTree(cachedTree, driver, configuredDatabase, targetDatabase),
    [cachedTree, driver, configuredDatabase, targetDatabase]
  );

  return {
    options,
    databaseOptions,
    loading,
    refresh: fetchTree,
  };
}
