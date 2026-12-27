import { create } from 'zustand';
import type { QueryHistoryItem } from '../types/queryHistory';
import { redactSensitiveSql } from '../utils/sqlSanitizer';
import { readJsonStorage, writeJsonStorage } from '../utils/safeStorage';

export const MAX_QUERY_HISTORY_ITEMS = 200;
const STORAGE_KEY = 'datacore_query_history_v1';

function loadStoredHistory(): QueryHistoryItem[] {
  const parsed = readJsonStorage<unknown>(STORAGE_KEY, null, 'query-history');
  return Array.isArray(parsed) ? (parsed as QueryHistoryItem[]) : [];
}

function persistStoredHistory(items: QueryHistoryItem[]) {
  writeJsonStorage(STORAGE_KEY, items, 'query-history');
}

export interface QueryHistoryStoreState {
  history: QueryHistoryItem[];
  addHistoryItem: (
    item: Omit<QueryHistoryItem, 'id' | 'executedAt'> & { id?: string; executedAt?: number }
  ) => void;
  removeHistoryItem: (id: string) => void;
  clearAll: () => void;
}

export const useQueryHistoryStore = create<QueryHistoryStoreState>((set, get) => ({
  history: loadStoredHistory(),

  addHistoryItem: (item) => {
    const newItem: QueryHistoryItem = {
      ...item,
      id: item.id || `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      executedAt: item.executedAt || Date.now(),
      sql: redactSensitiveSql(item.sql),
      ...(item.errorMessage !== undefined
        ? { errorMessage: redactSensitiveSql(item.errorMessage) }
        : {}),
    };

    const nextHistory = [newItem, ...get().history.filter((h) => h.id !== newItem.id)].slice(
      0,
      MAX_QUERY_HISTORY_ITEMS
    );

    set({ history: nextHistory });
    persistStoredHistory(nextHistory);
  },

  removeHistoryItem: (id) => {
    const nextHistory = get().history.filter((h) => h.id !== id);
    set({ history: nextHistory });
    persistStoredHistory(nextHistory);
  },

  clearAll: () => {
    set({ history: [] });
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  },
}));
