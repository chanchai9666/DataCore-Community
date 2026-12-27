import { create } from 'zustand';
import type { CellValue, ColumnMeta } from '../types/db';

function canonicalizeCellValue(val: CellValue | undefined): unknown {
  if (val === undefined || val === null || val === 'Null') return null;
  if (typeof val === 'object') {
    if ('Integer' in val) return { t: 'i', v: val.Integer };
    if ('Float' in val) return { t: 'f', v: val.Float };
    if ('Text' in val) return { t: 's', v: val.Text };
    if ('Boolean' in val) return { t: 'b', v: val.Boolean };
    if ('Bytes' in val) return { t: 'y', v: val.Bytes };
    if ('Json' in val) return { t: 'j', v: val.Json };
  }
  return val;
}

/**
 * Builds a scoped table key that isolates pending edits across connections, schemas,
 * tables, and multiple tabs open to the same table.
 * Falls back to `${connectionId}.${tableName}` only when both schemaName and tabId are omitted.
 */
export function buildTableKey(params: {
  connectionId?: string;
  schemaName?: string;
  tableName?: string;
  tabId?: string;
}): string {
  const conn = params.connectionId || 'default';
  const schema = params.schemaName || '';
  const table = params.tableName || 'query';
  const tab = params.tabId || '';
  if (!schema && !tab) {
    return `${conn}.${table}`;
  }
  return `${conn}::${schema}::${table}::${tab}`;
}

/**
 * Computes a stable row identity key from primary key column values (when present)
 * or from a full original row snapshot (when the table has no primary key).
 * Remains invariant across sorting, paging, filtering, and refreshes.
 */
export function computeRowKey(row: CellValue[], columns: ColumnMeta[]): string {
  const pkEntries: Array<[string, unknown]> = [];
  for (let i = 0; i < columns.length; i++) {
    if (columns[i].is_primary_key) {
      pkEntries.push([columns[i].name, canonicalizeCellValue(row[i])]);
    }
  }
  if (pkEntries.length > 0 && pkEntries.some(([, v]) => v !== null)) {
    return `pk:${JSON.stringify(pkEntries)}`;
  }
  const snapEntries = columns.map((c, i) => [c.name, canonicalizeCellValue(row[i])]);
  return `snap:${JSON.stringify(snapEntries)}`;
}

export function buildCellEditKey(
  change: Pick<CellChange, 'rowKey' | 'rowIndex' | 'colIndex' | 'colName'>
): string {
  if (change.rowKey) {
    return `${change.rowKey}::${change.colName}`;
  }
  return `${change.rowIndex}:${change.colIndex}`;
}

export interface CellChange {
  /** Stable row identity (primary key or original row snapshot). */
  rowKey?: string;
  /** Immutable original row snapshot at staging time for safe SQL targeting. */
  originalRow?: CellValue[];
  rowIndex: number;
  colIndex: number;
  colName: string;
  oldValue: unknown;
  newValue: unknown;
}

export interface StagedRowDelete {
  rowKey: string;
  rowIndex: number;
  originalRow?: CellValue[];
}

export interface TablePendingState {
  // Keyed by `${rowKey}::${colName}` (or `${rowIndex}:${colIndex}` for legacy callers without rowKey)
  cellEdits: Record<string, CellChange>;
  addedRows: Record<string, unknown>[];
  deletedRowIndices: number[];
  // Keyed by stable rowKey with original row snapshot
  deletedRows: Record<string, StagedRowDelete>;
}

export interface PendingChangesStoreState {
  tables: Record<string, TablePendingState>;
  autoCommitModes: Record<string, boolean>;
  setAutoCommitMode: (tableKey: string, enabled: boolean) => void;
  isAutoCommitMode: (tableKey: string) => boolean;
  stageCellEdit: (tableKey: string, change: CellChange) => void;
  stageAddRow: (tableKey: string, initialData?: Record<string, unknown>) => void;
  updateAddedRowCell: (
    tableKey: string,
    addedRowIndex: number,
    colName: string,
    value: unknown
  ) => void;
  stageDeleteRow: (
    tableKey: string,
    rowIndex: number,
    rowKey?: string,
    originalRow?: CellValue[]
  ) => void;
  unstageDeleteRow: (tableKey: string, rowIndexOrKey: number | string) => void;
  discardChanges: (tableKey: string) => void;
  hasPendingChanges: (tableKey: string) => boolean;
  getPendingChangesCount: (tableKey: string) => number;
  getTableChanges: (tableKey: string) => TablePendingState;
  clearAll: () => void;
}

const initialTableState: TablePendingState = {
  cellEdits: {},
  addedRows: [],
  deletedRowIndices: [],
  deletedRows: {},
};

function createEmptyTableState(): TablePendingState {
  return {
    cellEdits: {},
    addedRows: [],
    deletedRowIndices: [],
    deletedRows: {},
  };
}

export const usePendingChangesStore = create<PendingChangesStoreState>((set, get) => ({
  tables: {},
  autoCommitModes: {},

  setAutoCommitMode: (tableKey: string, enabled: boolean) => {
    set((state) => ({
      autoCommitModes: {
        ...state.autoCommitModes,
        [tableKey]: enabled,
      },
    }));
  },

  isAutoCommitMode: (tableKey: string) => {
    const val = get().autoCommitModes[tableKey];
    return val !== undefined ? val : true;
  },

  stageCellEdit: (tableKey: string, change: CellChange) => {
    set((state) => {
      const currentTable = state.tables[tableKey] || createEmptyTableState();
      const cellKey = buildCellEditKey(change);

      // If new value equals old value, remove pending edit
      if (change.newValue === change.oldValue) {
        const remainingEdits = { ...currentTable.cellEdits };
        delete remainingEdits[cellKey];
        return {
          tables: {
            ...state.tables,
            [tableKey]: {
              ...currentTable,
              cellEdits: remainingEdits,
            },
          },
        };
      }

      const storedChange: CellChange = change.originalRow
        ? { ...change, originalRow: [...change.originalRow] }
        : change;

      return {
        tables: {
          ...state.tables,
          [tableKey]: {
            ...currentTable,
            cellEdits: {
              ...currentTable.cellEdits,
              [cellKey]: storedChange,
            },
          },
        },
      };
    });
  },

  stageAddRow: (tableKey: string, initialData: Record<string, unknown> = {}) => {
    set((state) => {
      const currentTable = state.tables[tableKey] || createEmptyTableState();
      return {
        tables: {
          ...state.tables,
          [tableKey]: {
            ...currentTable,
            addedRows: [...currentTable.addedRows, initialData],
          },
        },
      };
    });
  },

  updateAddedRowCell: (
    tableKey: string,
    addedRowIndex: number,
    colName: string,
    value: unknown
  ) => {
    set((state) => {
      const currentTable = state.tables[tableKey];
      if (!currentTable || addedRowIndex < 0 || addedRowIndex >= currentTable.addedRows.length) {
        return state;
      }
      const nextAddedRows = [...currentTable.addedRows];
      nextAddedRows[addedRowIndex] = {
        ...nextAddedRows[addedRowIndex],
        [colName]: value,
      };
      return {
        tables: {
          ...state.tables,
          [tableKey]: {
            ...currentTable,
            addedRows: nextAddedRows,
          },
        },
      };
    });
  },

  stageDeleteRow: (
    tableKey: string,
    rowIndex: number,
    rowKey?: string,
    originalRow?: CellValue[]
  ) => {
    set((state) => {
      const currentTable = state.tables[tableKey] || createEmptyTableState();
      if (rowKey) {
        if (currentTable.deletedRows[rowKey]) return state;
        return {
          tables: {
            ...state.tables,
            [tableKey]: {
              ...currentTable,
              deletedRows: {
                ...currentTable.deletedRows,
                [rowKey]: {
                  rowKey,
                  rowIndex,
                  originalRow: originalRow ? [...originalRow] : undefined,
                },
              },
            },
          },
        };
      }
      if (currentTable.deletedRowIndices.includes(rowIndex)) return state;
      return {
        tables: {
          ...state.tables,
          [tableKey]: {
            ...currentTable,
            deletedRowIndices: [...currentTable.deletedRowIndices, rowIndex],
          },
        },
      };
    });
  },

  unstageDeleteRow: (tableKey: string, rowIndexOrKey: number | string) => {
    set((state) => {
      const currentTable = state.tables[tableKey];
      if (!currentTable) return state;
      if (typeof rowIndexOrKey === 'string') {
        const nextDeletedRows = { ...currentTable.deletedRows };
        delete nextDeletedRows[rowIndexOrKey];
        return {
          tables: {
            ...state.tables,
            [tableKey]: {
              ...currentTable,
              deletedRows: nextDeletedRows,
            },
          },
        };
      }
      const nextDeletedRows = { ...currentTable.deletedRows };
      for (const [k, del] of Object.entries(nextDeletedRows)) {
        if (del.rowIndex === rowIndexOrKey) {
          delete nextDeletedRows[k];
        }
      }
      return {
        tables: {
          ...state.tables,
          [tableKey]: {
            ...currentTable,
            deletedRowIndices: currentTable.deletedRowIndices.filter((r) => r !== rowIndexOrKey),
            deletedRows: nextDeletedRows,
          },
        },
      };
    });
  },

  discardChanges: (tableKey: string) => {
    set((state) => {
      const newTables = { ...state.tables };
      delete newTables[tableKey];
      return { tables: newTables };
    });
  },

  hasPendingChanges: (tableKey: string) => {
    const table = get().tables[tableKey];
    if (!table) return false;
    return (
      Object.keys(table.cellEdits).length > 0 ||
      table.addedRows.length > 0 ||
      table.deletedRowIndices.length > 0 ||
      Object.keys(table.deletedRows || {}).length > 0
    );
  },

  getPendingChangesCount: (tableKey: string) => {
    const table = get().tables[tableKey];
    if (!table) return 0;
    return (
      Object.keys(table.cellEdits).length +
      table.addedRows.length +
      table.deletedRowIndices.length +
      Object.keys(table.deletedRows || {}).length
    );
  },

  getTableChanges: (tableKey: string) => {
    return get().tables[tableKey] || initialTableState;
  },

  clearAll: () => {
    set({ tables: {}, autoCommitModes: {} });
  },
}));

export default usePendingChangesStore;
