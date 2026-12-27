import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Copy,
  Download,
  Edit,
  Eye,
  FileCode,
  FolderPlus,
  Play,
  Plus,
  RefreshCw,
  Table,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import { isTriggerSupportedForDriver } from '../structure/tabs/TriggersTab';
import { isProcedureSupportedForDriver } from '../structure/procedureHelpers';
import type { BrowserTreeNode } from './ConnectionTreeNode';
import {
  isSystemDatabase,
  supportsCreateDatabase,
  supportsCreateSchema,
} from './useObjectBrowserTree';
import type { BrowserModalTarget } from './ObjectBrowserModalHost';

interface SchemaObjectContextMenuItemsProps {
  node: BrowserTreeNode;
  onClose: () => void;
  onSetModalTarget: (target: BrowserModalTarget) => void;
  onRefresh: (connectionId: string) => void;
  onOpenTableList: (node: BrowserTreeNode) => void;
  onNewTable: (node: BrowserTreeNode) => void;
  onNewView?: (node: BrowserTreeNode) => void;
  onNewTrigger?: (node: BrowserTreeNode) => void;
  onNewProcedure?: (node: BrowserTreeNode) => void;
  onEditProcedure?: (node: BrowserTreeNode) => void;
  onExportSql: (node: BrowserTreeNode) => void;
  onImportSql: (node: BrowserTreeNode) => void;
  onNewQuery: (node: BrowserTreeNode) => void;
  onViewObjectDdl: (node: BrowserTreeNode) => void;
  onCopyName: (textToCopy: string) => void;
  getTargetColumns: (clickedNode: BrowserTreeNode) => BrowserTreeNode[];
  onCopyColumnNames: (cols: BrowserTreeNode[]) => void;
  onCopyColumnNamesAndTypes: (cols: BrowserTreeNode[]) => void;
}

export const SchemaObjectContextMenuItems: React.FC<SchemaObjectContextMenuItemsProps> = ({
  node,
  onClose,
  onSetModalTarget,
  onRefresh,
  onOpenTableList,
  onNewTable,
  onNewView,
  onNewTrigger,
  onNewProcedure,
  onEditProcedure,
  onExportSql,
  onImportSql,
  onNewQuery,
  onViewObjectDdl,
  onCopyName,
  getTargetColumns,
  onCopyColumnNames,
  onCopyColumnNamesAndTypes,
}) => {
  const { t } = useTranslation();

  if (
    ['trigger', 'function', 'procedure', 'sequence', 'custom_type', 'materialized_view'].includes(
      node.nodeType
    )
  ) {
    return (
      <>
        {node.nodeType === 'procedure' && (
          <>
            <button
              type="button"
              data-testid="execute-procedure-btn"
              className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-emerald-600 dark:text-emerald-400 font-medium"
              onClick={() => {
                onSetModalTarget({
                  kind: 'executeProcedure',
                  connectionId: node.connectionId,
                  procedureName: node.name,
                  schemaName: node.schemaName,
                  databaseName: node.databaseName,
                  identityArgs: node.identityArgs,
                  driver: node.driver,
                });
                onClose();
              }}
            >
              <Play className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
              <span>{t('sidebar.contextMenu.executeProcedure', 'Execute Procedure...')}</span>
            </button>

            {onEditProcedure && (
              <button
                type="button"
                data-testid="edit-procedure-btn"
                className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
                onClick={() => onEditProcedure(node)}
              >
                <Edit className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                <span>{t('sidebar.contextMenu.editProcedure', 'Edit Procedure')}</span>
              </button>
            )}
          </>
        )}

        <button
          type="button"
          data-testid="view-object-ddl-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onViewObjectDdl(node)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          <span>{t('sidebar.contextMenu.viewObjectDdl', 'View DDL / Source')}</span>
        </button>

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onNewQuery(node)}
        >
          <FileCode className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          <span>{t('sidebar.contextMenu.newQuery', 'New Query')}</span>
        </button>

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onCopyName(node.name)}
        >
          <Copy className="w-3.5 h-3.5 text-gray-400" />
          <span>{t('sidebar.contextMenu.copyName', 'Copy Name')}</span>
        </button>

        {(node.nodeType === 'trigger' ||
          node.nodeType === 'materialized_view' ||
          node.nodeType === 'procedure') && (
          <button
            type="button"
            data-testid={
              node.nodeType === 'trigger'
                ? 'drop-trigger-btn'
                : node.nodeType === 'procedure'
                ? 'drop-procedure-btn'
                : 'drop-view-btn'
            }
            className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-red-50 dark:hover:bg-red-900/20 text-red-600 dark:text-red-400"
            onClick={() => {
              onSetModalTarget({
                kind: 'dropObject',
                connectionId: node.connectionId,
                objectType:
                  node.nodeType === 'trigger'
                    ? 'trigger'
                    : node.nodeType === 'procedure'
                    ? 'procedure'
                    : 'materialized_view',
                objectName: node.name,
                tableName: node.tableName,
                schemaName: node.schemaName,
                databaseName: node.databaseName,
                identityArgs: node.identityArgs,
                driver: node.driver,
              });
              onClose();
            }}
          >
            <Trash2 className="w-3.5 h-3.5 text-red-500 dark:text-red-400" />
            <span>
              {node.nodeType === 'trigger'
                ? t('sidebar.contextMenu.dropTrigger', 'Drop Trigger...')
                : node.nodeType === 'procedure'
                ? t('sidebar.contextMenu.dropProcedure', 'Drop Procedure...')
                : t('sidebar.contextMenu.dropView', 'Drop View...')}
            </span>
          </button>
        )}
      </>
    );
  }

  if (
    node.nodeType === 'database' ||
    node.nodeType === 'schema' ||
    node.nodeType === 'folder'
  ) {
    return (
      <>
        {(node.id.includes('folder-tables') ||
          node.name.startsWith('Tables') ||
          node.nodeType === 'database' ||
          node.nodeType === 'schema') && (
          <>
            <button
              type="button"
              data-testid="view-table-list-btn"
              className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-purple-600 dark:text-purple-400 font-medium"
              onClick={() => onOpenTableList(node)}
            >
              <Table className="w-3.5 h-3.5 text-purple-500 dark:text-purple-400" />
              <span>{t('sidebar.contextMenu.viewTableList', 'View Tables (Details)')}</span>
            </button>
          </>
        )}

        <button
          type="button"
          data-testid="new-table-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-emerald-600 dark:text-emerald-400"
          onClick={() => onNewTable(node)}
        >
          <Plus className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          <span>{t('sidebar.contextMenu.newTable', 'New Table...')}</span>
        </button>

        {onNewView &&
          (node.id.includes('folder-views') ||
            node.name.startsWith('Views') ||
            node.nodeType === 'database' ||
            node.nodeType === 'schema') && (
            <button
              type="button"
              data-testid="new-view-btn"
              className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-sky-600 dark:text-sky-400"
              onClick={() => onNewView(node)}
            >
              <Eye className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" />
              <span>{t('sidebar.contextMenu.newView', 'New View...')}</span>
            </button>
          )}

        {onNewTrigger &&
          isTriggerSupportedForDriver(node.driver) &&
          (node.id.includes('folder-triggers') ||
            node.name.startsWith('Triggers') ||
            node.nodeType === 'database' ||
            node.nodeType === 'schema') && (
            <button
              type="button"
              data-testid="new-trigger-btn"
              className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-amber-600 dark:text-amber-400"
              onClick={() => onNewTrigger(node)}
            >
              <Zap className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
              <span>{t('sidebar.contextMenu.newTrigger', 'New Trigger...')}</span>
            </button>
          )}

        {onNewProcedure &&
          isProcedureSupportedForDriver(node.driver) &&
          (node.id.includes('folder-functions') ||
            node.name.startsWith('Functions & Procedures') ||
            node.nodeType === 'database' ||
            node.nodeType === 'schema') && (
            <button
              type="button"
              data-testid="new-procedure-btn"
              className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-purple-600 dark:text-purple-400"
              onClick={() => onNewProcedure(node)}
            >
              <FileCode className="w-3.5 h-3.5 text-purple-500 dark:text-purple-400" />
              <span>{t('sidebar.contextMenu.newProcedure', 'New Procedure...')}</span>
            </button>
          )}

        {node.nodeType === 'database' && supportsCreateSchema(node.driver) && (
          <button
            type="button"
            data-testid="new-schema-btn"
            className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-blue-600 dark:text-blue-400"
            onClick={() => {
              onSetModalTarget({
                kind: 'createSchema',
                connectionId: node.connectionId,
                connectionName: node.connectionName,
                driver: node.driver,
              });
              onClose();
            }}
          >
            <FolderPlus className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
            <span>{t('sidebar.contextMenu.newSchema', 'New Schema...')}</span>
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
          <span>{t('sidebar.contextMenu.refresh', 'Refresh')}</span>
        </button>

        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onCopyName(node.name)}
        >
          <Copy className="w-3.5 h-3.5 text-gray-400" />
          <span>{t('sidebar.contextMenu.copyName', 'Copy Name')}</span>
        </button>

        {node.nodeType === 'database' &&
          supportsCreateDatabase(node.driver) &&
          !isSystemDatabase(node.name) && (
            <>
              <div className="border-t border-gray-200 dark:border-gray-700 my-1" />
              <button
                type="button"
                data-testid="drop-database-btn"
                className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-red-50 dark:hover:bg-red-900/40 text-red-600 dark:text-red-400"
                onClick={() => {
                  onSetModalTarget({
                    kind: 'dropDatabase',
                    connectionId: node.connectionId,
                    connectionName: node.connectionName,
                    databaseName: node.name,
                    driver: node.driver,
                  });
                  onClose();
                }}
              >
                <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                <span>{t('sidebar.contextMenu.dropDatabase', 'Drop Database...')}</span>
              </button>
            </>
          )}
      </>
    );
  }

  if (node.nodeType === 'column') {
    const targetColumns = getTargetColumns(node);
    const count = targetColumns.length;
    return (
      <>
        <button
          type="button"
          data-testid="copy-column-name-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onCopyColumnNames(targetColumns)}
        >
          <Copy className="w-3.5 h-3.5 text-gray-400" />
          <span>
            {count > 1
              ? t('sidebar.contextMenu.copyColumnNames', {
                  count,
                  defaultValue: `Copy Column Names (${count})`,
                })
              : t('sidebar.contextMenu.copyColumnName', 'Copy Column Name')}
          </span>
        </button>

        <button
          type="button"
          data-testid="copy-column-name-type-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onCopyColumnNamesAndTypes(targetColumns)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          <span>
            {count > 1
              ? t('sidebar.contextMenu.copyNamesAndTypes', {
                  count,
                  defaultValue: `Copy Names and Types (${count})`,
                })
              : t('sidebar.contextMenu.copyNameAndType', 'Copy Name and Type')}
          </span>
        </button>
      </>
    );
  }

  return null;
};
