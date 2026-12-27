import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowRightLeft,
  Download,
  Eraser,
  FileCode,
  Pencil,
  RefreshCw,
  Table as TableIcon,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { ContextSubmenu } from './ContextSubmenu';

export interface TableContextMenuContentProps {
  tableName: string;
  selectedTables: string[];
  isReadOnly: boolean;
  theme?: 'light' | 'dark';
  openSubmenu: string | null;
  setOpenSubmenu: (name: string | null) => void;
  editStructureTestId?: string;
  onClose: () => void;
  onRefresh: () => void;
  onOpenData: (tableName: string) => void;
  onOpenStructure: (tableName: string) => void;
  onOpenSelectedTables: (names: string[]) => void;
  onEditSelectedStructures: (names: string[]) => void;
  onQueryTable: (tableName: string) => void;
  onQuerySelectedTables: (names: string[]) => void;
  onViewObjectDdl: (tableName: string) => void;
  onViewSelectedDdl: (names: string[]) => void;
  onTriggerImportData: (tableName: string) => void;
  onTriggerExportData: (tableName: string) => void;
  onTriggerExportSql: (tableName: string) => void;
  onTriggerExportSelectedSql: (names: string[]) => void;
  onTriggerImportSql: (tableName: string) => void;
  onTriggerRenameTable: (tableName: string) => void;
  onTriggerMaintenance: (tableName: string) => void;
  onTriggerTruncateTable: (tableName: string) => void;
  onTriggerDropTable: (tableName: string) => void;
  onTriggerDropSelectedTables: (names: string[]) => void;
}

export const TableContextMenuContent: React.FC<TableContextMenuContentProps> = ({
  tableName,
  selectedTables,
  isReadOnly,
  theme = 'dark',
  openSubmenu,
  setOpenSubmenu,
  editStructureTestId = 'ctx-design-table',
  onClose,
  onRefresh,
  onOpenData,
  onOpenStructure,
  onOpenSelectedTables,
  onEditSelectedStructures,
  onQueryTable,
  onQuerySelectedTables,
  onViewObjectDdl,
  onViewSelectedDdl,
  onTriggerImportData,
  onTriggerExportData,
  onTriggerExportSql,
  onTriggerExportSelectedSql,
  onTriggerImportSql,
  onTriggerRenameTable,
  onTriggerMaintenance,
  onTriggerTruncateTable,
  onTriggerDropTable,
  onTriggerDropSelectedTables,
}) => {
  const { t } = useTranslation();
  const readOnlyTitle = isReadOnly
    ? t('connection.readOnlyDesc', 'Read-only mode: write operations disabled')
    : undefined;

  const itemClass =
    'w-full text-left px-3 py-1.5 flex items-center space-x-2 transition-colors hover:bg-[var(--row-alt)] text-[var(--text)]';
  const disabledItemClass = `${itemClass} disabled:opacity-40 disabled:cursor-not-allowed`;
  const triggerClass = 'hover:bg-[var(--row-alt)] text-[var(--text)]';
  const panelClass = 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text)]';

  if (selectedTables.length > 1) {
    return (
      <>
        <button
          type="button"
          data-testid="ctx-open-selected-tables"
          className={itemClass}
          onClick={() => onOpenSelectedTables(selectedTables)}
        >
          <TableIcon className="w-3.5 h-3.5 text-emerald-500" />
          <span>
            {t('tableList.openSelectedTables', 'Open {{count}} Selected Tables', {
              count: selectedTables.length,
            })}
          </span>
        </button>
        <button
          type="button"
          data-testid="ctx-design-selected-tables"
          className={itemClass}
          onClick={() => onEditSelectedStructures(selectedTables)}
        >
          <Wrench className="w-3.5 h-3.5 text-amber-500" />
          <span>
            {t('tableList.editSelectedStructures', 'Edit Structure ({{count}} Tables)', {
              count: selectedTables.length,
            })}
          </span>
        </button>

        <ContextSubmenu
          icon={<FileCode className="w-3.5 h-3.5 text-blue-500 shrink-0" />}
          label={t('sidebar.contextMenu.queryAndDdl', 'Query & DDL')}
          testId="ctx-submenu-query-ddl"
          isOpen={openSubmenu === 'query'}
          onOpenChange={(open) => setOpenSubmenu(open ? 'query' : null)}
          triggerClassName={triggerClass}
          panelClassName={panelClass}
        >
          <button
            type="button"
            data-testid="ctx-query-selected-tables"
            className={itemClass}
            onClick={() => onQuerySelectedTables(selectedTables)}
          >
            <FileCode className="w-3.5 h-3.5 text-blue-500" />
            <span>
              {t('tableList.querySelectedTables', 'Query {{count}} Selected Tables', {
                count: selectedTables.length,
              })}
            </span>
          </button>
          <button
            type="button"
            data-testid="ctx-view-selected-ddl"
            className={itemClass}
            onClick={() => onViewSelectedDdl(selectedTables)}
          >
            <FileCode className="w-3.5 h-3.5 text-blue-500" />
            <span>
              {t('tableList.viewSelectedDdl', 'View DDL / Source ({{count}} Tables)', {
                count: selectedTables.length,
              })}
            </span>
          </button>
        </ContextSubmenu>

        <ContextSubmenu
          icon={<ArrowRightLeft className="w-3.5 h-3.5 text-indigo-500 shrink-0" />}
          label={t('sidebar.contextMenu.importExport', 'Import / Export')}
          testId="ctx-submenu-import-export"
          isOpen={openSubmenu === 'transfer'}
          onOpenChange={(open) => setOpenSubmenu(open ? 'transfer' : null)}
          triggerClassName={triggerClass}
          panelClassName={panelClass}
        >
          <button
            type="button"
            data-testid="ctx-export-selected-sql"
            className={itemClass}
            onClick={() => onTriggerExportSelectedSql(selectedTables)}
          >
            <Download className="w-3.5 h-3.5 text-indigo-500" />
            <span>
              {t('tableList.exportSelectedSql', 'Export {{count}} Tables as SQL Dump...', {
                count: selectedTables.length,
              })}
            </span>
          </button>
          <button
            type="button"
            data-testid="ctx-import-sql"
            disabled={isReadOnly}
            title={readOnlyTitle}
            className={disabledItemClass}
            onClick={() => onTriggerImportSql(tableName)}
          >
            <Upload className="w-3.5 h-3.5 text-emerald-500" />
            <span>{t('sidebar.contextMenu.runSqlScript', 'Run SQL Script...')}</span>
          </button>
        </ContextSubmenu>

        <div className="border-t my-1 border-[var(--border-subtle,var(--border))]" />
        <button
          type="button"
          data-testid="ctx-drop-selected-tables"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={`w-full text-left px-3 py-1.5 flex items-center space-x-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            theme === 'light'
              ? 'hover:bg-red-50 text-red-600'
              : 'hover:bg-red-950/40 text-red-400'
          }`}
          onClick={() => onTriggerDropSelectedTables(selectedTables)}
        >
          <Trash2 className="w-3.5 h-3.5 text-red-500" />
          <span>
            {t('tableList.dropSelectedTables', 'Drop {{count}} Selected Tables', {
              count: selectedTables.length,
            })}
          </span>
        </button>
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        data-testid="ctx-open-table"
        className={itemClass}
        onClick={() => {
          onOpenData(tableName);
          onClose();
        }}
      >
        <TableIcon className="w-3.5 h-3.5 text-emerald-500" />
        <span>{t('sidebar.contextMenu.openTable', 'Open Table')}</span>
      </button>

      <button
        type="button"
        data-testid={editStructureTestId}
        className={itemClass}
        onClick={() => {
          onOpenStructure(tableName);
          onClose();
        }}
      >
        <Wrench className="w-3.5 h-3.5 text-amber-500" />
        <span>{t('sidebar.contextMenu.editStructure', 'Edit Structure')}</span>
      </button>

      <ContextSubmenu
        icon={<FileCode className="w-3.5 h-3.5 text-blue-500 shrink-0" />}
        label={t('sidebar.contextMenu.queryAndDdl', 'Query & DDL')}
        testId="ctx-submenu-query-ddl"
        isOpen={openSubmenu === 'query'}
        onOpenChange={(open) => setOpenSubmenu(open ? 'query' : null)}
        triggerClassName={triggerClass}
        panelClassName={panelClass}
      >
        <button
          type="button"
          data-testid="ctx-query-table"
          className={itemClass}
          onClick={() => onQueryTable(tableName)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500" />
          <span>{t('sidebar.contextMenu.queryTable', 'Query Table')}</span>
        </button>
        <button
          type="button"
          data-testid="ctx-view-ddl"
          className={itemClass}
          onClick={() => onViewObjectDdl(tableName)}
        >
          <FileCode className="w-3.5 h-3.5 text-blue-500" />
          <span>{t('sidebar.contextMenu.viewObjectDdl', 'View DDL / Source')}</span>
        </button>
      </ContextSubmenu>

      <ContextSubmenu
        icon={<ArrowRightLeft className="w-3.5 h-3.5 text-indigo-500 shrink-0" />}
        label={t('sidebar.contextMenu.importExport', 'Import / Export')}
        testId="ctx-submenu-import-export"
        isOpen={openSubmenu === 'transfer'}
        onOpenChange={(open) => setOpenSubmenu(open ? 'transfer' : null)}
        triggerClassName={triggerClass}
        panelClassName={panelClass}
      >
        <button
          type="button"
          data-testid="ctx-import-data"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={disabledItemClass}
          onClick={() => onTriggerImportData(tableName)}
        >
          <Upload className="w-3.5 h-3.5 text-emerald-500" />
          <span>{t('sidebar.contextMenu.importData', 'Import Data...')}</span>
        </button>
        <button
          type="button"
          data-testid="ctx-export-data"
          className={itemClass}
          onClick={() => onTriggerExportData(tableName)}
        >
          <Download className="w-3.5 h-3.5 text-blue-500" />
          <span>{t('sidebar.contextMenu.exportTableData', 'Export Table Data...')}</span>
        </button>
        <button
          type="button"
          data-testid="ctx-export-sql"
          className={itemClass}
          onClick={() => onTriggerExportSql(tableName)}
        >
          <Download className="w-3.5 h-3.5 text-indigo-500" />
          <span>{t('sidebar.contextMenu.exportSqlDump', 'Export as SQL Dump...')}</span>
        </button>
        <button
          type="button"
          data-testid="ctx-import-sql"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={disabledItemClass}
          onClick={() => onTriggerImportSql(tableName)}
        >
          <Upload className="w-3.5 h-3.5 text-emerald-500" />
          <span>{t('sidebar.contextMenu.runSqlScript', 'Run SQL Script...')}</span>
        </button>
      </ContextSubmenu>

      <ContextSubmenu
        icon={<Pencil className="w-3.5 h-3.5 text-blue-500 shrink-0" />}
        label={t('sidebar.contextMenu.manageTable', 'Manage Table')}
        testId="ctx-submenu-manage-table"
        isOpen={openSubmenu === 'manage'}
        onOpenChange={(open) => setOpenSubmenu(open ? 'manage' : null)}
        triggerClassName={triggerClass}
        panelClassName={panelClass}
      >
        <button
          type="button"
          data-testid="ctx-rename-table"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={disabledItemClass}
          onClick={() => onTriggerRenameTable(tableName)}
        >
          <Pencil className="w-3.5 h-3.5 text-blue-500" />
          <span>{t('sidebar.contextMenu.renameTable', 'Rename Table...')}</span>
        </button>
        <button
          type="button"
          data-testid="ctx-maintenance-table"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={disabledItemClass}
          onClick={() => onTriggerMaintenance(tableName)}
        >
          <Wrench className="w-3.5 h-3.5 text-emerald-500" />
          <span>
            {t('sidebar.contextMenu.maintenanceTable', 'Maintenance & Diagnostics...')}
          </span>
        </button>
        <button
          type="button"
          data-testid="ctx-refresh-tables"
          className={itemClass}
          onClick={() => {
            onClose();
            onRefresh();
          }}
        >
          <RefreshCw className="w-3.5 h-3.5 text-emerald-500" />
          <span>{t('tableList.refreshContextMenu', 'Refresh Tables')}</span>
        </button>
      </ContextSubmenu>

      <div className="border-t my-1 border-[var(--border-subtle,var(--border))]" />

      <ContextSubmenu
        icon={<Trash2 className="w-3.5 h-3.5 text-red-500 shrink-0" />}
        label={t('sidebar.contextMenu.dangerZone', 'Danger Zone')}
        testId="ctx-submenu-danger-zone"
        isOpen={openSubmenu === 'danger'}
        onOpenChange={(open) => setOpenSubmenu(open ? 'danger' : null)}
        triggerClassName={
          theme === 'light'
            ? 'hover:bg-red-50 text-red-600'
            : 'hover:bg-red-950/40 text-red-400'
        }
        panelClassName={panelClass}
      >
        <button
          type="button"
          data-testid="ctx-truncate-table"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={`w-full text-left px-3 py-1.5 flex items-center space-x-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            theme === 'light'
              ? 'hover:bg-amber-50 text-amber-700'
              : 'hover:bg-amber-950/40 text-amber-400'
          }`}
          onClick={() => onTriggerTruncateTable(tableName)}
        >
          <Eraser className="w-3.5 h-3.5 text-amber-500" />
          <span>{t('sidebar.contextMenu.truncateTable', 'Truncate Table')}</span>
        </button>
        <button
          type="button"
          data-testid="ctx-drop-table"
          disabled={isReadOnly}
          title={readOnlyTitle}
          className={`w-full text-left px-3 py-1.5 flex items-center space-x-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            theme === 'light'
              ? 'hover:bg-red-50 text-red-600'
              : 'hover:bg-red-950/40 text-red-400'
          }`}
          onClick={() => onTriggerDropTable(tableName)}
        >
          <Trash2 className="w-3.5 h-3.5 text-red-500" />
          <span>{t('sidebar.contextMenu.dropTable', 'Drop Table')}</span>
        </button>
      </ContextSubmenu>
    </>
  );
};
