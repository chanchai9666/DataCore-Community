import React, { useState, useEffect, useCallback, useMemo, useRef, useDeferredValue } from 'react';
import { Tree, TreeApi, type NodeApi } from 'react-arborist';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useDensity } from '../../hooks/useDensity';
import { ObjectBrowserToolbar } from './ObjectBrowserToolbar';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFolderStore } from '../../stores/folderStore';
import { useTabStore } from '../../stores/tabStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { dbApi } from '../../api/db';
import { qualifyTable } from '../../api/queryBuilder';
import type { ConnectionConfig } from '../../types/db';
import {
  openTableTab,
  openQueryTab,
  openTableListTab,
} from './tabHelpers';
import {
  getFetchColumnsSql,
  parseColumnsFromQueryResult,
} from '../structure/tableStructureHelpers';
import { useModalStore } from '../../stores/modalStore';
import { quoteIdentifier } from '../../api/queryBuilder';
import {
  buildCreateProcedureTemplate,
  buildEditProcedureSql,
} from '../structure/procedureHelpers';
import {
  ConnectionTreeNode,
  ObjectBrowserContext,
  type BrowserTreeNode,
} from './ConnectionTreeNode';
import { ExplorerBreadcrumb } from './ExplorerBreadcrumb';
import { showConfirmDialog } from '../../utils/dialog';
import {
  useObjectBrowserTree,
  findNodeInTree,
  getAncestorNodeIds,
  findActiveTargetNode,
  matchTreeNode,
  countMatchingNodes,
  type ObjectTypeFilter,
} from './useObjectBrowserTree';
import { SavedQueriesSidebarSection } from './SavedQueriesSidebarSection';
import {
  ObjectBrowserContextMenu,
  type ObjectBrowserContextMenuState,
} from './ObjectBrowserContextMenu';
import {
  ObjectBrowserModalHost,
  type BrowserModalTarget,
  type FolderModalState,
} from './ObjectBrowserModalHost';

export { findNodeInTree, getAncestorNodeIds };

export interface ObjectBrowserProps {
  theme?: import('../../types/theme').AppTheme;
  onEditConnection?: (connection: ConnectionConfig) => void;
  onNewConnection?: () => void;
  lastSavedConnectionId?: string | null;
}

export const ObjectBrowser: React.FC<ObjectBrowserProps> = React.memo(function ObjectBrowser({
  theme: _theme,
  onEditConnection,
  onNewConnection,
  lastSavedConnectionId,
}) {
  const { t } = useTranslation();
  const density = useDensity();
  const {
    connections,
    loadConnections,
    activeConnectionId,
    setActiveConnection,
    removeConnection,
    duplicateConnection,
    connectedConnectionIds,
    markConnected,
    markDisconnected,
    moveConnectionToFolder,
    renameFolderInConnections,
    removeFolderFromConnections,
    serverProfiles,
  } = useConnectionStore(
    useShallow((s) => ({
      connections: s.connections,
      loadConnections: s.loadConnections,
      activeConnectionId: s.activeConnectionId,
      setActiveConnection: s.setActiveConnection,
      removeConnection: s.removeConnection,
      duplicateConnection: s.duplicateConnection,
      connectedConnectionIds: s.connectedConnectionIds,
      markConnected: s.markConnected,
      markDisconnected: s.markDisconnected,
      moveConnectionToFolder: s.moveConnectionToFolder,
      renameFolderInConnections: s.renameFolderInConnections,
      removeFolderFromConnections: s.removeFolderFromConnections,
      serverProfiles: s.serverProfiles,
    }))
  );

  const {
    folderMetadata,
    customFolders,
    addFolder,
    renameFolder,
    setFolderColor,
    removeFolder,
  } = useFolderStore(
    useShallow((s) => ({
      folderMetadata: s.folderMetadata,
      customFolders: s.customFolders,
      addFolder: s.addFolder,
      renameFolder: s.renameFolder,
      setFolderColor: s.setFolderColor,
      removeFolder: s.removeFolder,
    }))
  );

  const [folderModal, setFolderModal] = useState<FolderModalState>({
    isOpen: false,
    mode: 'create',
  });
  const [pendingMoveConnId, setPendingMoveConnId] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [objectTypeFilter, setObjectTypeFilter] = useState<ObjectTypeFilter>('all');
  const schemas = useSchemaStore((s) => s.schemaTrees);
  const databaseErrors = useSchemaStore((s) => s.databaseErrors);
  const activeContextByConnection = useSchemaStore((s) => s.activeContextByConnection);
  const fetchDatabaseSchema = useSchemaStore((s) => s.fetchDatabaseSchema);
  const setSchemaTree = useSchemaStore((s) => s.setSchemaTree);
  const clearSchemaTree = useSchemaStore((s) => s.clearSchemaTree);
  const setTreeNodeOpen = useSchemaStore((s) => s.setTreeNodeOpen);
  const setTreeOpenState = useSchemaStore((s) => s.setTreeOpenState);
  const initialTreeOpenState = useRef(useSchemaStore.getState().treeOpenState).current;

  useEffect(() => {
    return () => {
      if (treeRef.current?.openState) {
        setTreeOpenState(treeRef.current.openState);
      }
    };
  }, [setTreeOpenState]);

  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});
  const [contextMenu, setContextMenu] = useState<ObjectBrowserContextMenuState | null>(null);
  const [modalTarget, setModalTarget] = useState<BrowserModalTarget | null>(null);

  const tableColumnsMap = useSchemaStore((s) => s.tableColumnsMap);
  const setTableColumns = useSchemaStore((s) => s.setTableColumns);

  const handleLoadTableColumns = useCallback(
    async (node: BrowserTreeNode, forceReload = false) => {
      const tableKey = `${node.connectionId}:${node.databaseName ? `${node.databaseName}:` : ''}${node.schemaName || ''}:${node.tableName || node.name}`;
      const existing = useSchemaStore.getState().tableColumnsMap[tableKey];
      if (!forceReload && (existing?.columns || existing?.loading)) {
        return;
      }
      setTableColumns(tableKey, { loading: true });
      try {
        const sql = getFetchColumnsSql(
          node.driver || 'postgres',
          node.tableName || node.name,
          node.schemaName
        );
        const res = await dbApi.executeMetadataQuery(
          node.connectionId,
          sql,
          ...(node.databaseName ? [node.databaseName] : [])
        );
        const cols = parseColumnsFromQueryResult(res, node.driver || 'postgres');
        setTableColumns(tableKey, { loading: false, columns: cols });
      } catch (err: unknown) {
        console.error(`Failed to load columns for ${tableKey}:`, err);
        setTableColumns(tableKey, { loading: false, error: String(err) });
      }
    },
    [setTableColumns]
  );

  const handleInsertColumnToEditor = useCallback((colName: string) => {
    const tabStore = useTabStore.getState();
    const activeTabId = tabStore.activeTabId;
    const activeTab = tabStore.tabs.find((t) => t.id === activeTabId);
    if (activeTab && activeTab.type === 'query' && activeTabId) {
      const current = activeTab.queryContent || '';
      const newContent = current ? `${current} ${colName}` : colName;
      tabStore.setQueryContent(activeTabId, newContent);
      toast.success(`Inserted column "${colName}" into SQL editor`);
    } else {
      navigator.clipboard?.writeText(colName);
      toast.success(`Copied column "${colName}" to clipboard`);
    }
  }, []);

  const containerRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<TreeApi<BrowserTreeNode>>(null);
  const [dimensions, setDimensions] = useState({ width: 280, height: 600 });

  useEffect(() => {
    if (!containerRef.current) return;
    const updateSize = () => {
      if (containerRef.current) {
        const nextWidth = containerRef.current.clientWidth || 280;
        const nextHeight = containerRef.current.clientHeight || 600;
        setDimensions((prev) =>
          prev.width === nextWidth && prev.height === nextHeight
            ? prev
            : { width: nextWidth, height: nextHeight }
        );
      }
    };
    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(containerRef.current);
      return () => observer.disconnect();
    }
  }, []);

  const hasLoadedRef = useRef(false);
  useEffect(() => {
    if (!hasLoadedRef.current && (!connections || connections.length === 0)) {
      hasLoadedRef.current = true;
      loadConnections();
    }
  }, [connections, loadConnections]);

  const fetchSchema = useCallback(async (connectionId: string) => {
    setLoadingMap((prev) => ({ ...prev, [connectionId]: true }));
    setErrorMap((prev) => {
      const next = { ...prev };
      delete next[connectionId];
      return next;
    });

    try {
      const tree = await dbApi.getSchemaTree(connectionId);
      setSchemaTree(connectionId, tree);
      markConnected(connectionId);
      treeRef.current?.open(`conn-${connectionId}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Failed to load schema for connection ${connectionId}:`, err);
      setErrorMap((prev) => ({ ...prev, [connectionId]: msg }));
      markDisconnected(connectionId);
      clearSchemaTree(connectionId);
      treeRef.current?.open(`conn-${connectionId}`);
    } finally {
      setLoadingMap((prev) => ({ ...prev, [connectionId]: false }));
    }
  }, [markConnected, markDisconnected, setSchemaTree, clearSchemaTree]);

  const handleRefreshAll = useCallback(async () => {
    await loadConnections();
    const latestState = useConnectionStore.getState();
    const connectedSet = new Set(latestState.connectedConnectionIds);
    (latestState.connections || [])
      .filter((c) => connectedSet.has(c.id))
      .forEach((c) => {
        void fetchSchema(c.id);
      });
  }, [loadConnections, fetchSchema]);

  const lastProcessedSavedConnRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastSavedConnectionId && lastSavedConnectionId !== lastProcessedSavedConnRef.current) {
      lastProcessedSavedConnRef.current = lastSavedConnectionId;
      const targetConn = (connections || []).find((c) => lastSavedConnectionId.startsWith(c.id));
      const shouldAutoConnect = lastSavedConnectionId.includes('-connect-');
      if (targetConn && (shouldAutoConnect || connectedConnectionIds.includes(targetConn.id))) {
        fetchSchema(targetConn.id);
      }
    }
  }, [lastSavedConnectionId, connections, fetchSchema, connectedConnectionIds]);

  const prevConnectedIdsRef = useRef<Set<string>>(new Set());
  const loadingMapRef = useRef(loadingMap);
  const errorMapRef = useRef(errorMap);
  loadingMapRef.current = loadingMap;
  errorMapRef.current = errorMap;

  useEffect(() => {
    const prevSet = prevConnectedIdsRef.current;
    const currentSet = new Set(connectedConnectionIds);
    prevConnectedIdsRef.current = currentSet;

    connectedConnectionIds.forEach((connId) => {
      const justReconnected = !prevSet.has(connId);
      if (justReconnected && errorMapRef.current[connId]) {
        setErrorMap((prev) => {
          if (!prev[connId]) return prev;
          const next = { ...prev };
          delete next[connId];
          return next;
        });
        if (!loadingMapRef.current[connId]) {
          void fetchSchema(connId);
        }
        return;
      }
      if (!schemas[connId] && !loadingMapRef.current[connId] && !errorMapRef.current[connId]) {
        void fetchSchema(connId);
      }
    });
  }, [connectedConnectionIds, schemas, fetchSchema]);

  const { allFolderNames, treeData } = useObjectBrowserTree({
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
    objectTypeFilter,
  });

  const activeTabId = useTabStore((s) => s.activeTabId);
  const activeTab = useTabStore(
    useShallow((s) => {
      const t = s.tabs.find((tab) => tab.id === s.activeTabId);
      return t
        ? {
            id: t.id,
            type: t.type,
            connectionId: t.connectionId,
            tableName: t.tableName,
            databaseName: t.databaseName,
            schemaName: t.schemaName,
          }
        : undefined;
    })
  );

  const currentActiveConnId = activeTab?.connectionId || activeConnectionId;
  const currentActiveConn = (connections || []).find((c) => c.id === currentActiveConnId);
  const shouldShowBreadcrumb =
    Boolean(currentActiveConn) &&
    Boolean(currentActiveConnId) &&
    (Boolean(activeTab) || (currentActiveConnId ? connectedConnectionIds.includes(currentActiveConnId) : false));

  const treeDataRef = useRef(treeData);
  treeDataRef.current = treeData;

  const handleLocateActive = useCallback(() => {
    if (!currentActiveConnId || !treeRef.current) return;

    const currentTreeData = treeDataRef.current;
    const targetNode = findActiveTargetNode(currentTreeData, {
      connectionId: currentActiveConnId,
      tableName: activeTab?.tableName,
      schemaName: activeTab?.schemaName,
      tabType: activeTab?.type,
    });

    if (targetNode) {
      const ancestors = getAncestorNodeIds(currentTreeData, targetNode.id);
      if (ancestors) {
        for (const ancestorId of ancestors) {
          treeRef.current.open(ancestorId);
        }
      }
      treeRef.current.scrollTo(targetNode.id);
      treeRef.current.select(targetNode.id);
    } else {
      treeRef.current.scrollTo(`conn-${currentActiveConnId}`);
      treeRef.current.select(`conn-${currentActiveConnId}`);
    }
  }, [currentActiveConnId, activeTab?.tableName, activeTab?.schemaName, activeTab?.type]);

  const handleSelectBreadcrumbSegment = useCallback(
    (target: 'connection' | 'database' | 'schema' | 'table') => {
      if (!currentActiveConnId || !treeRef.current) return;

      if (target === 'connection') {
        treeRef.current.open(`conn-${currentActiveConnId}`);
        treeRef.current.scrollTo(`conn-${currentActiveConnId}`);
        treeRef.current.select(`conn-${currentActiveConnId}`);
        return;
      }

      if (target === 'table') {
        handleLocateActive();
        return;
      }

      const targetNode = findNodeInTree(treeData, (node) => {
        if (node.connectionId !== currentActiveConnId) return false;
        if (target === 'database') {
          return node.nodeType === 'database' || node.name === currentActiveConn?.database;
        }
        if (target === 'schema') {
          return (
            node.nodeType === 'schema' &&
            (!activeTab?.schemaName || node.name === activeTab.schemaName || node.schemaName === activeTab.schemaName)
          );
        }
        return false;
      });

      if (targetNode) {
        const ancestors = getAncestorNodeIds(treeData, targetNode.id);
        if (ancestors) {
          for (const ancestorId of ancestors) {
            treeRef.current.open(ancestorId);
          }
        }
        treeRef.current.scrollTo(targetNode.id);
        treeRef.current.select(targetNode.id);
      }
    },
    [currentActiveConnId, currentActiveConn?.database, activeTab?.schemaName, treeData, handleLocateActive]
  );

  const lastRevealedTabKeyRef = useRef<string>('');

  useEffect(() => {
    if (!activeTab || !activeTab.connectionId || !treeRef.current) {
      lastRevealedTabKeyRef.current = '';
      return;
    }

    const revealKey = `${activeTab.id}:${activeTab.connectionId}:${activeTab.type}:${activeTab.schemaName ?? ''}:${activeTab.tableName ?? ''}`;
    if (lastRevealedTabKeyRef.current === revealKey) {
      return;
    }

    const targetNode = findActiveTargetNode(treeData, {
      connectionId: activeTab.connectionId,
      tableName: activeTab.tableName,
      schemaName: activeTab.schemaName,
      tabType: activeTab.type,
    });

    if (targetNode) {
      lastRevealedTabKeyRef.current = revealKey;
      const ancestors = getAncestorNodeIds(treeData, targetNode.id);
      if (ancestors) {
        for (const ancestorId of ancestors) {
          treeRef.current.open(ancestorId);
        }
      }
      treeRef.current.scrollTo(targetNode.id);
    }
  }, [activeTab, activeTabId, activeTab?.tableName, activeTab?.connectionId, activeTab?.schemaName, activeTab?.type, treeData]);

  const handleOpenTable = useCallback((node: BrowserTreeNode) => {
    openTableTab({
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
    });
    setContextMenu(null);
  }, []);

  const handleOpenTableList = useCallback((node: BrowserTreeNode) => {
    openTableListTab({
      connectionId: node.connectionId,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
    });
    setContextMenu(null);
  }, []);

  const handleEditStructure = useCallback((node: BrowserTreeNode) => {
    openTableTab({
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      viewMode: 'structure',
    });
    setContextMenu(null);
  }, []);

  const handleNewTable = useCallback((node: BrowserTreeNode) => {
    setModalTarget({
      kind: 'createTable',
      connectionId: node.connectionId,
      schemaName: node.schemaName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleNewView = useCallback((node: BrowserTreeNode) => {
    setModalTarget({
      kind: 'createView',
      connectionId: node.connectionId,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleNewTrigger = useCallback((node: BrowserTreeNode) => {
    const rootNodes = useSchemaStore.getState().schemaTrees[node.connectionId] || [];
    const tables: string[] = [];
    const walk = (items: typeof rootNodes) => {
      for (const item of items) {
        if (item.node_type === 'table') {
          if (!node.schemaName || !item.schema || item.schema === node.schemaName) {
            tables.push(item.name);
          }
        }
        if (item.children?.length) walk(item.children);
      }
    };
    walk(rootNodes);
    setModalTarget({
      kind: 'createTrigger',
      connectionId: node.connectionId,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
      availableTables: Array.from(new Set(tables)),
    });
    setContextMenu(null);
  }, []);

  const handleRenameTable = useCallback((node: BrowserTreeNode) => {
    setModalTarget({
      kind: 'renameTable',
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleMaintenanceTable = useCallback((node: BrowserTreeNode) => {
    setModalTarget({
      kind: 'maintenanceTable',
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleDropTable = useCallback((node: BrowserTreeNode) => {
    setModalTarget({
      kind: 'dropTable',
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleTruncateTable = useCallback((node: BrowserTreeNode) => {
    setModalTarget({
      kind: 'truncateTable',
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleImportTable = useCallback(async (node: BrowserTreeNode) => {
    const tableName = node.tableName || node.name;
    try {
      const d = (node.driver || '').toLowerCase();
      const isMssql = d === 'mssql' || d === 'sqlserver';
      const qualified = qualifyTable(tableName, node.schemaName, node.driver);
      const sql = isMssql
        ? `SELECT TOP 0 * FROM ${qualified};`
        : `SELECT * FROM ${qualified} LIMIT 0;`;
      const res = await dbApi.executeMetadataQuery(node.connectionId, sql);
      const cols = (res.columns || []).map((c) => ({
        name: c.name,
        dataType: c.data_type,
      }));
      useModalStore.getState().openTransferModal({
        type: 'import',
        connectionId: node.connectionId,
        tableName,
        tableColumns: cols,
        onImportSuccess: () => {
          fetchSchema(node.connectionId);
        },
      });
    } catch {
      useModalStore.getState().openTransferModal({
        type: 'import',
        connectionId: node.connectionId,
        tableName,
        tableColumns: [],
        onImportSuccess: () => {
          fetchSchema(node.connectionId);
        },
      });
    }
    setContextMenu(null);
  }, [fetchSchema]);

  const handleExportTable = useCallback((node: BrowserTreeNode) => {
    useModalStore.getState().openTransferModal({
      type: 'export',
      connectionId: node.connectionId,
      tableName: node.tableName || node.name,
      schemaName: node.schemaName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleExportSql = useCallback((node: BrowserTreeNode) => {
    const isTable = node.nodeType === 'table' || node.nodeType === 'view';
    useModalStore.getState().openTransferModal({
      type: 'exportSql',
      connectionId: node.connectionId,
      tableName: isTable ? node.tableName || node.name : undefined,
      databaseName: node.databaseName,
      schemaName: node.schemaName,
    });
    setContextMenu(null);
  }, []);

  const handleImportSql = useCallback((node: BrowserTreeNode) => {
    useModalStore.getState().openTransferModal({
      type: 'importSql',
      connectionId: node.connectionId,
      databaseName: node.databaseName,
      schemaName: node.schemaName,
      onSuccess: () => {
        fetchSchema(node.connectionId);
      },
    });
    setContextMenu(null);
  }, [fetchSchema]);

  const handleNewQuery = useCallback((node: BrowserTreeNode) => {
    const isTableOrView = node.nodeType === 'table' || node.nodeType === 'view';
    const tableName = isTableOrView ? node.tableName || node.name : undefined;
    openQueryTab({
      connectionId: node.connectionId,
      connectionName: node.connectionName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      tableName,
      driver: node.driver,
    });
    setContextMenu(null);
  }, []);

  const handleRefreshMaterializedView = useCallback(async (node: BrowserTreeNode) => {
    const viewName = node.tableName || node.name;
    const qualified = node.schemaName
      ? `${quoteIdentifier(node.schemaName, 'postgres')}.${quoteIdentifier(viewName, 'postgres')}`
      : quoteIdentifier(viewName, 'postgres');
    const sql = `REFRESH MATERIALIZED VIEW ${qualified};`;
    try {
      await dbApi.executeDirectQuery(node.connectionId, sql);
      toast.success(`Refreshed Materialized View "${viewName}"`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Refresh failed: ${msg}`);
    }
    setContextMenu(null);
  }, []);

  const handleShowViewDdl = useCallback((node: BrowserTreeNode) => {
    const viewName = node.tableName || node.name;
    const driver = (node.driver || 'postgres').toLowerCase();
    const schema = node.schemaName || '';
    const qualified = schema
      ? `${quoteIdentifier(schema, driver)}.${quoteIdentifier(viewName, driver)}`
      : quoteIdentifier(viewName, driver);
    let sql = `SELECT pg_get_viewdef('${schema ? `${schema}.${viewName}` : viewName}', true);`;
    if (driver === 'mysql' || driver === 'mariadb') {
      sql = `SHOW CREATE VIEW ${qualified};`;
    } else if (driver === 'sqlite') {
      sql = `SELECT sql FROM sqlite_master WHERE type = 'view' AND name = '${viewName.replace(/'/g, "''")}';`;
    } else if (driver === 'mssql') {
      sql = `SELECT OBJECT_DEFINITION(OBJECT_ID('${schema ? `${schema}.${viewName}` : viewName}'));`;
    } else if (driver === 'duckdb') {
      sql = `SELECT sql FROM duckdb_views() WHERE view_name = '${viewName.replace(/'/g, "''")}';`;
    }
    openQueryTab({
      connectionId: node.connectionId,
      connectionName: node.connectionName || node.name,
      schemaName: node.schemaName,
      tableName: viewName,
      driver: node.driver,
      initialQuery: sql,
    });
    setContextMenu(null);
  }, []);

  const handleViewObjectDdl = useCallback(async (node: BrowserTreeNode) => {
    try {
      const objName = node.tableName || node.name;
      const ddl = await dbApi.getObjectDdl(
        node.connectionId,
        node.schemaName,
        objName,
        node.nodeType,
        ...(node.identityArgs
          ? [node.databaseName, node.identityArgs]
          : node.databaseName
          ? [node.databaseName]
          : [])
      );
      openQueryTab({
        connectionId: node.connectionId,
        connectionName: node.connectionName || node.name,
        schemaName: node.schemaName,
        databaseName: node.databaseName,
        tableName: objName,
        driver: node.driver,
        initialQuery: ddl,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Failed to load DDL: ${msg}`);
    }
    setContextMenu(null);
  }, []);

  const handleNewProcedure = useCallback((node: BrowserTreeNode) => {
    const template = buildCreateProcedureTemplate({
      driver: node.driver,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
    });
    openQueryTab({
      connectionId: node.connectionId,
      connectionName: node.connectionName || node.name,
      schemaName: node.schemaName,
      databaseName: node.databaseName,
      driver: node.driver,
      tabTitle: 'New Procedure',
      initialQuery: template,
    });
    setContextMenu(null);
  }, []);

  const handleEditProcedure = useCallback(async (node: BrowserTreeNode) => {
    try {
      const ddl = await dbApi.getObjectDdl(
        node.connectionId,
        node.schemaName,
        node.name,
        'procedure',
        node.databaseName,
        node.identityArgs
      );
      const editSql = buildEditProcedureSql({
        ddl,
        driver: node.driver,
        schemaName: node.schemaName,
        databaseName: node.databaseName,
        procedureName: node.name,
      });
      openQueryTab({
        connectionId: node.connectionId,
        connectionName: node.connectionName || node.name,
        schemaName: node.schemaName,
        databaseName: node.databaseName,
        tableName: node.name,
        driver: node.driver,
        tabTitle: `Edit ${node.name}`,
        initialQuery: editSql,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Failed to load procedure DDL: ${msg}`);
    }
    setContextMenu(null);
  }, []);

  const handleRefresh = useCallback(
    (connectionId: string) => {
      fetchSchema(connectionId);
      setContextMenu(null);
      toast.success('Schema refreshed');
    },
    [fetchSchema]
  );

  const handleConnect = useCallback(
    async (connectionId: string) => {
      setContextMenu(null);
      await fetchSchema(connectionId);
    },
    [fetchSchema]
  );

  const handleEditConnection = useCallback(
    (connectionId: string) => {
      const conn = (connections || []).find((c) => c.id === connectionId);
      if (conn && onEditConnection) {
        onEditConnection(conn);
      }
      setContextMenu(null);
    },
    [connections, onEditConnection]
  );

  const handleDuplicateConnection = useCallback(
    async (connectionId: string) => {
      setContextMenu(null);
      try {
        const duplicated = await duplicateConnection(connectionId);
        toast.success(`Duplicated connection "${duplicated.name}"`);
        onEditConnection?.(duplicated);
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [duplicateConnection, onEditConnection]
  );

  const handleDeleteConnection = useCallback(
    async (connectionId: string) => {
      const conn = (connections || []).find((c) => c.id === connectionId);
      const connName = conn?.name || 'this connection';
      const confirmed = await showConfirmDialog(
        `Are you sure you want to delete connection "${connName}"?`,
        { title: 'Delete Connection', kind: 'warning' }
      );
      if (confirmed) {
        await removeConnection(connectionId);
        toast.success(`Deleted connection "${connName}"`);
      }
      setContextMenu(null);
    },
    [connections, removeConnection]
  );

  const handleOpenFolderModal = useCallback(
    (mode: 'create' | 'rename' | 'color', folderName?: string) => {
      setFolderModal({
        isOpen: true,
        mode,
        folderName,
      });
      setContextMenu(null);
    },
    []
  );

  const handleOpenFolderModalForMove = useCallback(
    (connectionId: string) => {
      setPendingMoveConnId(connectionId);
      handleOpenFolderModal('create');
    },
    [handleOpenFolderModal]
  );

  const handleCloseFolderModal = useCallback(() => {
    setFolderModal((prev) => ({ ...prev, isOpen: false }));
    setPendingMoveConnId(null);
  }, []);

  const handleCloseModalTarget = useCallback(() => {
    setModalTarget(null);
  }, []);

  const handleFolderModalSubmit = useCallback(
    async ({ name, color }: { name: string; color: string }) => {
      if (folderModal.mode === 'create') {
        addFolder(name, color);
        if (pendingMoveConnId) {
          await moveConnectionToFolder(pendingMoveConnId, name);
          setPendingMoveConnId(null);
        }
        toast.success(`Created folder "${name}"`);
      } else if (folderModal.mode === 'rename') {
        if (folderModal.folderName) {
          renameFolder(folderModal.folderName, name);
          await renameFolderInConnections(folderModal.folderName, name);
          toast.success(`Renamed folder to "${name}"`);
        }
      } else if (folderModal.mode === 'color') {
        if (folderModal.folderName) {
          setFolderColor(folderModal.folderName, color);
          toast.success(`Updated color for "${folderModal.folderName}"`);
        }
      }
    },
    [folderModal, addFolder, renameFolder, setFolderColor, pendingMoveConnId, moveConnectionToFolder, renameFolderInConnections]
  );

  const handleDeleteFolder = useCallback(
    async (folderName: string) => {
      const confirmed = await showConfirmDialog(
        `Are you sure you want to delete folder "${folderName}"? All connections inside will be moved to the root level.`,
        { title: 'Delete Folder', kind: 'warning' }
      );
      if (confirmed) {
        removeFolder(folderName);
        await removeFolderFromConnections(folderName);
        toast.success(`Deleted folder "${folderName}"`);
      }
      setContextMenu(null);
    },
    [removeFolder, removeFolderFromConnections]
  );

  const handleMoveConnection = useCallback(
    async (connectionId: string, folderName?: string) => {
      await moveConnectionToFolder(connectionId, folderName);
      toast.success(
        folderName
          ? `Moved connection to "${folderName}"`
          : 'Moved connection to root'
      );
      setContextMenu(null);
    },
    [moveConnectionToFolder]
  );

  const handleDisconnect = useCallback(
    (connectionId: string) => {
      const conn = (connections || []).find((c) => c.id === connectionId);
      if (activeConnectionId === connectionId) {
        setActiveConnection(null);
      }
      markDisconnected(connectionId);
      clearSchemaTree(connectionId);
      setErrorMap((prev) => {
        const next = { ...prev };
        delete next[connectionId];
        return next;
      });
      treeRef.current?.close(`conn-${connectionId}`);
      setContextMenu(null);
      toast.info(`Disconnected from "${conn?.name || 'connection'}"`);

      useTabStore
        .getState()
        .closeTabsForConnection(connectionId)
        .catch((err) => {
          console.error('Failed to teardown connection backend sessions:', err);
        });
    },
    [activeConnectionId, setActiveConnection, connections, markDisconnected, clearSchemaTree]
  );

  const handleCopyName = useCallback((textToCopy: string) => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(textToCopy);
    }
    toast.success(`Copied "${textToCopy}" to clipboard`);
    setContextMenu(null);
  }, []);

  const getTargetColumns = useCallback((clickedNode: BrowserTreeNode): BrowserTreeNode[] => {
    const selectedNodes = treeRef.current?.selectedNodes || [];
    const selectedColumnNodes = selectedNodes
      .filter((n) => n.data.nodeType === 'column')
      .map((n) => n.data);

    if (
      selectedColumnNodes.length > 0 &&
      selectedColumnNodes.some((c) => c.id === clickedNode.id)
    ) {
      return selectedColumnNodes;
    }
    return [clickedNode];
  }, []);

  const handleCopyColumnNames = useCallback((cols: BrowserTreeNode[]) => {
    if (cols.length === 0) return;
    const textToCopy = cols.map((c) => c.name).join(', ');
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(textToCopy);
    }
    if (cols.length === 1) {
      toast.success(`Copied column "${textToCopy}" to clipboard`);
    } else {
      toast.success(`Copied ${cols.length} column names to clipboard`);
    }
    setContextMenu(null);
  }, []);

  const handleCopyColumnNamesAndTypes = useCallback((cols: BrowserTreeNode[]) => {
    if (cols.length === 0) return;
    const textToCopy = cols
      .map((c) => (c.dataType ? `${c.name} ${c.dataType}` : c.name))
      .join(', ');
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(textToCopy);
    }
    if (cols.length === 1) {
      toast.success(`Copied column "${textToCopy}" to clipboard`);
    } else {
      toast.success(`Copied ${cols.length} columns with types to clipboard`);
    }
    setContextMenu(null);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) {
        const activeEl = document.activeElement;
        if (
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.getAttribute('contenteditable') === 'true' ||
            activeEl.closest('.monaco-editor'))
        ) {
          return;
        }

        if (
          containerRef.current &&
          (containerRef.current.contains(activeEl) || activeEl === document.body)
        ) {
          const selectedNodes = treeRef.current?.selectedNodes || [];
          const selectedColumnNodes = selectedNodes
            .filter((n) => n.data.nodeType === 'column')
            .map((n) => n.data);

          if (selectedColumnNodes.length > 0) {
            e.preventDefault();
            handleCopyColumnNames(selectedColumnNodes);
            return;
          }

          const copyableNames = selectedNodes
            .filter(
              (n) =>
                n.data.nodeType !== 'empty' &&
                n.data.nodeType !== 'loading' &&
                n.data.nodeType !== 'error' &&
                n.data.nodeType !== 'folder' &&
                n.data.nodeType !== 'connection-folder'
            )
            .map((n) => n.data.tableName || n.data.name);

          if (copyableNames.length > 0) {
            e.preventDefault();
            handleCopyName(Array.from(new Set(copyableNames)).join(', '));
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleCopyColumnNames, handleCopyName]);

  const handleContextMenuNode = useCallback(
    (e: React.MouseEvent, node: BrowserTreeNode) => {
      let selectedTableNames: string[] | undefined;
      if (node.nodeType === 'table') {
        const selectedNodes = treeRef.current?.selectedNodes || [];
        const sameScopeTables = selectedNodes
          .filter(
            (n) =>
              n.data.nodeType === 'table' &&
              n.data.connectionId === node.connectionId &&
              (n.data.schemaName || '') === (node.schemaName || '') &&
              (n.data.databaseName || '') === (node.databaseName || '')
          )
          .map((n) => n.data.tableName || n.data.name);
        const currentName = node.tableName || node.name;
        if (sameScopeTables.length > 1 && sameScopeTables.includes(currentName)) {
          selectedTableNames = Array.from(new Set(sameScopeTables));
        }
      }
      setContextMenu({
        mouseX: e.clientX,
        mouseY: e.clientY,
        node,
        selectedTableNames,
      });
    },
    []
  );

  const handleCopySelectedNames = useCallback(
    (_node: BrowserTreeNode, names: string[]) => {
      navigator.clipboard.writeText(names.join(', '));
      toast.success(`Copied ${names.length} table names`);
      setContextMenu(null);
    },
    []
  );

  const handleOpenSelectedTables = useCallback(
    (node: BrowserTreeNode, names: string[]) => {
      for (const name of names) {
        openTableTab({
          connectionId: node.connectionId,
          tableName: name,
          schemaName: node.schemaName,
          databaseName: node.databaseName,
          viewMode: 'data',
        });
      }
      setContextMenu(null);
    },
    []
  );

  const handleEditSelectedStructures = useCallback(
    (node: BrowserTreeNode, names: string[]) => {
      for (const name of names) {
        openTableTab({
          connectionId: node.connectionId,
          tableName: name,
          schemaName: node.schemaName,
          databaseName: node.databaseName,
          viewMode: 'structure',
        });
      }
      setContextMenu(null);
    },
    []
  );

  const handleQuerySelectedTables = useCallback(
    (node: BrowserTreeNode, names: string[]) => {
      const sql = names
        .map((name) => `SELECT * FROM ${qualifyTable(name, node.schemaName, node.driver)} LIMIT 100;`)
        .join('\n');
      openQueryTab({
        connectionId: node.connectionId,
        connectionName: node.connectionName || `${names.length} Tables`,
        schemaName: node.schemaName,
        databaseName: node.databaseName,
        driver: node.driver,
        initialQuery: `${sql}\n`,
      });
      setContextMenu(null);
    },
    []
  );

  const handleViewSelectedDdl = useCallback(
    async (node: BrowserTreeNode, names: string[]) => {
      setContextMenu(null);
      try {
        const ddls = await Promise.all(
          names.map((name) =>
            dbApi.getObjectDdl(
              node.connectionId,
              node.schemaName,
              name,
              'table',
              ...(node.databaseName ? [node.databaseName] : [])
            )
          )
        );
        openQueryTab({
          connectionId: node.connectionId,
          connectionName: node.connectionName || `${names.length} Tables`,
          schemaName: node.schemaName,
          databaseName: node.databaseName,
          driver: node.driver,
          initialQuery: ddls.filter(Boolean).join('\n\n'),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        toast.error(`Failed to load DDL: ${msg}`);
      }
    },
    []
  );

  const handleExportSelectedSql = useCallback(
    (node: BrowserTreeNode, names: string[]) => {
      useModalStore.getState().openTransferModal({
        type: 'exportSql',
        connectionId: node.connectionId,
        tableNames: names,
        ...(node.databaseName ? { databaseName: node.databaseName } : {}),
        schemaName: node.schemaName,
      });
      setContextMenu(null);
    },
    []
  );

  const handleCloseContextMenu = useCallback(() => setContextMenu(null), []);

  const handleRetryNode = useCallback(
    (node: BrowserTreeNode) => {
      if (node.retryTarget === 'columns') {
        void handleLoadTableColumns(node, true);
        return;
      }
      if (node.retryTarget === 'database' && node.databaseName) {
        void fetchDatabaseSchema(node.connectionId, node.databaseName);
        return;
      }
      handleRefresh(node.connectionId);
    },
    [handleLoadTableColumns, fetchDatabaseSchema, handleRefresh]
  );

  const handleCollapseAll = useCallback(() => {
    treeRef.current?.closeAll();
    setTreeOpenState({});
  }, [setTreeOpenState]);

  const handleSearchMatch = useCallback(
    (node: { data: BrowserTreeNode }, term: string) => matchTreeNode(node.data, term),
    []
  );

  const handleActivateNode = useCallback(
    (node: NodeApi<BrowserTreeNode>) => {
      const data = node.data;
      if (data.nodeType === 'table' || data.nodeType === 'view' || data.nodeType === 'materialized_view') {
        handleOpenTable(data);
        return;
      }
      if (data.nodeType === 'column') {
        handleInsertColumnToEditor(data.name);
        return;
      }
      if (data.nodeType === 'folder' && (data.name.startsWith('Tables') || data.id.includes('folder-tables'))) {
        handleOpenTableList(data);
        return;
      }
      if (data.nodeType === 'connection' && !data.isConnected) {
        void handleConnect(data.connectionId);
        return;
      }
      if (!node.isLeaf) {
        node.toggle();
      }
    },
    [handleOpenTable, handleInsertColumnToEditor, handleOpenTableList, handleConnect]
  );

  const trimmedSearch = deferredSearchTerm.trim();
  const matchCount = useMemo(
    () => (trimmedSearch ? countMatchingNodes(treeData, trimmedSearch) : null),
    [treeData, trimmedSearch]
  );
  const showEmptySearchState =
    (Boolean(trimmedSearch) && matchCount === 0) ||
    (objectTypeFilter !== 'all' && treeData.length === 0);

  const objectBrowserContextValue = useMemo(
    () => ({
      onContextMenuNode: handleContextMenuNode,
      onRefreshConnection: handleRefresh,
      onConnectConnection: handleConnect,
      onOpenTable: handleOpenTable,
      onOpenTableList: handleOpenTableList,
      onNewQuery: handleNewQuery,
      onEditConnection: handleEditConnection,
      onDeleteConnection: handleDeleteConnection,
      onDisconnectConnection: handleDisconnect,
      onLoadTableColumns: handleLoadTableColumns,
      onInsertColumnToEditor: handleInsertColumnToEditor,
      onCloseContextMenu: handleCloseContextMenu,
      onRetryNode: handleRetryNode,
      searchTerm: deferredSearchTerm,
      activeConnectionId: activeTab?.connectionId,
      activeTableName: activeTab?.tableName,
      activeSchemaName: activeTab?.schemaName,
      theme: _theme,
    }),
    [
      handleContextMenuNode,
      handleRefresh,
      handleConnect,
      handleOpenTable,
      handleOpenTableList,
      handleNewQuery,
      handleEditConnection,
      handleDeleteConnection,
      handleDisconnect,
      handleLoadTableColumns,
      handleInsertColumnToEditor,
      handleCloseContextMenu,
      handleRetryNode,
      deferredSearchTerm,
      activeTab?.connectionId,
      activeTab?.tableName,
      activeTab?.schemaName,
      _theme,
    ]
  );

  return (
    <div className="flex flex-col h-full w-full bg-sidebar text-text select-none transition-colors">
      <ObjectBrowserToolbar
        theme={_theme}
        onNewConnection={onNewConnection}
        onNewFolder={() => handleOpenFolderModal('create')}
        onCollapseAll={handleCollapseAll}
        onRefreshAll={() => void handleRefreshAll()}
        searchTerm={searchTerm}
        onSearchTermChange={setSearchTerm}
        trimmedSearch={trimmedSearch}
        matchCount={matchCount}
        connectedConnectionCount={connectedConnectionIds.length}
        objectTypeFilter={objectTypeFilter}
        onObjectTypeFilterChange={setObjectTypeFilter}
      />

      {/* Sticky Context Breadcrumb Bar */}
      {shouldShowBreadcrumb && currentActiveConn && (() => {
        const activeCtx = currentActiveConnId
          ? activeContextByConnection[currentActiveConnId]
          : undefined;
        const breadcrumbDb =
          activeCtx?.source === 'explorer'
            ? activeCtx.databaseName || currentActiveConn.database
            : activeTab?.databaseName || activeCtx?.databaseName || currentActiveConn.database;
        const breadcrumbSchema =
          activeCtx?.source === 'explorer'
            ? activeCtx.schemaName
            : activeTab?.schemaName || activeCtx?.schemaName;
        return (
          <ExplorerBreadcrumb
            connectionName={currentActiveConn.name}
            driver={currentActiveConn.driver}
            databaseName={breadcrumbDb}
            schemaName={breadcrumbSchema}
            tableName={activeTab?.tableName}
            onSelectNode={handleSelectBreadcrumbSegment}
            onLocateActive={handleLocateActive}
            theme={_theme}
          />
        );
      })()}

      {/* Tree View Container */}
      <div ref={containerRef} className="relative flex-1 min-h-0 overflow-hidden p-1">
        {(!connections || connections.length === 0) && customFolders.length === 0 ? (
          <div className="p-4 text-center text-xs text-muted flex flex-col items-center space-y-2">
            <span>{t('sidebar.noConnections', 'No database connections configured')}</span>
            {onNewConnection && (
              <button
                type="button"
                onClick={onNewConnection}
                className="px-2.5 py-1 text-xs bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors"
              >
                {t('layout.addConnection', 'Add Connection')}
              </button>
            )}
          </div>
        ) : (
          <ObjectBrowserContext.Provider value={objectBrowserContextValue}>
            <Tree
              ref={treeRef}
              data={treeData}
              width={dimensions.width}
              height={dimensions.height}
              indent={16}
              rowHeight={density === 'comfortable' ? 32 : 24}
              searchTerm={deferredSearchTerm}
              searchMatch={handleSearchMatch}
              openByDefault={false}
              initialOpenState={initialTreeOpenState}
              onActivate={handleActivateNode}
              onToggle={(id) => {
                const isOpen = treeRef.current?.isOpen(id);
                if (typeof isOpen === 'boolean') {
                  setTreeNodeOpen(id, isOpen);
                  if (isOpen) {
                    const nodeData = treeRef.current?.get(id)?.data;
                    if (
                      nodeData?.nodeType === 'database' &&
                      nodeData.isLazy &&
                      nodeData.databaseName
                    ) {
                      void fetchDatabaseSchema(nodeData.connectionId, nodeData.databaseName);
                    } else if (
                      nodeData &&
                      (nodeData.nodeType === 'table' ||
                        nodeData.nodeType === 'view' ||
                        nodeData.nodeType === 'materialized_view')
                    ) {
                      void handleLoadTableColumns(nodeData);
                    }
                  }
                }
              }}
            >
              {ConnectionTreeNode}
            </Tree>
            {showEmptySearchState && (
              <div
                data-testid="sidebar-empty-search"
                className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center text-xs text-muted bg-sidebar/95 z-10 space-y-2"
              >
                <span>{t('sidebar.noMatchingObjects', 'No matching objects')}</span>
                <button
                  type="button"
                  data-testid="sidebar-empty-clear-btn"
                  onClick={() => {
                    setSearchTerm('');
                    setObjectTypeFilter('all');
                  }}
                  className="px-2 py-1 text-[11px] rounded border border-line hover:bg-panel text-text transition-colors"
                >
                  {t('sidebar.clearFilters', 'Clear filters')}
                </button>
              </div>
            )}
          </ObjectBrowserContext.Provider>
        )}
      </div>

      {/* Compact Saved Queries Section */}
      <SavedQueriesSidebarSection
        connections={connections || []}
        connectedConnectionIds={connectedConnectionIds}
        currentActiveConnId={currentActiveConnId}
        currentActiveConn={currentActiveConn}
      />

      {/* Context Menu */}
      {contextMenu && (
        <ObjectBrowserContextMenu
          contextMenu={contextMenu}
          connections={connections || []}
          connectedConnectionIds={connectedConnectionIds}
          allFolderNames={allFolderNames}
          folderMetadata={folderMetadata}
          onClose={handleCloseContextMenu}
          onSetModalTarget={setModalTarget}
          onNewConnection={onNewConnection}
          onConnect={handleConnect}
          onDisconnect={handleDisconnect}
          onEditConnection={handleEditConnection}
          onDuplicateConnection={handleDuplicateConnection}
          onDeleteConnection={handleDeleteConnection}
          onRefresh={handleRefresh}
          onMoveConnection={handleMoveConnection}
          onOpenFolderModalForMove={handleOpenFolderModalForMove}
          onOpenFolderModal={handleOpenFolderModal}
          onDeleteFolder={handleDeleteFolder}
          onOpenTable={handleOpenTable}
          onOpenTableList={handleOpenTableList}
          onEditStructure={handleEditStructure}
          onNewTable={handleNewTable}
          onNewView={handleNewView}
          onNewTrigger={handleNewTrigger}
          onNewProcedure={handleNewProcedure}
          onEditProcedure={handleEditProcedure}
          onRenameTable={handleRenameTable}
          onMaintenanceTable={handleMaintenanceTable}
          onDropTable={handleDropTable}
          onTruncateTable={handleTruncateTable}
          onImportTable={handleImportTable}
          onExportTable={handleExportTable}
          onExportSql={handleExportSql}
          onImportSql={handleImportSql}
          onNewQuery={handleNewQuery}
          onRefreshMaterializedView={handleRefreshMaterializedView}
          onShowViewDdl={handleShowViewDdl}
          onViewObjectDdl={handleViewObjectDdl}
          onCopyName={handleCopyName}
          onCopySelectedNames={handleCopySelectedNames}
          onOpenSelectedTables={handleOpenSelectedTables}
          onEditSelectedStructures={handleEditSelectedStructures}
          onQuerySelectedTables={handleQuerySelectedTables}
          onViewSelectedDdl={handleViewSelectedDdl}
          onExportSelectedSql={handleExportSelectedSql}
          getTargetColumns={getTargetColumns}
          onCopyColumnNames={handleCopyColumnNames}
          onCopyColumnNamesAndTypes={handleCopyColumnNamesAndTypes}
        />
      )}

      {/* Modals */}
      <ObjectBrowserModalHost
        modalTarget={modalTarget}
        onCloseModal={handleCloseModalTarget}
        folderModal={folderModal}
        onCloseFolderModal={handleCloseFolderModal}
        folderMetadata={folderMetadata}
        allFolderNames={allFolderNames}
        onFolderModalSubmit={handleFolderModalSubmit}
        onRefreshSchema={fetchSchema}
      />
    </div>
  );
});
