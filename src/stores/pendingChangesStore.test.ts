import { describe, it, expect, beforeEach } from 'vitest';
import {
  usePendingChangesStore,
  buildTableKey,
  computeRowKey,
  buildCellEditKey,
} from './pendingChangesStore';
import type { CellValue, ColumnMeta } from '../types/db';

describe('pendingChangesStore', () => {
  beforeEach(() => {
    usePendingChangesStore.getState().clearAll();
  });

  it('stages cell edits and checks pending status', () => {
    const tableKey = 'conn1.users';
    expect(usePendingChangesStore.getState().hasPendingChanges(tableKey)).toBe(false);

    usePendingChangesStore.getState().stageCellEdit(tableKey, {
      rowIndex: 0,
      colIndex: 1,
      colName: 'name',
      oldValue: 'Alice',
      newValue: 'Alice Smith',
    });

    expect(usePendingChangesStore.getState().hasPendingChanges(tableKey)).toBe(true);
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(1);

    const changes = usePendingChangesStore.getState().getTableChanges(tableKey);
    expect(changes.cellEdits['0:1']).toBeDefined();
    expect(changes.cellEdits['0:1'].newValue).toBe('Alice Smith');
  });

  it('clears cell edit when new value is set back to old value', () => {
    const tableKey = 'conn1.users';
    usePendingChangesStore.getState().stageCellEdit(tableKey, {
      rowIndex: 0,
      colIndex: 1,
      colName: 'name',
      oldValue: 'Alice',
      newValue: 'Bob',
    });
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(1);

    // Revert to old value
    usePendingChangesStore.getState().stageCellEdit(tableKey, {
      rowIndex: 0,
      colIndex: 1,
      colName: 'name',
      oldValue: 'Alice',
      newValue: 'Alice',
    });
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(0);
    expect(usePendingChangesStore.getState().hasPendingChanges(tableKey)).toBe(false);
  });

  it('stages row additions and deletions', () => {
    const tableKey = 'conn1.users';
    usePendingChangesStore.getState().stageAddRow(tableKey, { name: 'New User' });
    usePendingChangesStore.getState().stageDeleteRow(tableKey, 5);

    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(2);

    usePendingChangesStore.getState().unstageDeleteRow(tableKey, 5);
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(1);
  });

  it('discards all staged changes for a table', () => {
    const tableKey = 'conn1.users';
    usePendingChangesStore.getState().stageAddRow(tableKey, { name: 'User 1' });
    usePendingChangesStore.getState().stageDeleteRow(tableKey, 2);

    usePendingChangesStore.getState().discardChanges(tableKey);
    expect(usePendingChangesStore.getState().hasPendingChanges(tableKey)).toBe(false);
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(0);
  });

  it('manages auto-commit mode per tableKey', () => {
    const tableKey1 = 'conn1.users';
    const tableKey2 = 'conn1.orders';

    // Default should be true (Auto-Commit on)
    expect(usePendingChangesStore.getState().isAutoCommitMode(tableKey1)).toBe(true);
    expect(usePendingChangesStore.getState().isAutoCommitMode(tableKey2)).toBe(true);

    // Toggle tableKey1 to false (Staging mode)
    usePendingChangesStore.getState().setAutoCommitMode(tableKey1, false);
    expect(usePendingChangesStore.getState().isAutoCommitMode(tableKey1)).toBe(false);
    expect(usePendingChangesStore.getState().isAutoCommitMode(tableKey2)).toBe(true);

    // Toggle tableKey1 back to true
    usePendingChangesStore.getState().setAutoCommitMode(tableKey1, true);
    expect(usePendingChangesStore.getState().isAutoCommitMode(tableKey1)).toBe(true);
  });

  it('updates a cell inside an existing staged addedRow', () => {
    const tableKey = 'conn1::public::users';
    usePendingChangesStore.getState().stageAddRow(tableKey, { name: 'Alice' });
    usePendingChangesStore.getState().updateAddedRowCell(tableKey, 0, 'age', 30);

    const changes = usePendingChangesStore.getState().getTableChanges(tableKey);
    expect(changes.addedRows[0]).toEqual({ name: 'Alice', age: 30 });
  });

  it('scopes tableKey by connectionId, schemaName, tableName, and tabId to prevent collisions (Issue #290)', () => {
    const publicTab1 = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
      tabId: 'tab-1',
    });
    const publicTab2 = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
      tabId: 'tab-2',
    });
    const analyticsTab1 = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'analytics',
      tableName: 'users',
      tabId: 'tab-1',
    });

    expect(publicTab1).not.toBe(publicTab2);
    expect(publicTab1).not.toBe(analyticsTab1);

    const cols: ColumnMeta[] = [
      { name: 'id', data_type: 'INTEGER', nullable: false, is_primary_key: true },
      { name: 'name', data_type: 'TEXT', nullable: false },
    ];
    const row: CellValue[] = [{ Integer: 1 }, { Text: 'Alice' }];
    const rowKey = computeRowKey(row, cols);

    usePendingChangesStore.getState().stageCellEdit(publicTab1, {
      rowKey,
      originalRow: row,
      rowIndex: 0,
      colIndex: 1,
      colName: 'name',
      oldValue: 'Alice',
      newValue: 'Alicia',
    });

    expect(usePendingChangesStore.getState().hasPendingChanges(publicTab1)).toBe(true);
    expect(usePendingChangesStore.getState().hasPendingChanges(publicTab2)).toBe(false);
    expect(usePendingChangesStore.getState().hasPendingChanges(analyticsTab1)).toBe(false);
  });

  it('keys staged edits and deletes by primary key or row snapshot identity (Issue #290)', () => {
    const pkCols: ColumnMeta[] = [
      { name: 'tenant_id', data_type: 'INTEGER', nullable: false, is_primary_key: true },
      { name: 'user_id', data_type: 'INTEGER', nullable: false, is_primary_key: true },
      { name: 'name', data_type: 'TEXT', nullable: false },
    ];
    const r1: CellValue[] = [{ Integer: 10 }, { Integer: 1 }, { Text: 'Alice' }];
    const r2: CellValue[] = [{ Integer: 10 }, { Integer: 2 }, { Text: 'Bob' }];
    const k1 = computeRowKey(r1, pkCols);
    const k2 = computeRowKey(r2, pkCols);
    expect(k1.startsWith('pk:')).toBe(true);
    expect(k1).not.toBe(k2);

    // Table without PK falls back to deterministic original-row snapshot key
    const noPkCols: ColumnMeta[] = [
      { name: 'code', data_type: 'TEXT', nullable: false },
      { name: 'qty', data_type: 'INTEGER', nullable: false },
    ];
    const snapRow: CellValue[] = [{ Text: 'SKU-1' }, { Integer: 5 }];
    const snapKey = computeRowKey(snapRow, noPkCols);
    expect(snapKey.startsWith('snap:')).toBe(true);

    const tableKey = buildTableKey({
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'members',
      tabId: 'tab-a',
    });

    usePendingChangesStore.getState().stageCellEdit(tableKey, {
      rowKey: k1,
      originalRow: r1,
      rowIndex: 0,
      colIndex: 2,
      colName: 'name',
      oldValue: 'Alice',
      newValue: 'Alicia',
    });
    usePendingChangesStore.getState().stageDeleteRow(tableKey, 1, k2, r2);

    const changes = usePendingChangesStore.getState().getTableChanges(tableKey);
    const editKey = buildCellEditKey({ rowKey: k1, rowIndex: 0, colIndex: 2, colName: 'name' });
    expect(changes.cellEdits[editKey]?.originalRow).toEqual(r1);
    expect(changes.deletedRows[k2]?.originalRow).toEqual(r2);
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(2);

    usePendingChangesStore.getState().unstageDeleteRow(tableKey, k2);
    expect(usePendingChangesStore.getState().getPendingChangesCount(tableKey)).toBe(1);
    expect(usePendingChangesStore.getState().getTableChanges(tableKey).deletedRows[k2]).toBeUndefined();
  });
});
