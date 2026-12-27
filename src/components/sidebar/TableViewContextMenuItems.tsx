import React from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, FileCode, RefreshCw, Table, Trash2 } from 'lucide-react';
import type { ConnectionConfig } from '../../types/db';
import { ContextSubmenu } from '../common/ContextSubmenu';
import { TableContextMenuContent } from '../common/TableContextMenuContent';
import type { BrowserTreeNode } from './ConnectionTreeNode';
import type { BrowserModalTarget } from './ObjectBrowserModalHost';

interface TableViewContextMenuItemsProps {
  node: BrowserTreeNode;
  selectedTableNames?: string[];
  connections: ConnectionConfig[];
  openSubmenu: string | null;
  setOpenSubmenu: (id: string | null) => void;
  onClose: () => void;
  onSetModalTarget: (target: BrowserModalTarget) => void;
  onRefresh: (connectionId: string) => void;
  onOpenTable: (node: BrowserTreeNode) => void;
  onEditStructure: (node: BrowserTreeNode) => void;
  onRenameTable: (node: BrowserTreeNode) => void;
  onMaintenanceTable: (node: BrowserTreeNode) => void;
  onDropTable: (node: BrowserTreeNode) => void;
  onTruncateTable: (node: BrowserTreeNode) => void;
  onImportTable: (node: BrowserTreeNode) => void;
  onExportTable: (node: BrowserTreeNode) => void;
  onExportSql: (node: BrowserTreeNode) => void;
  onImportSql: (node: BrowserTreeNode) => void;
  onNewQuery: (node: BrowserTreeNode) => void;
  onRefreshMaterializedView: (node: BrowserTreeNode) => void;
  onShowViewDdl: (node: BrowserTreeNode) => void;
  onViewObjectDdl: (node: BrowserTreeNode) => void;
  onCopyName: (textToCopy: string) => void;
  onCopySelectedNames?: (node: BrowserTreeNode, names: string[]) => void;
  onOpenSelectedTables?: (node: BrowserTreeNode, names: string[]) => void;
  onEditSelectedStructures?: (node: BrowserTreeNode, names: string[]) => void;
  onQuerySelectedTables?: (node: BrowserTreeNode, names: string[]) => void;
  onViewSelectedDdl?: (node: BrowserTreeNode, names: string[]) => void;
  onExportSelectedSql?: (node: BrowserTreeNode, names: string[]) => void;
}

export const TableViewContextMenuItems: React.FC<TableViewContextMenuItemsProps> = ({
  node,
  selectedTableNames,
  connections,
  openSubmenu,
  setOpenSubmenu,
  onClose,
  onSetModalTarget,
  onRefresh,
  onOpenTable,
  onEditStructure,
  onRenameTable,
  onMaintenanceTable,
  onDropTable,
  onTruncateTable,
  onImportTable,
  onExportTable,
  onExportSql,
  onImportSql,
  onNewQuery,
  onRefreshMaterializedView,
  onShowViewDdl,
  onViewObjectDdl,
  onCopyName,
  onCopySelectedNames,
  onOpenSelectedTables,
  onEditSelectedStructures,
  onQuerySelectedTables,
  onViewSelectedDdl,
  onExportSelectedSql,
}) => {
  const { t } = useTranslation();

  if (node.nodeType === 'table') {
    const selectedTables =
      selectedTableNames && selectedTableNames.length > 1
        ? selectedTableNames
        : [node.tableName || node.name];
    const targetConn = (connections || []).find((c) => c.id === node.connectionId);
    const isConnReadOnly = Boolean(targetConn?.readOnly || targetConn?.read_only);
    const currentTableName = node.tableName || node.name;

    return (
      <>
        <div className="px-3 py-1.5 text-[11px] font-mono border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2 text-gray-500 dark:text-gray-400">
          <span className="flex items-center gap-1.5 min-w-0">
            <Table className="w-3 h-3 text-emerald-500 dark:text-emerald-400 shrink-0" />
            <span className="truncate font-semibold text-gray-800 dark:text-gray-200">
              {selectedTables.length > 1
                ? t('tableList.selectedCount', '{{count}} selected', {
                    count: selectedTables.length,
                  })
                : currentTableName}
            </span>
          </span>
          <button
            type="button"
            data-testid={
              selectedTables.length > 1 ? 'ctx-copy-selected-names' : 'copy-table-name-header-btn'
            }
            title={
              selectedTables.length > 1
                ? t('tableList.copySelectedNames', 'Copy {{count}} Table Names', {
                    count: selectedTables.length,
                  })
                : t('sidebar.contextMenu.copyName', 'Copy Name')
            }
            aria-label={
              selectedTables.length > 1
                ? t('tableList.copySelectedNames', 'Copy {{count}} Table Names', {
                    count: selectedTables.length,
                  })
                : t('sidebar.contextMenu.copyName', 'Copy Name')
            }
            className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 shrink-0 transition-colors"
            onClick={() =>
              selectedTables.length > 1 && onCopySelectedNames
                ? onCopySelectedNames(node, selectedTables)
                : onCopyName(currentTableName)
            }
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>

        <TableContextMenuContent
          tableName={currentTableName}
          selectedTables={selectedTables}
          isReadOnly={isConnReadOnly}
          openSubmenu={openSubmenu}
          setOpenSubmenu={setOpenSubmenu}
          editStructureTestId="edit-structure-btn"
          onClose={onClose}
          onRefresh={() => onRefresh(node.connectionId)}
          onOpenData={() => onOpenTable(node)}
          onOpenStructure={() => onEditStructure(node)}
          onOpenSelectedTables={(names) =>
            onOpenSelectedTables ? onOpenSelectedTables(node, names) : onOpenTable(node)
          }
          onEditSelectedStructures={(names) =>
            onEditSelectedStructures ? onEditSelectedStructures(node, names) : onEditStructure(node)
          }
          onQueryTable={() => onNewQuery(node)}
          onQuerySelectedTables={(names) =>
            onQuerySelectedTables ? onQuerySelectedTables(node, names) : onNewQuery(node)
          }
          onViewObjectDdl={() => onViewObjectDdl(node)}
          onViewSelectedDdl={(names) =>
            onViewSelectedDdl ? onViewSelectedDdl(node, names) : onViewObjectDdl(node)
          }
          onTriggerImportData={() => onImportTable(node)}
          onTriggerExportData={() => onExportTable(node)}
          onTriggerExportSql={() => onExportSql(node)}
          onTriggerExportSelectedSql={(names) =>
            onExportSelectedSql ? onExportSelectedSql(node, names) : onExportSql(node)
          }
          onTriggerImportSql={() => onImportSql(node)}
          onTriggerRenameTable={() => onRenameTable(node)}
          onTriggerMaintenance={() => onMaintenanceTable(node)}
          onTriggerTruncateTable={() => onTruncateTable(node)}
          onTriggerDropTable={() => onDropTable(node)}
          onTriggerDropSelectedTables={(names) => {
            onSetModalTarget({
              kind: 'dropTable',
              connectionId: node.connectionId,
              tableName: names[0] || node.tableName || node.name,
              schemaName: node.schemaName,
              databaseName: node.databaseName,
              driver: node.driver,
            });
            onClose();
          }}
        />
      </>
    );
  }

  return (
    <>
      <div className="px-3 py-1.5 text-[11px] font-mono border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2 text-gray-500 dark:text-gray-400">
        <span className="flex items-center gap-1.5 min-w-0">
          <Table className="w-3 h-3 text-emerald-500 dark:text-emerald-400 shrink-0" />
          <span className="truncate font-semibold text-gray-800 dark:text-gray-200">
            {node.tableName || node.name}
          </span>
        </span>
        <button
          type="button"
          data-testid="copy-table-name-header-btn"
          title={t('sidebar.contextMenu.copyName', 'Copy Name')}
          aria-label={t('sidebar.contextMenu.copyName', 'Copy Name')}
          className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 shrink-0 transition-colors"
          onClick={() => onCopyName(node.tableName || node.name)}
        >
          <Copy className="w-3 h-3" />
        </button>
      </div>

      <button
        type="button"
        className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
        onClick={() => onOpenTable(node)}
      >
        <Table className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
        <span>{t('sidebar.contextMenu.openTable', 'Open Table')}</span>
      </button>

      <ContextSubmenu
        icon={<FileCode className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400 shrink-0" />}
        label={t('sidebar.contextMenu.queryAndDdl', 'Query & DDL')}
        testId="ctx-submenu-query-ddl"
        isOpen={openSubmenu === 'query'}
        onOpenChange={(open) => setOpenSubmenu(open ? 'query' : null)}
      >
        <button
          type="button"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onNewQuery(node)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          <span>{t('sidebar.contextMenu.queryTable', 'Query Table')}</span>
        </button>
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
          data-testid="show-view-ddl-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onShowViewDdl(node)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          <span>{t('sidebar.contextMenu.viewDefinitionSql', 'View Definition SQL')}</span>
        </button>
      </ContextSubmenu>

      {(!node.driver || node.driver.toLowerCase() === 'postgres') && (
        <button
          type="button"
          data-testid="refresh-matview-btn"
          className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
          onClick={() => onRefreshMaterializedView(node)}
        >
          <RefreshCw className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          <span>{t('sidebar.contextMenu.refreshMaterializedView', 'Refresh Materialized View')}</span>
        </button>
      )}

      <button
        type="button"
        data-testid="drop-view-btn"
        className="w-full text-left px-3 py-1.5 flex items-center space-x-2 hover:bg-red-50 dark:hover:bg-red-900/20 text-red-600 dark:text-red-400"
        onClick={() => {
          onSetModalTarget({
            kind: 'dropObject',
            connectionId: node.connectionId,
            objectType: 'view',
            objectName: node.name,
            schemaName: node.schemaName,
            databaseName: node.databaseName,
            driver: node.driver,
          });
          onClose();
        }}
      >
        <Trash2 className="w-3.5 h-3.5 text-red-500 dark:text-red-400" />
        <span>{t('sidebar.contextMenu.dropView', 'Drop View...')}</span>
      </button>
    </>
  );
};
