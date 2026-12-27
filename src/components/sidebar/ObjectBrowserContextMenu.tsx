import React, { useEffect, useRef, useState } from 'react';
import type { ConnectionConfig } from '../../types/db';
import { useContextMenuPosition } from '../../hooks/useContextMenuPosition';
import type { BrowserTreeNode } from './ConnectionTreeNode';
import type { BrowserModalTarget } from './ObjectBrowserModalHost';
import { ConnectionContextMenuItems } from './ConnectionContextMenuItems';
import { TableViewContextMenuItems } from './TableViewContextMenuItems';
import { SchemaObjectContextMenuItems } from './SchemaObjectContextMenuItems';

export interface ObjectBrowserContextMenuState {
  mouseX: number;
  mouseY: number;
  node: BrowserTreeNode;
  selectedTableNames?: string[];
}

export interface ObjectBrowserContextMenuProps {
  contextMenu: ObjectBrowserContextMenuState;
  connections: ConnectionConfig[];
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
  onOpenTable: (node: BrowserTreeNode) => void;
  onOpenTableList: (node: BrowserTreeNode) => void;
  onEditStructure: (node: BrowserTreeNode) => void;
  onNewTable: (node: BrowserTreeNode) => void;
  onNewView?: (node: BrowserTreeNode) => void;
  onNewTrigger?: (node: BrowserTreeNode) => void;
  onNewProcedure?: (node: BrowserTreeNode) => void;
  onEditProcedure?: (node: BrowserTreeNode) => void;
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
  getTargetColumns: (clickedNode: BrowserTreeNode) => BrowserTreeNode[];
  onCopyColumnNames: (cols: BrowserTreeNode[]) => void;
  onCopyColumnNamesAndTypes: (cols: BrowserTreeNode[]) => void;
}

export const ObjectBrowserContextMenu: React.FC<ObjectBrowserContextMenuProps> = React.memo(
  function ObjectBrowserContextMenu(props) {
    const { contextMenu, onClose } = props;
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

    const { node } = contextMenu;

    return (
      <div
        ref={contextMenuRef}
        role="menu"
        data-testid="object-browser-context-menu"
        className="fixed z-50 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-xl py-1 text-xs text-gray-800 dark:text-gray-200 w-max min-w-[220px] whitespace-nowrap overflow-visible"
        style={{ top: menuPosition.top, left: menuPosition.left }}
        onClick={(e) => e.stopPropagation()}
      >
        {(node.nodeType === 'connection' || node.nodeType === 'connection-folder') && (
          <ConnectionContextMenuItems
            node={node}
            connectedConnectionIds={props.connectedConnectionIds}
            allFolderNames={props.allFolderNames}
            folderMetadata={props.folderMetadata}
            onClose={onClose}
            onSetModalTarget={props.onSetModalTarget}
            onNewConnection={props.onNewConnection}
            onConnect={props.onConnect}
            onDisconnect={props.onDisconnect}
            onEditConnection={props.onEditConnection}
            onDuplicateConnection={props.onDuplicateConnection}
            onDeleteConnection={props.onDeleteConnection}
            onRefresh={props.onRefresh}
            onMoveConnection={props.onMoveConnection}
            onOpenFolderModalForMove={props.onOpenFolderModalForMove}
            onOpenFolderModal={props.onOpenFolderModal}
            onDeleteFolder={props.onDeleteFolder}
            onExportSql={props.onExportSql}
            onImportSql={props.onImportSql}
            onNewQuery={props.onNewQuery}
          />
        )}

        {(node.nodeType === 'table' || node.nodeType === 'view') && (
          <TableViewContextMenuItems
            node={node}
            selectedTableNames={contextMenu.selectedTableNames}
            connections={props.connections}
            openSubmenu={openSubmenu}
            setOpenSubmenu={setOpenSubmenu}
            onClose={onClose}
            onSetModalTarget={props.onSetModalTarget}
            onRefresh={props.onRefresh}
            onOpenTable={props.onOpenTable}
            onEditStructure={props.onEditStructure}
            onRenameTable={props.onRenameTable}
            onMaintenanceTable={props.onMaintenanceTable}
            onDropTable={props.onDropTable}
            onTruncateTable={props.onTruncateTable}
            onImportTable={props.onImportTable}
            onExportTable={props.onExportTable}
            onExportSql={props.onExportSql}
            onImportSql={props.onImportSql}
            onNewQuery={props.onNewQuery}
            onRefreshMaterializedView={props.onRefreshMaterializedView}
            onShowViewDdl={props.onShowViewDdl}
            onViewObjectDdl={props.onViewObjectDdl}
            onCopyName={props.onCopyName}
            onCopySelectedNames={props.onCopySelectedNames}
            onOpenSelectedTables={props.onOpenSelectedTables}
            onEditSelectedStructures={props.onEditSelectedStructures}
            onQuerySelectedTables={props.onQuerySelectedTables}
            onViewSelectedDdl={props.onViewSelectedDdl}
            onExportSelectedSql={props.onExportSelectedSql}
          />
        )}

        {node.nodeType !== 'connection' &&
          node.nodeType !== 'connection-folder' &&
          node.nodeType !== 'table' &&
          node.nodeType !== 'view' && (
            <SchemaObjectContextMenuItems
              node={node}
              onClose={onClose}
              onSetModalTarget={props.onSetModalTarget}
              onRefresh={props.onRefresh}
              onOpenTableList={props.onOpenTableList}
              onNewTable={props.onNewTable}
              onNewView={props.onNewView}
              onNewTrigger={props.onNewTrigger}
              onNewProcedure={props.onNewProcedure}
              onEditProcedure={props.onEditProcedure}
              onExportSql={props.onExportSql}
              onImportSql={props.onImportSql}
              onNewQuery={props.onNewQuery}
              onViewObjectDdl={props.onViewObjectDdl}
              onCopyName={props.onCopyName}
              getTargetColumns={props.getTargetColumns}
              onCopyColumnNames={props.onCopyColumnNames}
              onCopyColumnNamesAndTypes={props.onCopyColumnNamesAndTypes}
            />
          )}
      </div>
    );
  }
);
