import { create } from 'zustand';
import type { TableTabState } from '../components/layout/useTableTabData';

export interface TableStatusMessage {
  type: 'success' | 'error';
  text: string;
}

export interface TableTabStoreState {
  tableStates: Record<string, TableTabState>;
  tableStatusMessages: Record<string, TableStatusMessage>;
  setTableStates: (
    updater:
      | Record<string, TableTabState>
      | ((prev: Record<string, TableTabState>) => Record<string, TableTabState>)
  ) => void;
  removeTableState: (tabId: string) => void;
  setTableStatusMessage: (tabId: string, message: TableStatusMessage | null) => void;
  clearAll: () => void;
}

export const useTableTabStore = create<TableTabStoreState>()((set) => ({
  tableStates: {},
  tableStatusMessages: {},
  setTableStates: (updater) =>
    set((state) => ({
      tableStates: typeof updater === 'function' ? updater(state.tableStates) : updater,
    })),
  removeTableState: (tabId) =>
    set((state) => {
      if (!(tabId in state.tableStates) && !(tabId in state.tableStatusMessages)) {
        return state;
      }
      const nextStates = { ...state.tableStates };
      delete nextStates[tabId];
      const nextMessages = { ...state.tableStatusMessages };
      delete nextMessages[tabId];
      return { tableStates: nextStates, tableStatusMessages: nextMessages };
    }),
  setTableStatusMessage: (tabId, message) =>
    set((state) => {
      if (message === null) {
        if (!(tabId in state.tableStatusMessages)) return state;
        const next = { ...state.tableStatusMessages };
        delete next[tabId];
        return { tableStatusMessages: next };
      }
      return {
        tableStatusMessages: {
          ...state.tableStatusMessages,
          [tabId]: message,
        },
      };
    }),
  clearAll: () => set({ tableStates: {}, tableStatusMessages: {} }),
}));
