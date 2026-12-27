import { describe, it, expect, beforeEach } from 'vitest';
import {
  clampCellFileSizeMb,
  DEFAULT_CELL_FILE_SIZE_MB,
  MAX_CELL_FILE_SIZE_MB,
  MIN_CELL_FILE_SIZE_MB,
  useCellFileLimitStore,
} from './cellFileLimitStore';

describe('cellFileLimitStore', () => {
  beforeEach(() => {
    useCellFileLimitStore.setState({ maxCellFileSizeMb: DEFAULT_CELL_FILE_SIZE_MB });
  });

  it('clamps values to [1, 100] MB and handles non-finite inputs', () => {
    expect(clampCellFileSizeMb(0)).toBe(MIN_CELL_FILE_SIZE_MB);
    expect(clampCellFileSizeMb(-5)).toBe(MIN_CELL_FILE_SIZE_MB);
    expect(clampCellFileSizeMb(500)).toBe(MAX_CELL_FILE_SIZE_MB);
    expect(clampCellFileSizeMb(NaN)).toBe(DEFAULT_CELL_FILE_SIZE_MB);
    expect(clampCellFileSizeMb(49.6)).toBe(50);
  });

  it('updates maxCellFileSizeMb via setMaxCellFileSizeMb', () => {
    expect(useCellFileLimitStore.getState().maxCellFileSizeMb).toBe(25);
    useCellFileLimitStore.getState().setMaxCellFileSizeMb(100);
    expect(useCellFileLimitStore.getState().maxCellFileSizeMb).toBe(100);
    useCellFileLimitStore.getState().setMaxCellFileSizeMb(10);
    expect(useCellFileLimitStore.getState().maxCellFileSizeMb).toBe(10);
  });
});
