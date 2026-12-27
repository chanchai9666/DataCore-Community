import React, { createContext, useContext, useRef } from 'react';
import type { NodeRendererProps } from 'react-arborist';
import { useTranslation } from 'react-i18next';
import {
  Database,
  Folder,
  Table as TableIcon,
  Eye,
  ChevronRight,
  RefreshCw,
  Plus,
  Play,
  AlertCircle,
  Loader2,
  Wrench,
  Key,
  Link2,
  Columns3,
  ListOrdered,
  Tag,
  Zap,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { openTableTab, openQueryTab, openTableListTab } from './tabHelpers';
import { DbBadge } from './DbBadge';
import { formatServerVersionBadge, getDegradationNotes } from '../../utils/serverProfile';
import type { AppTheme } from '../../types/theme';
import type { ServerProfile } from '../../types/db';

const SKETCH_TABLE_HEADER_COLORS = ['#b8dcb8', '#eed49f', '#a8cbe8', '#d6c8eb'] as const;
const SKETCH_FOLDER_COLORS = ['#f2c49b', '#b8dcb8', '#d6c8eb', '#a8cbe8', '#f2b8c6'] as const;

const SketchFolderIcon: React.FC<{ name: string; color?: string; testId?: string }> = ({
  name,
  color,
  testId,
}) => {
  const hash = name.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const fillColor = color || SKETCH_FOLDER_COLORS[hash % SKETCH_FOLDER_COLORS.length];
  return (
    <svg
      viewBox="0 0 16 16"
      className="w-4 h-4 shrink-0"
      fill="none"
      aria-hidden="true"
      data-testid={testId}
    >
      <path
        d="M1.5 4.2A1.2 1.2 0 0 1 2.7 3h3.4l1.2 1.4h6a1.2 1.2 0 0 1 1.2 1.2v6.7a1.2 1.2 0 0 1-1.2 1.2H2.7a1.2 1.2 0 0 1-1.2-1.2V4.2Z"
        fill={fillColor}
        stroke="#2c2a26"
        strokeWidth="1.3"
      />
    </svg>
  );
};

export const SketchTableIcon: React.FC<{ name: string; testId?: string }> = React.memo(({ name, testId }) => {
  const hash = name.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const headerColor = SKETCH_TABLE_HEADER_COLORS[hash % SKETCH_TABLE_HEADER_COLORS.length];
  return (
    <svg
      viewBox="0 0 16 16"
      className="w-4 h-4 shrink-0"
      fill="none"
      aria-hidden="true"
      data-testid={testId}
    >
      <rect x="1.5" y="2" width="13" height="12" rx="2" fill="#faf6ef" stroke="#2c2a26" strokeWidth="1.4" />
      <path d="M1.5 4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v2h-13V4Z" fill={headerColor} stroke="#2c2a26" strokeWidth="1.4" />
      <line x1="8" y1="6" x2="8" y2="14" stroke="#2c2a26" strokeWidth="1.2" />
      <line x1="1.5" y1="10" x2="14.5" y2="10" stroke="#2c2a26" strokeWidth="1.2" />
    </svg>
  );
});

export type BrowserNodeType =
  | 'connection'
  | 'connection-folder'
  | 'database'
  | 'schema'
  | 'folder'
  | 'table'
  | 'view'
  | 'materialized_view'
  | 'column'
  | 'index'
  | 'foreign_key'
  | 'foreignkey'
  | 'trigger'
  | 'function'
  | 'procedure'
  | 'sequence'
  | 'custom_type'
  | 'error'
  | 'loading'
  | 'empty';

export interface BrowserTreeNode {
  id: string;
  name: string;
  nodeType: BrowserNodeType;
  connectionId: string;
  connectionName?: string;
  databaseName?: string;
  schemaName?: string;
  tableName?: string;
  identityArgs?: string;
  dataType?: string;
  isPrimaryKey?: boolean;
  isForeignKey?: boolean;
  isNullable?: boolean;
  driver?: string;
  children?: BrowserTreeNode[];
  errorMessage?: string;
  retryTarget?: 'connection' | 'database' | 'columns';
  serverProfile?: ServerProfile;
  isLoading?: boolean;
  isLazy?: boolean;
  isConnected?: boolean;
  isDisconnected?: boolean;
  folderColor?: string;
  isConnectionFolder?: boolean;
  readOnly?: boolean;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export function getConnectionStatus(data: BrowserTreeNode): ConnectionStatus {
  if (data.isLoading) {
    return 'connecting';
  }
  if (data.errorMessage) {
    return 'error';
  }
  if (data.isConnected) {
    return 'connected';
  }
  return 'disconnected';
}

export interface ObjectBrowserContextType {
  onContextMenuNode?: (e: React.MouseEvent, node: BrowserTreeNode) => void;
  onRefreshConnection?: (connectionId: string) => void;
  onConnectConnection?: (connectionId: string) => void;
  onOpenTable?: (node: BrowserTreeNode) => void;
  onOpenTableList?: (node: BrowserTreeNode) => void;
  onNewQuery?: (node: BrowserTreeNode) => void;
  onEditConnection?: (connectionId: string) => void;
  onDeleteConnection?: (connectionId: string) => void;
  onDisconnectConnection?: (connectionId: string) => void;
  onLoadTableColumns?: (node: BrowserTreeNode) => void;
  onInsertColumnToEditor?: (colName: string) => void;
  onCloseContextMenu?: () => void;
  onRetryNode?: (node: BrowserTreeNode) => void;
  searchTerm?: string;
  activeConnectionId?: string | null;
  activeTableName?: string | null;
  activeSchemaName?: string | null;
  theme?: AppTheme;
}

export const ObjectBrowserContext = createContext<ObjectBrowserContextType>({});

const HighlightText: React.FC<{ text: string; query?: string }> = ({ text, query }) => {
  const trimmed = query?.trim();
  if (!trimmed) {
    return <>{text}</>;
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const matchIdx = lowerText.indexOf(lowerQuery);
  if (matchIdx === -1) {
    return <>{text}</>;
  }
  const before = text.slice(0, matchIdx);
  const match = text.slice(matchIdx, matchIdx + trimmed.length);
  const after = text.slice(matchIdx + trimmed.length);
  return (
    <>
      {before}
      <mark
        data-testid="search-highlight"
        className="bg-amber-300/60 dark:bg-amber-500/40 text-inherit rounded-sm px-0.5"
      >
        {match}
      </mark>
      {after}
    </>
  );
};

export const ConnectionTreeNode: React.FC<NodeRendererProps<BrowserTreeNode>> = React.memo(({
  node,
  style,
  dragHandle,
}) => {
  const { t } = useTranslation();
  const context = useContext(ObjectBrowserContext);
  const lastContextMenuAtRef = useRef<number>(0);
  const data = node.data;
  const isLeaf = node.isLeaf;
  const isTableOrView =
    data.nodeType === 'table' ||
    data.nodeType === 'view' ||
    data.nodeType === 'materialized_view';
  const isTablesFolder =
    data.nodeType === 'folder' &&
    (data.name.startsWith('Tables') || data.id.includes('folder-tables'));

  // Special node rendering: error state (connection, lazy database, or columns)
  if (data.nodeType === 'error') {
    const showEditConnection = !data.retryTarget || data.retryTarget === 'connection';
    const retryTitle =
      data.retryTarget === 'columns'
        ? t('sidebar.retryColumns', 'Retry Loading Columns')
        : data.retryTarget === 'database'
        ? t('sidebar.retryDatabase', 'Retry Loading Database')
        : t('sidebar.retrySchema', 'Retry Loading Schema');

    return (
      <div
        style={style}
        className="flex items-center space-x-1.5 px-2 py-0.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border-l-2 border-red-500 rounded my-0.5 select-none"
        title={data.errorMessage || data.name}
      >
        <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-500" />
        <span className="truncate flex-1 text-[11px] text-red-700 dark:text-red-300 font-mono">
          {data.name}
        </span>
        {showEditConnection && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              context.onEditConnection?.(data.connectionId);
            }}
            className="px-1.5 py-0.5 text-[10px] bg-red-100 dark:bg-red-900/60 hover:bg-red-200 dark:hover:bg-red-800 text-red-800 dark:text-red-200 rounded font-medium flex items-center space-x-1 shrink-0"
            title="Edit Connection Settings"
          >
            <Wrench className="w-2.5 h-2.5" />
            <span>Edit</span>
          </button>
        )}
        <button
          type="button"
          data-testid="btn-retry-node"
          onClick={(e) => {
            e.stopPropagation();
            if (context.onRetryNode) {
              context.onRetryNode(data);
            } else {
              context.onRefreshConnection?.(data.connectionId);
            }
          }}
          className="px-1.5 py-0.5 hover:bg-red-100 dark:hover:bg-red-800/50 text-red-700 dark:text-red-300 rounded shrink-0 inline-flex items-center space-x-1 text-[10px] font-medium"
          title={retryTitle}
        >
          <RefreshCw className="w-3 h-3" />
          {!showEditConnection && <span>{t('sidebar.retry', 'Retry')}</span>}
        </button>
      </div>
    );
  }

  // Special node rendering: loading state
  if (data.nodeType === 'loading') {
    return (
      <div
        style={style}
        className="flex items-center space-x-1.5 px-4 py-0.5 text-xs text-blue-400 select-none animate-pulse"
      >
        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
        <span className="text-[11px] italic">{data.name || t('sidebar.loadingSchema', 'Loading schema...')}</span>
      </div>
    );
  }

  // Special node rendering: empty schema/database
  if (data.nodeType === 'empty') {
    return (
      <div
        style={style}
        className="flex items-center px-4 py-0.5 text-[11px] text-gray-500 italic select-none"
      >
        <span>{data.name || '(No tables or views found)'}</span>
      </div>
    );
  }

  const isConnection = data.nodeType === 'connection';
  const connectionStatus = isConnection ? getConnectionStatus(data) : null;
  const showArrow = isConnection ? connectionStatus === 'connected' : (isTableOrView ? true : !isLeaf);

  const getNodeIcon = () => {
    switch (data.nodeType) {
      case 'connection': {
        const status = getConnectionStatus(data);
        const iconColor =
          status === 'connected'
            ? 'text-emerald-500'
            : status === 'connecting'
            ? 'text-amber-500 animate-pulse'
            : status === 'error'
            ? 'text-red-500'
            : 'text-gray-400';

        return (
          <Database
            className={`w-4 h-4 shrink-0 ${iconColor}`}
            data-testid="icon-connection"
            data-status={status}
          />
        );
      }
      case 'database':
        return <Database className="w-4 h-4 text-amber-400 shrink-0" data-testid="icon-database" />;
      case 'schema':
        return context.theme === 'warm-paper' ? (
          <SketchFolderIcon name={data.name} color="#d6c8eb" testId="icon-folder" />
        ) : (
          <Folder className="w-4 h-4 text-yellow-500 shrink-0" data-testid="icon-folder" />
        );
      case 'connection-folder':
      case 'folder': {
        if (context.theme === 'warm-paper') {
          if (data.name.startsWith('Tables')) {
            return <SketchTableIcon name="tables" testId="icon-folder" />;
          }
          return <SketchFolderIcon name={data.name} color={data.folderColor} testId="icon-folder" />;
        }
        if (data.folderColor) {
          return (
            <Folder
              className="w-4 h-4 shrink-0"
              style={{ color: data.folderColor }}
              data-testid="icon-folder"
            />
          );
        }
        if (data.name.startsWith('Tables')) {
          return <TableIcon className="w-4 h-4 text-emerald-400 shrink-0" data-testid="icon-folder" />;
        }
        if (data.name.startsWith('Views')) {
          return <Eye className="w-4 h-4 text-purple-400 shrink-0" data-testid="icon-folder" />;
        }
        if (data.name.startsWith('Functions')) {
          return <Wrench className="w-4 h-4 text-indigo-400 shrink-0" data-testid="icon-folder" />;
        }
        if (data.name.startsWith('Triggers')) {
          return <Zap className="w-4 h-4 text-orange-400 shrink-0" data-testid="icon-folder" />;
        }
        if (data.name.startsWith('Sequences')) {
          return <ListOrdered className="w-4 h-4 text-teal-400 shrink-0" data-testid="icon-folder" />;
        }
        if (data.name.startsWith('Custom Types') || data.name.startsWith('Types')) {
          return <Tag className="w-4 h-4 text-violet-400 shrink-0" data-testid="icon-folder" />;
        }
        if (data.name.startsWith('System')) {
          return <Folder className="w-4 h-4 text-gray-400 shrink-0" data-testid="icon-folder" />;
        }
        return <Folder className="w-4 h-4 text-yellow-500 shrink-0" data-testid="icon-folder" />;
      }
      case 'table':
        return context.theme === 'warm-paper' ? (
          <SketchTableIcon name={data.name} testId="icon-table" />
        ) : (
          <TableIcon className="w-4 h-4 text-emerald-400 shrink-0" data-testid="icon-table" />
        );
      case 'view':
      case 'materialized_view':
        return <Eye className="w-4 h-4 text-purple-400 shrink-0" data-testid="icon-view" />;
      case 'column': {
        if (data.isPrimaryKey) {
          return (
            <span title="Primary Key" className="inline-flex">
              <Key className="w-3.5 h-3.5 text-amber-400 shrink-0" data-testid="icon-pk" />
            </span>
          );
        }
        if (data.isForeignKey) {
          return (
            <span title="Foreign Key" className="inline-flex">
              <Link2 className="w-3.5 h-3.5 text-blue-400 shrink-0" data-testid="icon-fk" />
            </span>
          );
        }
        return <Columns3 className="w-3.5 h-3.5 text-slate-400 shrink-0" data-testid="icon-column" />;
      }
      case 'index':
        return <Key className="w-3.5 h-3.5 text-cyan-400 shrink-0" data-testid="icon-index" />;
      case 'foreign_key':
        return <Link2 className="w-3.5 h-3.5 text-blue-400 shrink-0" data-testid="icon-fk" />;
      case 'trigger':
        return <Zap className="w-3.5 h-3.5 text-orange-400 shrink-0" data-testid="icon-trigger" />;
      case 'function':
      case 'procedure':
        return <Wrench className="w-3.5 h-3.5 text-indigo-400 shrink-0" data-testid="icon-function" />;
      case 'sequence':
        return <ListOrdered className="w-3.5 h-3.5 text-teal-400 shrink-0" data-testid="icon-sequence" />;
      case 'custom_type':
        return <Tag className="w-3.5 h-3.5 text-violet-400 shrink-0" data-testid="icon-customtype" />;
      default:
        return <Folder className="w-4 h-4 text-gray-400 shrink-0" />;
    }
  };

  const handleOpenTableTab = () => {
    if (context.onOpenTable) {
      context.onOpenTable(data);
    } else {
      openTableTab({
        connectionId: data.connectionId,
        tableName: data.tableName || data.name,
        schemaName: data.schemaName,
        databaseName: data.databaseName,
      });
    }
  };

  const handleOpenTableListTab = () => {
    if (context.onOpenTableList) {
      context.onOpenTableList(data);
    } else {
      openTableListTab({
        connectionId: data.connectionId,
        schemaName: data.schemaName,
        databaseName: data.databaseName,
      });
    }
  };

  const handleNewQueryTab = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (context.onNewQuery) {
      context.onNewQuery(data);
    } else {
      openQueryTab({
        connectionId: data.connectionId,
        connectionName: data.connectionName || data.name,
        schemaName: data.schemaName,
        databaseName: data.databaseName,
        tableName: isTableOrView ? data.tableName || data.name : undefined,
        driver: data.driver,
      });
    }
  };

  const syncExplorerContext = () => {
    if (!data.connectionId) return;
    const isConnected = useConnectionStore
      .getState()
      .connectedConnectionIds.includes(data.connectionId);
    if (isConnected) {
      useConnectionStore.getState().setActiveConnection(data.connectionId);
    }

    const driver = (data.driver || '').toLowerCase();
    const isMysqlLike = driver === 'mysql' || driver === 'mariadb';
    const resolvedDb =
      data.databaseName || (data.nodeType === 'database' ? data.name : undefined);
    const resolvedSchema =
      data.schemaName ||
      (data.nodeType === 'schema' ? data.name : isMysqlLike ? resolvedDb : undefined);

    if (resolvedDb || resolvedSchema) {
      useSchemaStore.getState().setActiveDbContext(data.connectionId, {
        ...(resolvedDb ? { databaseName: resolvedDb } : {}),
        ...(resolvedSchema ? { schemaName: resolvedSchema } : {}),
        source: 'explorer',
      });
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.button !== 0 || Date.now() - lastContextMenuAtRef.current < 150) {
      return;
    }
    context.onCloseContextMenu?.();

    const hasSelectionModifier = e.metaKey || e.ctrlKey || e.shiftKey;
    if (e.metaKey || e.ctrlKey) {
      if (node.isSelected) {
        node.deselect();
      } else {
        node.selectMulti();
      }
    } else if (e.shiftKey) {
      node.selectContiguous();
    } else {
      node.select();
    }

    if (hasSelectionModifier) {
      return;
    }

    syncExplorerContext();

    if (data.nodeType === 'connection') {
      useConnectionStore.getState().setActiveConnection(data.connectionId);
      const status = getConnectionStatus(data);
      if (status === 'connected') {
        node.toggle();
      }
    } else if (isTableOrView) {
      // Do nothing to toggle: clicking table or view row only selects it.
      // Columns are expanded via the dedicated Show Columns button or chevron arrow.
    } else if (!isLeaf && data.nodeType !== 'column') {
      node.toggle();
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (data.nodeType === 'column') {
      context.onInsertColumnToEditor?.(data.name);
    } else if (isTableOrView) {
      handleOpenTableTab();
    } else if (isTablesFolder) {
      handleOpenTableListTab();
    } else if (data.nodeType === 'connection') {
      useConnectionStore.getState().setActiveConnection(data.connectionId);
      const status = getConnectionStatus(data);
      if (status !== 'connected' && context.onConnectConnection) {
        context.onConnectConnection(data.connectionId);
      } else if (status === 'connected') {
        node.toggle();
      }
    } else if (!isLeaf) {
      node.toggle();
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    lastContextMenuAtRef.current = Date.now();
    if (!node.isSelected) {
      node.select();
    }
    syncExplorerContext();
    if (context.onContextMenuNode) {
      context.onContextMenuNode(e, data);
    }
  };

  const isTargetActiveTable =
    (data.nodeType === 'table' || data.nodeType === 'view') &&
    context.activeConnectionId === data.connectionId &&
    Boolean(context.activeTableName) &&
    (data.tableName === context.activeTableName || data.name === context.activeTableName) &&
    (!context.activeSchemaName || !data.schemaName || data.schemaName === context.activeSchemaName);

  const isTargetActiveConnection =
    data.nodeType === 'connection' &&
    Boolean(context.activeConnectionId) &&
    context.activeConnectionId === data.connectionId;

  return (
    <div
      style={style}
      className="relative w-full flex items-center pr-1 overflow-visible"
      onContextMenu={handleContextMenu}
    >
      {/* Indent Guides */}
      {node.level > 0 &&
        Array.from({ length: node.level }, (_, idx) => (
          <span
            key={idx}
            aria-hidden="true"
            data-testid="tree-indent-guide"
            style={{ left: `${idx * 16 + 10}px` }}
            className={`pointer-events-none absolute top-0 bottom-0 w-px ${
              context.theme === 'warm-paper' ? 'bg-[#d5ccb9]' : 'bg-line/60'
            }`}
          />
        ))}
      <div
        ref={dragHandle}
        draggable={data.nodeType === 'column'}
        onDragStart={(e) => {
          if (data.nodeType === 'column') {
            const selectedColumnNodes = (node.tree?.selectedNodes || []).filter(
              (n) => n.data.nodeType === 'column'
            );
            const dragText =
              selectedColumnNodes.length > 1 && node.isSelected
                ? selectedColumnNodes.map((n) => n.data.name).join(', ')
                : data.name;
            e.dataTransfer.setData('text/plain', dragText);
            e.dataTransfer.setData('application/datacore-column', dragText);
          }
        }}
        className={`group flex items-center h-6 mx-1 px-2 w-full cursor-pointer select-none text-xs transition-colors ${
          context.theme === 'warm-paper'
            ? isTargetActiveTable
              ? 'rounded bg-[#c8e4b8] text-[#1f1e1b] border border-[#2c2a26] font-semibold'
              : node.isSelected
              ? 'rounded bg-[#dcebd2] text-[#1f1e1b] font-medium'
              : 'rounded text-[#1f1e1b] hover:bg-[#ede6d8]'
            : isTargetActiveTable
            ? 'rounded-md bg-blue-600/20 text-blue-900 dark:text-blue-100 border border-blue-500 ring-1 ring-blue-500/30 font-semibold shadow-sm'
            : node.isSelected
            ? 'rounded-md bg-blue-600/20 text-blue-800 dark:bg-blue-600/30 dark:text-white font-medium'
            : 'rounded-md text-gray-700 dark:text-gray-200 hover:bg-gray-200/70 dark:hover:bg-gray-800'
        } ${
          isTargetActiveConnection
            ? context.theme === 'warm-paper'
              ? 'rounded bg-[#dcebd2] text-[#1f1e1b] font-bold border border-[#2c2a26]'
              : 'bg-blue-500/15 dark:bg-blue-600/25 text-blue-900 dark:text-blue-100 font-bold border border-blue-500/50 dark:border-blue-400/50 shadow-sm'
            : ''
        }`}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        data-testid={`tree-node-${data.name}`}
        data-active-table={isTargetActiveTable ? 'true' : undefined}
      >
        {/* Expander Arrow */}
        {showArrow ? (
          <button
            type="button"
            aria-expanded={node.isOpen}
            aria-label={node.isOpen ? t('sidebar.collapseNode', 'Collapse') : t('sidebar.expandNode', 'Expand')}
            className="w-4 h-4 flex items-center justify-center shrink-0 mr-0.5 text-muted hover:text-text rounded focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            onClick={(e) => {
              e.stopPropagation();
              if (data.nodeType === 'connection') {
                const status = getConnectionStatus(data);
                if (status !== 'connected' && context.onConnectConnection) {
                  context.onConnectConnection(data.connectionId);
                  return;
                }
              }
              if (isTableOrView && !node.isOpen && context.onLoadTableColumns) {
                context.onLoadTableColumns(data);
              }
              node.toggle();
            }}
          >
            <ChevronRight
              className={`w-3.5 h-3.5 transition-transform duration-150 ${
                node.isOpen ? 'rotate-90' : ''
              }`}
              data-testid={node.isOpen ? 'chevron-down' : 'chevron-right'}
            />
          </button>
        ) : (
          <span className="w-4 h-4 flex items-center justify-center shrink-0 mr-0.5" aria-hidden="true">
            <span className="w-3.5" data-testid="arrow-spacer" />
          </span>
        )}

        {/* Node Icon */}
        <span className="mr-1.5 flex items-center">{getNodeIcon()}</span>

        {/* Node Name */}
        <span className={`truncate flex-1 ${data.nodeType === 'column' ? 'font-mono text-[11px]' : ''}`} title={data.name}>
          <HighlightText text={data.name} query={context.searchTerm} />
        </span>

        {/* Active Indicator Symbol for Table/View or Connection */}
        {isTargetActiveTable && context.theme !== 'warm-paper' && (
          <span
            className="ml-auto mr-1.5 flex h-2 w-2 shrink-0 rounded-full bg-emerald-500"
            title="Active tab"
            data-testid="indicator-active-table"
          />
        )}

        {isTargetActiveConnection && Boolean(data.isConnected) && (
          <span
            className="ml-auto mr-2.5 flex h-2 w-2 shrink-0 rounded-full bg-emerald-500"
            title="Active connection"
            data-testid="indicator-active-connection"
          />
        )}

      {/* Column Data Type & PK/FK Badges */}
      {data.nodeType === 'column' && (
        <div className="flex items-center space-x-1 ml-1.5 shrink-0 select-none">
          {data.isPrimaryKey && (
            <span
              className="text-[10px] px-1 py-0.5 bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 rounded font-semibold border border-amber-300 dark:border-amber-500/30"
              title="Primary Key"
              data-testid="badge-pk"
            >
              PK
            </span>
          )}
          {data.isForeignKey && (
            <span
              className="text-[10px] px-1 py-0.5 bg-blue-100 dark:bg-blue-500/20 text-blue-800 dark:text-blue-300 rounded font-semibold border border-blue-300 dark:border-blue-500/30"
              title="Foreign Key"
              data-testid="badge-fk"
            >
              FK
            </span>
          )}
          {data.dataType && (
            <span className="text-[10px] text-gray-500 dark:text-gray-400 font-mono" data-testid="column-datatype">
              {data.dataType}
            </span>
          )}
        </div>
      )}

      {/* Status Badges & DB Type for Connection Nodes */}
      {data.nodeType === 'connection' && (
        <div className="flex items-center space-x-1 mr-1 shrink-0">
          <DbBadge driver={data.driver} />
          {(() => {
            const profile = data.isConnected ? data.serverProfile : undefined;
            if (!profile || (!profile.version.isLegacy && !profile.version.probeFailed)) {
              return null;
            }
            const label = formatServerVersionBadge(profile, t);
            const notes = getDegradationNotes(profile, t);
            return (
              <span
                data-testid="badge-server-legacy"
                title={notes.length > 0 ? `${label}\n${notes.join('\n')}` : label}
                className="inline-flex items-center justify-center h-[18px] px-1.5 text-[10px] font-semibold leading-none rounded bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/40"
              >
                {profile.version.probeFailed
                  ? t('compat.unknownShort', 'UNKNOWN')
                  : t('compat.legacyShort', 'LEGACY')}
              </span>
            );
          })()}
          {data.readOnly ? (
            <span
              data-testid="badge-readonly"
              title="Read-Only Mode"
              className="inline-flex items-center justify-center h-[18px] px-1.5 text-[10px] font-bold leading-none rounded bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/40"
            >
              RO
            </span>
          ) : null}
          {data.isLoading && (
            <span title={t('sidebar.connecting', 'Connecting...')}>
              <Loader2 className="w-3 h-3 text-amber-500 animate-spin" data-testid="spinner-connecting" />
            </span>
          )}
          {data.errorMessage && !data.isLoading && (
            <span title={t('sidebar.connectionError', 'Connection error: {{error}}', { error: data.errorMessage })}>
              <AlertCircle className="w-3.5 h-3.5 text-red-500" data-testid="icon-connection-error" />
            </span>
          )}
        </div>
      )}

      {/* Hover Action Buttons */}
      <div className="hidden group-hover:flex group-focus-within:flex items-center space-x-1 shrink-0 ml-1">
        {data.nodeType === 'connection' && (
          <>
            <button
              type="button"
              title={t('sidebar.newQuery', 'New Query')}
              aria-label={t('sidebar.newQuery', 'New Query')}
              className="p-0.5 text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
              onClick={handleNewQueryTab}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title={t('sidebar.refreshSchema', 'Refresh Schema')}
              aria-label={t('sidebar.refreshSchema', 'Refresh Schema')}
              className="p-0.5 text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                context.onRefreshConnection?.(data.connectionId);
              }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        {isTableOrView && (
          <>
            <button
              type="button"
              title={t('sidebar.showColumns', 'Show Columns')}
              aria-label={t('sidebar.showColumns', 'Show Columns')}
              data-testid="btn-toggle-columns"
              className="p-0.5 text-blue-500 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                if (!node.isOpen && context.onLoadTableColumns) {
                  context.onLoadTableColumns(data);
                }
                node.toggle();
              }}
            >
              <Columns3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Query Table"
              aria-label={t('sidebar.queryTable', 'Query Table')}
              className="p-0.5 text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
              onClick={handleNewQueryTab}
            >
              <Play className="w-3 h-3 text-emerald-500 dark:text-emerald-400" />
            </button>
          </>
        )}
      </div>
    </div>
  </div>
);
});
