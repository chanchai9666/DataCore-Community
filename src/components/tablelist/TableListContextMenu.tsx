import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Copy,
  RefreshCw,
  Table as TableIcon,
} from 'lucide-react';
import type { TableMetadata } from '../../types/dataTransfer';
import { TableContextMenuContent } from '../common/TableContextMenuContent';
import { useContextMenuPosition } from '../../hooks/useContextMenuPosition';

export interface TableListContextMenuState {
  mouseX: number;
  mouseY: number;
  table: TableMetadata | null;
}

export interface TableListContextMenuProps {
  contextMenu: TableListContextMenuState;
  schemaName?: string;
  selectedTables: string[];
  isReadOnly: boolean;
  theme: 'light' | 'dark';
  onClose: () => void;
  onRefresh: () => void;
  onCopyName: (name: string) => void;
  onCopySelectedNames: (names: string[]) => void;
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
}

export const TableListContextMenu: React.FC<TableListContextMenuProps> = React.memo(
  function TableListContextMenu({
    contextMenu,
    schemaName,
    selectedTables,
    isReadOnly,
    theme,
    onClose,
    onRefresh,
    onCopyName,
    onCopySelectedNames,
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
  }) {
    const { t } = useTranslation();
    const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
    const contextMenuRef = useRef<HTMLDivElement>(null);
    const menuPosition = useContextMenuPosition(contextMenu, contextMenuRef);

    useEffect(() => {
      setOpenSubmenu(null);
    }, [contextMenu]);

    useEffect(() => {
      const handlePointerDown = (e: MouseEvent) => {
        if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
          onClose();
        }
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };

      window.addEventListener('mousedown', handlePointerDown, true);
      window.addEventListener('contextmenu', handlePointerDown, true);
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        window.removeEventListener('mousedown', handlePointerDown, true);
        window.removeEventListener('contextmenu', handlePointerDown, true);
        window.removeEventListener('keydown', handleKeyDown);
      };
    }, [onClose]);

    return (
      <div
        ref={contextMenuRef}
        role="menu"
        data-testid="table-list-context-menu"
        className="fixed z-50 rounded-md shadow-2xl py-1 text-xs w-max min-w-[220px] whitespace-nowrap overflow-visible select-none border bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text)] animate-in fade-in duration-100"
        style={{ top: menuPosition.top, left: menuPosition.left }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3 py-1.5 text-[11px] font-mono border-b flex items-center justify-between gap-2 text-[var(--text-muted)] border-[var(--border-subtle,var(--border))]">
          <span className="flex items-center gap-1.5 min-w-0">
            <TableIcon className="w-3 h-3 text-[var(--accent)] shrink-0" />
            <span className="truncate max-w-[240px] font-semibold text-[var(--text)]">
              {!contextMenu.table
                ? schemaName
                  ? `${schemaName} Tables`
                  : 'Tables'
                : selectedTables.length > 1
                ? t('tableList.selectedCount', '{{count}} selected', { count: selectedTables.length })
                : contextMenu.table.name}
            </span>
          </span>
          {contextMenu.table && (
            <button
              type="button"
              data-testid={selectedTables.length > 1 ? 'ctx-copy-selected-names' : 'ctx-copy-name'}
              title={
                selectedTables.length > 1
                  ? t('tableList.copySelectedNames', 'Copy {{count}} Table Names', { count: selectedTables.length })
                  : t('sidebar.contextMenu.copyName', 'Copy Name')
              }
              aria-label={
                selectedTables.length > 1
                  ? t('tableList.copySelectedNames', 'Copy {{count}} Table Names', { count: selectedTables.length })
                  : t('sidebar.contextMenu.copyName', 'Copy Name')
              }
              className="p-1 rounded hover:bg-[var(--row-alt)] text-[var(--text-muted)] hover:text-[var(--text)] shrink-0 transition-colors"
              onClick={() =>
                selectedTables.length > 1
                  ? onCopySelectedNames(selectedTables)
                  : onCopyName(contextMenu.table!.name)
              }
            >
              <Copy className="w-3 h-3" />
            </button>
          )}
        </div>

        {!contextMenu.table ? (
          <button
            type="button"
            data-testid="ctx-refresh-tables"
            className="w-full text-left px-3 py-1.5 flex items-center space-x-2 transition-colors hover:bg-[var(--row-alt)] text-[var(--text)]"
            onClick={() => {
              onClose();
              onRefresh();
            }}
          >
            <RefreshCw className="w-3.5 h-3.5 text-emerald-500" />
            <span>{t('tableList.refreshContextMenu', 'Refresh Tables')}</span>
          </button>
        ) : (
          <TableContextMenuContent
            tableName={contextMenu.table.name}
            selectedTables={selectedTables}
            isReadOnly={isReadOnly}
            theme={theme}
            openSubmenu={openSubmenu}
            setOpenSubmenu={setOpenSubmenu}
            onClose={onClose}
            onRefresh={onRefresh}
            onOpenData={onOpenData}
            onOpenStructure={onOpenStructure}
            onOpenSelectedTables={onOpenSelectedTables}
            onEditSelectedStructures={onEditSelectedStructures}
            onQueryTable={onQueryTable}
            onQuerySelectedTables={onQuerySelectedTables}
            onViewObjectDdl={onViewObjectDdl}
            onViewSelectedDdl={onViewSelectedDdl}
            onTriggerImportData={onTriggerImportData}
            onTriggerExportData={onTriggerExportData}
            onTriggerExportSql={onTriggerExportSql}
            onTriggerExportSelectedSql={onTriggerExportSelectedSql}
            onTriggerImportSql={onTriggerImportSql}
            onTriggerRenameTable={onTriggerRenameTable}
            onTriggerMaintenance={onTriggerMaintenance}
            onTriggerTruncateTable={onTriggerTruncateTable}
            onTriggerDropTable={onTriggerDropTable}
            onTriggerDropSelectedTables={() => {}}
          />
        )}
      </div>
    );
  }
);
