import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ExternalLink,
  Pencil,
  Wrench,
} from 'lucide-react';
import type { TableMetadata } from '../../types/dataTransfer';
import {
  formatApproxRows,
  formatBytes,
  type SortField,
  type SortOrder,
} from './tableListUtils';

export interface TableListTableViewProps {
  tables: TableMetadata[];
  selectedTables: string[];
  sortField?: SortField;
  sortOrder?: SortOrder;
  renderTableIcon: (name: string, selected?: boolean) => React.ReactNode;
  onSort: (field: SortField) => void;
  onRowClick: (tableName: string, e: React.MouseEvent) => void;
  onRowContextMenu: (table: TableMetadata, e: React.MouseEvent) => void;
  onOpenData: (tableName: string) => void;
  onOpenStructure: (tableName: string) => void;
  onTriggerRenameTable: (tableName: string) => void;
  onTriggerMaintenance: (tableName: string) => void;
}

export const TableListTableView: React.FC<TableListTableViewProps> = React.memo(
  function TableListTableView({
    tables,
    selectedTables,
    sortField,
    sortOrder,
    renderTableIcon,
    onSort,
    onRowClick,
    onRowContextMenu,
    onOpenData,
    onOpenStructure,
    onTriggerRenameTable,
    onTriggerMaintenance,
  }) {
    const { t } = useTranslation();

    return (
      <table className="w-full text-left border-collapse text-xs">
        <thead className="sticky top-0 z-10 border-b transition-colors bg-[var(--grid-header-bg,var(--bg-panel))] text-[var(--text-muted)] border-[var(--border)]">
          <tr>
            <th
              onClick={() => onSort('name')}
              className="py-[var(--pad-cell-y,6px)] px-3 font-medium cursor-pointer hover:text-[var(--text)] select-none"
            >
              <div className="flex items-center gap-1">
                <span>{t('tableList.nameHeader', 'Name')}</span>
                {sortField === 'name' ? (
                  sortOrder === 'desc' ? (
                    <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
                  ) : (
                    <ArrowUp className="w-3 h-3 text-[var(--accent)]" />
                  )
                ) : (
                  <ArrowUpDown className="w-3 h-3 text-[var(--text-muted)]" />
                )}
              </div>
            </th>
            <th
              onClick={() => onSort('approxRowCount')}
              className="py-[var(--pad-cell-y,6px)] px-3 font-medium cursor-pointer hover:text-[var(--text)] select-none text-right"
            >
              <div className="flex items-center justify-end gap-1">
                <span>{t('tableList.approxRowsHeader', 'Approx Rows')}</span>
                {sortField === 'approxRowCount' ? (
                  sortOrder === 'desc' ? (
                    <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
                  ) : (
                    <ArrowUp className="w-3 h-3 text-[var(--accent)]" />
                  )
                ) : (
                  <ArrowUpDown className="w-3 h-3 text-[var(--text-muted)]" />
                )}
              </div>
            </th>
            <th
              onClick={() => onSort('totalSizeBytes')}
              className="py-[var(--pad-cell-y,6px)] px-3 font-medium cursor-pointer hover:text-[var(--text)] select-none text-right"
            >
              <div className="flex items-center justify-end gap-1">
                <span>{t('tableList.totalSizeHeader', 'Total Size')}</span>
                {sortField === 'totalSizeBytes' ? (
                  sortOrder === 'desc' ? (
                    <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
                  ) : (
                    <ArrowUp className="w-3 h-3 text-[var(--accent)]" />
                  )
                ) : (
                  <ArrowUpDown className="w-3 h-3 text-[var(--text-muted)]" />
                )}
              </div>
            </th>
            <th className="py-[var(--pad-cell-y,6px)] px-3 font-medium text-right">{t('tableList.dataSizeHeader', 'Data Size')}</th>
            <th className="py-[var(--pad-cell-y,6px)] px-3 font-medium text-right">{t('tableList.indexSizeHeader', 'Index Size')}</th>
            <th
              onClick={() => onSort('engine')}
              className="py-[var(--pad-cell-y,6px)] px-3 font-medium cursor-pointer hover:text-[var(--text)] select-none"
            >
              <div className="flex items-center gap-1">
                <span>{t('tableList.engine', 'Engine')}</span>
                {sortField === 'engine' ? (
                  sortOrder === 'desc' ? (
                    <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
                  ) : (
                    <ArrowUp className="w-3 h-3 text-[var(--accent)]" />
                  )
                ) : (
                  <ArrowUpDown className="w-3 h-3 text-[var(--text-muted)]" />
                )}
              </div>
            </th>
            <th className="py-[var(--pad-cell-y,6px)] px-3 font-medium">{t('tableList.collation', 'Collation')}</th>
            <th className="py-[var(--pad-cell-y,6px)] px-3 font-medium text-right">{t('tableList.actionsHeader', 'Actions')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-subtle,var(--border))]">
          {tables.map((table) => {
            const isSelected = selectedTables.includes(table.name);
            return (
              <tr
                key={table.name}
                aria-selected={isSelected}
                onClick={(e) => onRowClick(table.name, e)}
                onDoubleClick={() => onOpenData(table.name)}
                onContextMenu={(e) => onRowContextMenu(table, e)}
                className={`transition-colors group cursor-pointer ${
                  isSelected ? 'bg-[var(--sel)]' : 'hover:bg-[var(--row-alt)]'
                }`}
              >
                <td className="py-[var(--pad-cell-y,6px)] px-3 flex items-center gap-2 font-mono text-[var(--text)] font-medium">
                  {renderTableIcon(table.name)}
                  <span className="truncate max-w-[200px]" title={table.name}>
                    {table.name}
                  </span>
                </td>
                <td
                  className="py-[var(--pad-cell-y,6px)] px-3 text-right font-mono text-[var(--text-muted)]"
                  title="Approximate row count from database catalog"
                >
                  {formatApproxRows(table.approxRowCount)}
                </td>
                <td className="py-[var(--pad-cell-y,6px)] px-3 text-right font-mono text-[var(--text-muted)]">
                  {formatBytes(table.totalSizeBytes)}
                </td>
                <td className="py-[var(--pad-cell-y,6px)] px-3 text-right font-mono text-[var(--text-muted)]">
                  {formatBytes(table.dataSizeBytes)}
                </td>
                <td className="py-[var(--pad-cell-y,6px)] px-3 text-right font-mono text-[var(--text-muted)]">
                  {formatBytes(table.indexSizeBytes)}
                </td>
                <td className="py-[var(--pad-cell-y,6px)] px-3 text-[var(--text-muted)]">
                  {table.engine || '-'}
                </td>
                <td className="py-[var(--pad-cell-y,6px)] px-3 truncate max-w-[120px] text-[var(--text-muted)]" title={table.collation}>
                  {table.collation || '-'}
                </td>
                <td className="py-[var(--pad-cell-y,6px)] px-3 text-right">
                  <div className="flex items-center justify-end gap-1 opacity-80 group-hover:opacity-100">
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
                      <Wrench className="w-3 h-3" />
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
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }
);
