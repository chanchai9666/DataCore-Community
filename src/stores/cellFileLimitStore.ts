import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const MIN_CELL_FILE_SIZE_MB = 1;
export const MAX_CELL_FILE_SIZE_MB = 100;
export const DEFAULT_CELL_FILE_SIZE_MB = 25;
export const CELL_FILE_SIZE_PRESETS_MB = [10, 25, 50, 100] as const;

export function clampCellFileSizeMb(mb: number): number {
  if (!Number.isFinite(mb)) return DEFAULT_CELL_FILE_SIZE_MB;
  return Math.min(MAX_CELL_FILE_SIZE_MB, Math.max(MIN_CELL_FILE_SIZE_MB, Math.round(mb)));
}

interface CellFileLimitState {
  maxCellFileSizeMb: number;
  setMaxCellFileSizeMb: (mb: number) => void;
}

export const useCellFileLimitStore = create<CellFileLimitState>()(
  persist(
    (set) => ({
      maxCellFileSizeMb: DEFAULT_CELL_FILE_SIZE_MB,
      setMaxCellFileSizeMb: (mb) =>
        set({ maxCellFileSizeMb: clampCellFileSizeMb(mb) }),
    }),
    {
      name: 'datacore-cell-file-limit',
    }
  )
);
