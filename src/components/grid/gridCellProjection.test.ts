import { describe, it, expect, vi } from 'vitest';
import { type GridCell } from '@glideapps/glide-data-grid';
import * as pendingStore from '../../stores/pendingChangesStore';
import type { CellValue, ColumnMeta, QueryResult } from '../../types/db';
import { createGridCellProjector } from './gridCellProjection';

function makeResult(rows: CellValue[][], cols?: ColumnMeta[]): QueryResult {
  return {
    columns: cols ?? [
      { name: 'id', data_type: 'INTEGER', nullable: false, is_primary_key: true },
      { name: 'email', data_type: 'TEXT', nullable: true },
      { name: 'amount', data_type: 'INTEGER', nullable: true },
      { name: 'user_id', data_type: 'INTEGER', nullable: true },
    ],
    rows,
    rows_affected: rows.length,
    execution_time_ms: 1,
  };
}

describe('createGridCellProjector', () => {
  it('caches GridCell instances per row and preserves cache when lazy rows are appended', () => {
    const rowCache = new WeakMap<CellValue[], (GridCell | undefined)[]>();
    const row0: CellValue[] = [{ Integer: 1 }, { Text: 'a@test.com' }, { Integer: 50 }, { Integer: 10 }];
    const row1: CellValue[] = [{ Integer: 2 }, { Text: 'b@test.com' }, { Integer: 99 }, { Integer: 20 }];

    const p1 = createGridCellProjector({
      data: makeResult([row0]),
      theme: 'dark',
      rowCache,
    });

    const first = p1.getCellContent([0, 0]);
    const second = p1.getCellContent([0, 0]);
    expect(second).toBe(first);

    // Simulate Lazy-All appending row1 while keeping row0 reference and rowCache
    const p2 = createGridCellProjector({
      data: makeResult([row0, row1]),
      theme: 'dark',
      rowCache,
    });

    expect(p2.getCellContent([0, 0])).toBe(first);
    expect((p2.getCellContent([0, 1]) as any).data).toBe(2);
  });

  it('does not compute rowKey eagerly when there are no pending edits or deletes', () => {
    const spy = vi.spyOn(pendingStore, 'computeRowKey');
    const row0: CellValue[] = [{ Integer: 1 }, { Text: 'a@test.com' }, { Integer: 10 }, { Integer: 5 }];
    const projector = createGridCellProjector({
      data: makeResult([row0]),
      theme: 'light',
    });

    projector.getCellContent([0, 0]);
    projector.getCellContent([1, 0]);
    expect(spy).not.toHaveBeenCalled();

    const key = projector.getRowKey(0);
    expect(key).toContain('pk:');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(projector.getRowKey(0)).toBe(key);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('applies FK badges on foreign key cells', () => {
    const row0: CellValue[] = [{ Integer: 1 }, { Text: 'alice@example.com' }, { Integer: 500 }, { Integer: 42 }];
    const projector = createGridCellProjector({
      data: makeResult([row0]),
      theme: 'midnight-cassette',
      foreignKeys: [
        {
          name: 'fk_user',
          columnNames: ['user_id'],
          foreignTableName: 'users',
          foreignColumnNames: ['id'],
        },
      ],
    });

    const fkCell = projector.getCellContent([3, 0]) as any;
    expect(fkCell.displayData).toBe('42 ↗');
    expect(fkCell.themeOverride?.textDark).toBe('#60a5fa');
  });

  it('renders staged added, edited (keyed & legacy), and deleted rows with distinct highlights', () => {
    const row0: CellValue[] = [{ Integer: 1 }, { Text: 'a@x.com' }, { Integer: 10 }, { Integer: 1 }];
    const row1: CellValue[] = [{ Integer: 2 }, { Text: 'b@x.com' }, { Integer: 20 }, { Integer: 2 }];
    const data = makeResult([row0, row1]);
    const row0Key = pendingStore.computeRowKey(row0, data.columns);

    const projector = createGridCellProjector({
      data,
      theme: 'light',
      tableChanges: {
        cellEdits: {
          [`${row0Key}::email`]: {
            rowKey: row0Key,
            rowIndex: 0,
            colIndex: 1,
            colName: 'email',
            oldValue: 'a@x.com',
            newValue: 'updated@x.com',
          },
          '0:2': {
            rowIndex: 0,
            colIndex: 2,
            colName: 'amount',
            oldValue: 10,
            newValue: 999,
          },
        },
        addedRows: [{ id: 3, email: 'new@x.com', amount: 30, user_id: 3 }],
        deletedRowIndices: [1],
        deletedRows: {},
      },
    });

    const editedEmail = projector.getCellContent([1, 0]) as any;
    expect(editedEmail.displayData).toBe('updated@x.com');
    expect(editedEmail.themeOverride?.bgCell).toBe('rgba(219, 234, 254, 0.85)');

    const legacyEditedAmount = projector.getCellContent([2, 0]) as any;
    expect(legacyEditedAmount.data).toBe(999);
    expect(legacyEditedAmount.themeOverride?.bgCell).toBe('rgba(219, 234, 254, 0.85)');

    const deletedCell = projector.getCellContent([0, 1]) as any;
    expect(deletedCell.themeOverride?.bgCell).toBe('rgba(254, 226, 226, 0.85)');

    const addedCell = projector.getCellContent([1, 2]) as any;
    expect(addedCell.displayData).toBe('new@x.com');
    expect(addedCell.themeOverride?.bgCell).toBe('rgba(209, 250, 229, 0.85)');
  });
});
