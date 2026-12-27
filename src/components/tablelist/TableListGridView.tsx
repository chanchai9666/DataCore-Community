import React from 'react';
import { useTranslation } from 'react-i18next';
import { Columns3, ExternalLink, Pencil, Wrench } from 'lucide-react';
import type { TableMetadata } from '../../types/dataTransfer';
import { formatApproxRows, formatBytes } from './tableListUtils';

export interface TableListGridViewProps {
  tables: TableMetadata[];
  selectedTables: string[];
  renderTableIcon: (name: string, selected?: boolean) => React.ReactNode;
  onRowClick: (tableName: string, e: React.MouseEvent) => void;
  onRowContextMenu: (table: TableMetadata, e: React.MouseEvent) => void;
  onOpenData: (tableName: string) => void;
  onOpenStructure: (tableName: string) => void;
  onTriggerRenameTable: (tableName: string) => void;
  onTriggerMaintenance: (tableName: string) => void;
}

export const TableListGridView: React.FC<TableListGridViewProps> = React.memo(
  function TableListGridView({
    tables,
    selectedTables,
    renderTableIcon,
    onRowClick,
    onRowContextMenu,
    onOpenData,
    onOpenStructure,
    onTriggerRenameTable,
    onTriggerMaintenance,
  }) {
    const { t } = useTranslation();

    return (
      <div
        data-testid="table-list-grid-view"
        className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3"
      >
        {tables.map((table) => {
          const isSelected = selectedTables.includes(table.name);
          return (
            <div
              key={table.name}
              data-testid={`table-card-${table.name}`}
              aria-selected={isSelected}
              onClick={(e) => onRowClick(table.name, e)}
              onDoubleClick={() => onOpenData(table.name)}
              onContextMenu={(e) => onRowContextMenu(table, e)}
              className={`rounded-lg border p-3 transition-colors cursor-pointer flex flex-col justify-between gap-2.5 ${
                isSelected
                  ? 'bg-[var(--sel)] border-[var(--accent)] ring-1 ring-[var(--accent)]/40'
                  : 'bg-[var(--bg-card)] border-[var(--border)] hover:bg-[var(--row-alt)]'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {renderTableIcon(table.name)}
                    <span
                      className="font-mono text-xs font-semibold truncate text-[var(--text)]"
                      title={table.name}
                    >
                      {table.name}
                    </span>
                  </div>
                  {table.engine && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded shrink-0 bg-[var(--bg-toolbar)] text-[var(--text-muted)]">
                      {table.engine}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded px-2 py-1 bg-[var(--bg-grid)]">
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {t('tableList.approxRowsHeader', 'Approx Rows')}
                    </div>
                    <div className="font-mono font-medium text-[var(--text)]">
                      {formatApproxRows(table.approxRowCount)}
                    </div>
                  </div>
                  <div className="rounded px-2 py-1 bg-[var(--bg-grid)]">
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {t('tableList.totalSizeHeader', 'Total Size')}
                    </div>
                    <div className="font-mono font-medium text-[var(--text)]">
                      {formatBytes(table.totalSizeBytes)}
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex items-center justify-between text-[10px] text-[var(--text-muted)] font-mono">
                  <span>{t('tableList.dataShort', 'Data')}: {formatBytes(table.dataSizeBytes)}</span>
                  <span>{t('tableList.indexShort', 'Index')}: {formatBytes(table.indexSizeBytes)}</span>
                </div>
              </div>

              <div className="pt-2 border-t flex items-center justify-end gap-1 border-[var(--border-subtle,var(--border))]">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenData(table.name);
                  }}
                  title={t('tableList.openData', 'Open Table Data')}
                  className="p-1 rounded transition-colors hover:bg-[var(--bg-toolbar)] text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <ExternalLink className="w-3 h-3" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenStructure(table.name);
                  }}
                  title={t('tableList.designStructure', 'Design Table Structure')}
                  className="p-1 rounded transition-colors hover:bg-[var(--bg-toolbar)] text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <Columns3 className="w-3 h-3" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onTriggerRenameTable(table.name);
                  }}
                  title={t('sidebar.contextMenu.renameTable', 'Rename Table...')}
                  className="p-1 rounded transition-colors hover:bg-[var(--bg-toolbar)] text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <Pencil className="w-3 h-3 text-blue-500" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onTriggerMaintenance(table.name);
                  }}
                  title={t('tableList.maintenance', 'Table Maintenance & Diagnostics...')}
                  className="p-1 rounded transition-colors hover:bg-[var(--bg-toolbar)] text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <Wrench className="w-3.5 h-3.5 text-emerald-500" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  }
);
