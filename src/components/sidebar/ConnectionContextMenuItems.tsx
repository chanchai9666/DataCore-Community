import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  Copy,
  Database,
  Download,
  Edit,
  FileCode,
  Folder,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  Unplug,
  Upload,
} from 'lucide-react';
import type { BrowserTreeNode } from './ConnectionTreeNode';
import { supportsCreateDatabase } from './useObjectBrowserTree';
import type { BrowserModalTarget } from './ObjectBrowserModalHost';

interface ConnectionContextMenuItemsProps {
  node: BrowserTreeNode;
  connectedConnectionIds: string[];
  allFolderNames: string[];
  folderMetadata: Record<string, { color?: string }>;
  onClose: () => void;
  onSetModalTarget: (target: BrowserModalTarget) => void;
  onNewConnection?: () => void;
  onConnect: (connectionId: string) => void;
  onDisconnect: (connectionId: string) => void;
  onEditConnection: (connectionId: string) => void;
  onDuplicateConnection: (connectionId: string) => void;
  onDeleteConnection: (connectionId: string) => void;
  onRefresh: (connectionId: string) => void;
  onMoveConnection: (connectionId: string, folderName?: string) => void;
  onOpenFolderModalForMove: (connectionId: string) => void;
  onOpenFolderModal: (mode: 'create' | 'rename' | 'color', folderName?: string) => void;
  onDeleteFolder: (folderName: string) => void;
  onExportSql: (node: BrowserTreeNode) => void;
  onImportSql: (node: BrowserTreeNode) => void;
  onNewQuery: (node: BrowserTreeNode) => void;
}

export const ConnectionContextMenuItems: React.FC<ConnectionContextMenuItemsProps> = ({
  node,
  connectedConnectionIds,
  allFolderNames,
  folderMetadata,
  onClose,
  onSetModalTarget,
  onNewConnection,
  onConnect,
  onDisconnect,
  onEditConnection,
  onDuplicateConnection,
  onDeleteConnection,
  onRefresh,
  onMoveConnection,
  onOpenFolderModalForMove,
  onOpenFolderModal,
  onDeleteFolder,
  onExportSql,
  onImportSql,
  onNewQuery,
}) => {
  const { t } = useTranslation();

  if (node.nodeType === 'connection') {
    return (
      <>
        {!connectedConnectionIds.includes(node.connectionId) ? (
          <button
            type="button"
            data-testid="connect-connection-btn"
            className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-emerald-600 dark:text-emerald-400 font-medium"
            onClick={() => onConnect(node.connectionId)}
          >
            <Plug className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{t('sidebar.contextMenu.connect', 'Connect')}</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="disconnect-connection-btn"
            className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-orange-600 dark:text-orange-400"
            onClick={() => onDisconnect(node.connectionId)}
          >
            <Unplug className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
            <span>{t('sidebar.contextMenu.disconnect', 'Disconnect')}</span>
          </button>
        )}

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onEditConnection(node.connectionId)}
        >
          <Edit className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
          <span>{t('sidebar.contextMenu.editConnection', 'Edit Connection')}</span>
        </button>

        <button
          type="button"
          data-testid="duplicate-connection-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onDuplicateConnection(node.connectionId)}
        >
          <Copy className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          <span>{t('sidebar.contextMenu.duplicateConnection', 'Duplicate Connection')}</span>
        </button>

        {supportsCreateDatabase(node.driver) && (
          <button
            type="button"
            data-testid="new-database-btn"
            className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-emerald-600 dark:text-emerald-400 font-medium"
            onClick={() => {
              onSetModalTarget({
                kind: 'createDatabase',
                connectionId: node.connectionId,
                connectionName: node.connectionName,
                driver: node.driver,
              });
              onClose();
            }}
          >
            <Database className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
            <span>{t('sidebar.contextMenu.newDatabase', 'New Database...')}</span>
          </button>
        )}

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onNewQuery(node)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          <span>{t('sidebar.contextMenu.newQuery', 'New Query')}</span>
        </button>

        <button
          type="button"
          data-testid="schema-run-sql-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onImportSql(node)}
        >
          <Upload className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          <span>{t('sidebar.contextMenu.runSqlScript', 'Run SQL Script...')}</span>
        </button>

        <button
          type="button"
          data-testid="schema-export-sql-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onExportSql(node)}
        >
          <Download className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
          <span>{t('sidebar.contextMenu.exportSqlDump', 'Export as SQL Dump...')}</span>
        </button>

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onRefresh(node.connectionId)}
        >
          <RefreshCw className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          <span>{t('sidebar.refreshSchema', 'Refresh Schema')}</span>
        </button>

        <div className="relative group/folder">
          <button
            type="button"
            data-testid="connection-move-folder-btn"
            className="w-full text-left px-3 py-1.5 flex items-center justify-between hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          >
            <div className="flex items-center space-x-2">
              <Folder className="w-3.5 h-3.5 text-yellow-500" />
              <span>{t('sidebar.contextMenu.moveToFolder', 'Move to Folder')}</span>
            </div>
            <ChevronRight className="w-3 h-3 text-gray-400" />
          </button>
          <div className="hidden group-hover/folder:block absolute left-full top-0 ml-0.5 w-44 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded shadow-xl py-1 z-50">
            <button
              type="button"
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 flex items-center gap-1.5"
              onClick={() => onMoveConnection(node.connectionId, undefined)}
            >
              <span>{t('sidebar.contextMenu.noneRoot', 'None (Root)')}</span>
            </button>
            {allFolderNames.map((folder) => (
              <button
                key={folder}
                type="button"
                className="w-full text-left px-3 py-1.5 text-xs hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center gap-1.5 truncate"
                onClick={() => onMoveConnection(node.connectionId, folder)}
              >
                <Folder
                  style={{ color: folderMetadata[folder]?.color || '#eab308' }}
                  className="w-3.5 h-3.5 shrink-0"
                />
                <span className="truncate">{folder}</span>
              </button>
            ))}
            <div className="border-t border-gray-200 dark:border-gray-700 my-1" />
            <button
              type="button"
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-blue-600 text-blue-600 dark:text-blue-300 hover:text-white flex items-center gap-1.5"
              onClick={() => onOpenFolderModalForMove(node.connectionId)}
            >
              <Plus className="w-3 h-3" />
              <span>{t('sidebar.contextMenu.newFolder', 'New Folder...')}</span>
            </button>
          </div>
        </div>

        <div className="border-t border-gray-200 dark:border-gray-700 my-1" />

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-red-50 dark:hover:bg-red-900/40 text-red-600 dark:text-red-400"
          onClick={() => onDeleteConnection(node.connectionId)}
        >
          <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
          <span>{t('sidebar.contextMenu.deleteConnection', 'Delete Connection')}</span>
        </button>
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        data-testid="folder-new-conn-btn"
        className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
        onClick={() => {
          if (onNewConnection) onNewConnection();
          onClose();
        }}
      >
        <Plus className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
        <span>{t('connection.newConnection', 'New Connection')}</span>
      </button>

      <button
        type="button"
        data-testid="folder-rename-btn"
        className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
        onClick={() => onOpenFolderModal('rename', node.name)}
      >
        <Edit className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
        <span>{t('sidebar.contextMenu.renameFolder', 'Rename Folder...')}</span>
      </button>

      <button
        type="button"
        data-testid="folder-change-color-btn"
        className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
        onClick={() => onOpenFolderModal('color', node.name)}
      >
        <Palette className="w-3.5 h-3.5 text-purple-500 dark:text-purple-400" />
        <span>{t('sidebar.contextMenu.changeColor', 'Change Color...')}</span>
      </button>

      <div className="border-t border-gray-200 dark:border-gray-700 my-1" />

      <button
        type="button"
        data-testid="folder-delete-btn"
        className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-red-50 dark:hover:bg-red-900/40 text-red-600 dark:text-red-400"
        onClick={() => onDeleteFolder(node.name)}
      >
        <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
        <span>{t('sidebar.contextMenu.deleteFolder', 'Delete Folder')}</span>
      </button>
    </>
  );
};
