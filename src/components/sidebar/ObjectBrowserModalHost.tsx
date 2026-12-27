import React, { Suspense, lazy } from 'react';
import { openTableTab } from './tabHelpers';

const FolderModal = lazy(() =>
  import('./FolderModal').then((m) => ({ default: m.FolderModal }))
);
const CreateTableModal = lazy(() =>
  import('../structure/CreateTableModal').then((m) => ({ default: m.CreateTableModal }))
);
const DropTableModal = lazy(() =>
  import('../structure/DropTableModal').then((m) => ({ default: m.DropTableModal }))
);
const TruncateTableModal = lazy(() =>
  import('../structure/TruncateTableModal').then((m) => ({ default: m.TruncateTableModal }))
);
const RenameTableModal = lazy(() =>
  import('../structure/RenameTableModal').then((m) => ({ default: m.RenameTableModal }))
);
const TableMaintenanceModal = lazy(() =>
  import('../structure/TableMaintenanceModal').then((m) => ({ default: m.TableMaintenanceModal }))
);
const CreateDatabaseModal = lazy(() =>
  import('../structure/CreateDatabaseModal').then((m) => ({ default: m.CreateDatabaseModal }))
);
const DropDatabaseModal = lazy(() =>
  import('../structure/DropDatabaseModal').then((m) => ({ default: m.DropDatabaseModal }))
);
const CreateSchemaModal = lazy(() =>
  import('../structure/CreateSchemaModal').then((m) => ({ default: m.CreateSchemaModal }))
);
const CreateViewModal = lazy(() =>
  import('../structure/CreateViewModal').then((m) => ({ default: m.CreateViewModal }))
);
const CreateTriggerModal = lazy(() =>
  import('../structure/CreateTriggerModal').then((m) => ({ default: m.CreateTriggerModal }))
);
const DropObjectModal = lazy(() =>
  import('../structure/DropObjectModal').then((m) => ({ default: m.DropObjectModal }))
);
const ExecuteProcedureModal = lazy(() =>
  import('../structure/ExecuteProcedureModal').then((m) => ({ default: m.ExecuteProcedureModal }))
);

export type BrowserModalTarget =
  | { kind: 'createTable'; connectionId: string; schemaName?: string; driver?: string }
  | { kind: 'createView'; connectionId: string; schemaName?: string; databaseName?: string; driver?: string }
  | {
      kind: 'createTrigger';
      connectionId: string;
      schemaName?: string;
      databaseName?: string;
      driver?: string;
      availableTables?: string[];
      initialTableName?: string;
    }
  | {
      kind: 'dropObject';
      connectionId: string;
      objectType: 'view' | 'materialized_view' | 'trigger' | 'procedure';
      objectName: string;
      tableName?: string;
      schemaName?: string;
      databaseName?: string;
      identityArgs?: string;
      driver?: string;
    }
  | {
      kind: 'executeProcedure';
      connectionId: string;
      procedureName: string;
      schemaName?: string;
      databaseName?: string;
      identityArgs?: string;
      driver?: string;
    }
  | { kind: 'createDatabase'; connectionId: string; connectionName?: string; driver?: string }
  | {
      kind: 'dropDatabase';
      connectionId: string;
      connectionName?: string;
      databaseName: string;
      driver?: string;
    }
  | { kind: 'createSchema'; connectionId: string; connectionName?: string; driver?: string }
  | { kind: 'dropTable'; connectionId: string; tableName: string; schemaName?: string; databaseName?: string; driver?: string }
  | { kind: 'truncateTable'; connectionId: string; tableName: string; schemaName?: string; databaseName?: string; driver?: string }
  | { kind: 'renameTable'; connectionId: string; tableName: string; schemaName?: string; databaseName?: string; driver?: string }
  | { kind: 'maintenanceTable'; connectionId: string; tableName: string; schemaName?: string; databaseName?: string; driver?: string };

export interface FolderModalState {
  isOpen: boolean;
  mode: 'create' | 'rename' | 'color';
  folderName?: string;
}

export interface ObjectBrowserModalHostProps {
  modalTarget: BrowserModalTarget | null;
  onCloseModal: () => void;
  folderModal: FolderModalState;
  onCloseFolderModal: () => void;
  folderMetadata: Record<string, { color?: string }>;
  allFolderNames: string[];
  onFolderModalSubmit: (data: { name: string; color: string }) => Promise<void>;
  onRefreshSchema: (connectionId: string) => void;
}

export const ObjectBrowserModalHost: React.FC<ObjectBrowserModalHostProps> = React.memo(
  function ObjectBrowserModalHost({
    modalTarget,
    onCloseModal,
    folderModal,
    onCloseFolderModal,
    folderMetadata,
    allFolderNames,
    onFolderModalSubmit,
    onRefreshSchema,
  }) {
    return (
      <Suspense fallback={null}>
        {modalTarget?.kind === 'createDatabase' && (
          <CreateDatabaseModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            connectionName={modalTarget.connectionName}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'dropDatabase' && (
          <DropDatabaseModal
            isOpen={true}
            databaseName={modalTarget.databaseName}
            connectionId={modalTarget.connectionId}
            connectionName={modalTarget.connectionName}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'createSchema' && (
          <CreateSchemaModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            connectionName={modalTarget.connectionName}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'createTable' && (
          <CreateTableModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            schemaName={modalTarget.schemaName}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={(newTableName, newSchema) => {
              onRefreshSchema(modalTarget.connectionId);
              openTableTab({
                connectionId: modalTarget.connectionId,
                tableName: newTableName,
                schemaName: newSchema || modalTarget.schemaName,
                viewMode: 'structure',
              });
            }}
          />
        )}

        {modalTarget?.kind === 'createView' && (
          <CreateViewModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'createTrigger' && (
          <CreateTriggerModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            driver={modalTarget.driver}
            availableTables={modalTarget.availableTables}
            initialTableName={modalTarget.initialTableName}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'dropObject' && (
          <DropObjectModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            objectType={modalTarget.objectType}
            objectName={modalTarget.objectName}
            tableName={modalTarget.tableName}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            identityArgs={modalTarget.identityArgs}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'executeProcedure' && (
          <ExecuteProcedureModal
            isOpen={true}
            connectionId={modalTarget.connectionId}
            procedureName={modalTarget.procedureName}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            identityArgs={modalTarget.identityArgs}
            driver={modalTarget.driver}
            onClose={onCloseModal}
          />
        )}

        {modalTarget?.kind === 'truncateTable' && (
          <TruncateTableModal
            isOpen={true}
            tableName={modalTarget.tableName}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            connectionId={modalTarget.connectionId}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('datacore:refresh-active-tab'));
              }
            }}
          />
        )}

        {modalTarget?.kind === 'dropTable' && (
          <DropTableModal
            isOpen={true}
            tableName={modalTarget.tableName}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            connectionId={modalTarget.connectionId}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'renameTable' && (
          <RenameTableModal
            isOpen={true}
            tableName={modalTarget.tableName}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            connectionId={modalTarget.connectionId}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {modalTarget?.kind === 'maintenanceTable' && (
          <TableMaintenanceModal
            isOpen={true}
            tableName={modalTarget.tableName}
            schemaName={modalTarget.schemaName}
            databaseName={modalTarget.databaseName}
            connectionId={modalTarget.connectionId}
            driver={modalTarget.driver}
            onClose={onCloseModal}
            onSuccess={() => {
              onRefreshSchema(modalTarget.connectionId);
            }}
          />
        )}

        {folderModal.isOpen && (
          <FolderModal
            isOpen={folderModal.isOpen}
            onClose={onCloseFolderModal}
            mode={folderModal.mode}
            initialFolderName={folderModal.folderName}
            initialColor={folderModal.folderName ? folderMetadata[folderModal.folderName]?.color : '#3b82f6'}
            existingFolders={allFolderNames}
            onSubmit={onFolderModalSubmit}
          />
        )}
      </Suspense>
    );
  }
);
