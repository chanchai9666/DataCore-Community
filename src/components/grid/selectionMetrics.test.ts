import { describe, it, expect } from 'vitest';
import { CompactSelection, type GridSelection } from '@glideapps/glide-data-grid';
import type { CellValue, QueryResult } from '../../types/db';
import {
  computeGridSelectionTelemetry,
  createChunkedSelectionTelemetry,
  estimateSelectedCellCount,
} from './selectionMetrics';

function makeData(rows: CellValue[][], colNames = ['id', 'price', 'name', 'flag']): QueryResult {
  return {
    columns: colNames.map((name) => ({ name, data_type: 'TEXT', nullable: true })),
    rows,
    rows_affected: rows.length,
    execution_time_ms: 1,
  };
}

function emptySelection(): GridSelection {
  return {
    columns: CompactSelection.empty(),
    rows: CompactSelection.empty(),
    current: undefined,
  };
}

describe('selectionMetrics', () => {
  it('returns null for empty or single-cell selection', () => {
    const data = makeData([[{ Integer: 1 }, { Float: 10.5 }, { Text: 'a' }, { Boolean: true }]]);
    expect(computeGridSelectionTelemetry(data, emptySelection())).toBeNull();

    const singleSel: GridSelection = {
      ...emptySelection(),
      current: {
        cell: [0, 0],
        range: { x: 0, y: 0, width: 1, height: 1 },
        rangeStack: [],
      },
    };
    expect(computeGridSelectionTelemetry(data, singleSel)).toBeNull();
  });

  it('computes exact SUM/AVG across range, ignoring booleans, nulls, non-numeric strings, and masked columns', () => {
    const data = makeData([
      [{ Integer: 1 }, { Float: 10.5 }, { Text: 'hello' }, { Boolean: true }],
      [{ Integer: 2 }, { Text: '20.5' }, null, { Boolean: false }],
      [{ Integer: 3 }, 'Null', { Text: '30' }, { Integer: 99 }],
    ]);

    const rangeSel: GridSelection = {
      ...emptySelection(),
      current: {
        cell: [0, 0],
        range: { x: 0, y: 0, width: 4, height: 3 },
        rangeStack: [],
      },
    };

    // Mask column 0 ('id') -> its 3 cells count toward cellCount but not SUM/AVG
    const masked = new Set<number>([0]);
    const res = computeGridSelectionTelemetry(data, rangeSel, masked);
    expect(res).toEqual({
      cellCount: 12,
      numericCount: 4, // 10.5, 20.5, 30, 99
      sum: 160,
      avg: 40,
      isCalculating: false,
    });
  });

  it('deduplicates overlapping multi-ranges in rangeStack accurately', () => {
    const data = makeData([
      [{ Integer: 10 }, { Integer: 20 }],
      [{ Integer: 30 }, { Integer: 40 }],
    ]);
    const multiSel: GridSelection = {
      ...emptySelection(),
      current: {
        cell: [0, 0],
        range: { x: 0, y: 0, width: 2, height: 1 }, // [10, 20]
        rangeStack: [{ x: 1, y: 0, width: 1, height: 2 }], // [20, 40] -> 20 overlaps
      },
    };
    const res = computeGridSelectionTelemetry(data, multiSel);
    expect(res).toEqual({
      cellCount: 3,
      numericCount: 3,
      sum: 70,
      avg: 70 / 3,
      isCalculating: false,
    });
  });

  it('supports column and row selections', () => {
    const data = makeData([
      [{ Integer: 2 }, { Integer: 4 }],
      [{ Integer: 6 }, { Integer: 8 }],
    ]);

    const colSel: GridSelection = {
      columns: CompactSelection.fromSingleSelection([1, 2]),
      rows: CompactSelection.empty(),
      current: undefined,
    };
    expect(computeGridSelectionTelemetry(data, colSel)).toEqual({
      cellCount: 2,
      numericCount: 2,
      sum: 12,
      avg: 6,
      isCalculating: false,
    });

    const rowSel: GridSelection = {
      columns: CompactSelection.empty(),
      rows: CompactSelection.fromSingleSelection([0, 2]),
      current: undefined,
    };
    expect(computeGridSelectionTelemetry(data, rowSel)).toEqual({
      cellCount: 8,
      numericCount: 4,
      sum: 20,
      avg: 5,
      isCalculating: false,
    });
  });

  it('computes 100% exact SUM/AVG across 120,000 cells via chunked runner', () => {
    const rowCount = 60_000;
    const rows: CellValue[][] = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
      rows[i] = [{ Integer: 1 }, { Integer: 2 }];
    }
    const data = makeData(rows, ['a', 'b']);
    const fullSel: GridSelection = {
      columns: CompactSelection.fromSingleSelection([0, 2]),
      rows: CompactSelection.fromSingleSelection([0, rowCount]),
      current: undefined,
    };

    expect(estimateSelectedCellCount(data, fullSel)).toBe(120_000);

    const runner = createChunkedSelectionTelemetry(data, fullSel, undefined, 50_000);
    expect(runner.step()).toBe(false);
    expect(runner.getResult()?.isCalculating).toBe(true);

    expect(runner.step()).toBe(false);
    expect(runner.step()).toBe(true);

    expect(runner.getResult()).toEqual({
      cellCount: 120_000,
      numericCount: 120_000,
      sum: 180_000,
      avg: 1.5,
      isCalculating: false,
    });
  });
});
