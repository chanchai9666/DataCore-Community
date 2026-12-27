import { create } from 'zustand';

export type TransferModalRequest =
  | {
      type: 'export';
      connectionId: string;
      tableName: string;
      databaseName?: string;
      schemaName?: string;
      driver?: string;
      initialQuery?: string;
      totalRows?: number;
    }
  | {
      type: 'import';
      connectionId: string;
      tableName: string;
      databaseName?: string;
      tableColumns: { name: string; dataType: string }[];
      onImportSuccess?: () => void;
    }
  | {
      type: 'exportSql';
      connectionId: string;
      tableName?: string;
      tableNames?: string[];
      databaseName?: string;
      schemaName?: string;
    }
  | {
      type: 'importSql';
      connectionId: string;
      databaseName?: string;
      schemaName?: string;
      onSuccess?: () => void;
    };

export interface ModalStoreState {
  activeTransferModal: TransferModalRequest | null;
  isMinimized: boolean;
  backgroundSummaryLabel: string | null;
  openTransferModal: (request: TransferModalRequest) => void;
  closeTransferModal: () => void;
  minimizeTransferModal: () => void;
  restoreTransferModal: () => void;
  setBackgroundSummaryLabel: (label: string | null) => void;
}

export const useModalStore = create<ModalStoreState>()((set) => ({
  activeTransferModal: null,
  isMinimized: false,
  backgroundSummaryLabel: null,
  openTransferModal: (request) =>
    set({ activeTransferModal: request, isMinimized: false, backgroundSummaryLabel: null }),
  closeTransferModal: () =>
    set({ activeTransferModal: null, isMinimized: false, backgroundSummaryLabel: null }),
  minimizeTransferModal: () => set({ isMinimized: true }),
  restoreTransferModal: () => set({ isMinimized: false, backgroundSummaryLabel: null }),
  setBackgroundSummaryLabel: (label) => set({ backgroundSummaryLabel: label }),
}));
