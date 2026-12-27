import React, { Suspense, lazy } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useModalStore } from '../../stores/modalStore';

const ExportModal = lazy(() => import('./ExportModal').then((m) => ({ default: m.ExportModal })));
const ImportModal = lazy(() => import('./ImportModal').then((m) => ({ default: m.ImportModal })));
const ExportSqlModal = lazy(() =>
  import('./ExportSqlModal').then((m) => ({ default: m.ExportSqlModal }))
);
const ImportSqlModal = lazy(() =>
  import('./ImportSqlModal').then((m) => ({ default: m.ImportSqlModal }))
);

export interface TransferModalHostProps {
  disabled?: boolean;
}

export const TransferModalHost: React.FC<TransferModalHostProps> = ({ disabled = false }) => {
  const { activeTransferModal, isMinimized, closeTransferModal } = useModalStore(
    useShallow((s) => ({
      activeTransferModal: s.activeTransferModal,
      isMinimized: s.isMinimized,
      closeTransferModal: s.closeTransferModal,
    }))
  );

  if (!activeTransferModal) {
    return null;
  }

  const isImportModal =
    activeTransferModal.type === 'import' ||
    activeTransferModal.type === 'importSql';

  if (disabled && !isImportModal) {
    return null;
  }

  const isHidden = disabled || (isImportModal && isMinimized);

  const renderModal = () => {
    switch (activeTransferModal.type) {
      case 'export':
        return (
          <ExportModal
            isOpen={true}
            onClose={closeTransferModal}
            connectionId={activeTransferModal.connectionId}
            tableName={activeTransferModal.tableName}
            schemaName={activeTransferModal.schemaName}
            driver={activeTransferModal.driver}
            initialQuery={activeTransferModal.initialQuery}
            totalRows={activeTransferModal.totalRows}
          />
        );
      case 'import':
        return (
          <ImportModal
            isOpen={true}
            isHidden={isHidden}
            onClose={closeTransferModal}
            connectionId={activeTransferModal.connectionId}
            tableName={activeTransferModal.tableName}
            tableColumns={activeTransferModal.tableColumns}
            onImportSuccess={activeTransferModal.onImportSuccess}
          />
        );
      case 'exportSql':
        return (
          <ExportSqlModal
            isOpen={true}
            onClose={closeTransferModal}
            connectionId={activeTransferModal.connectionId}
            tableName={activeTransferModal.tableName}
            tableNames={activeTransferModal.tableNames}
            databaseName={activeTransferModal.databaseName}
            schemaName={activeTransferModal.schemaName}
          />
        );
      case 'importSql':
        return (
          <ImportSqlModal
            isOpen={true}
            isHidden={isHidden}
            onClose={closeTransferModal}
            connectionId={activeTransferModal.connectionId}
            databaseName={activeTransferModal.databaseName}
            schemaName={activeTransferModal.schemaName}
            onSuccess={activeTransferModal.onSuccess}
          />
        );
      default:
        return null;
    }
  };

  return <Suspense fallback={null}>{renderModal()}</Suspense>;
};
