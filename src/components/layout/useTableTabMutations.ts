import { useCallback, useRef } from 'react';
import type React from 'react';
import { toast } from 'sonner';
import i18next from 'i18next';
import { GridCellKind, type EditableGridCell, type Item } from '@glideapps/glide-data-grid';
import { dbApi } from '../../api/db';
import {
  buildTableKey,
  computeRowKey,
  usePendingChangesStore,
  type CellChange,
} from '../../stores/pendingChangesStore';
import { useStatusStore } from '../../stores/statusStore';
import { useTableTabStore } from '../../stores/tableTabStore';
import type { CellValue, ColumnMeta, ConnectionConfig, DatabaseDriver, Tab } from '../../types/db';
import { showConfirmDialog } from '../../utils/dialog';
import { extractCellValue } from '../grid/gridUtils';
import {
  applyTableMutations,
  buildDeleteSql,
  buildInsertSql,
  buildUpdateSql,
  escapeIdentifier,
  formatTableName,
  mapReturnedRowToTableRow,
  sanitizeEditedCellValue,
  toCellValue,
} from '../grid/tableEditHelpers';
import { getFetchColumnsSql, parseColumnsFromQueryResult } from '../structure/tableStructureHelpers';

export interface InsertModalState {
  tabId: string;
  tableName: string;
  schemaName?: string;
  columns: ColumnMeta[];
}

export interface UseTableTabMutationsParams {
  activeTab: Tab | null | undefined;
  connections: ConnectionConfig[];
  setTableStatus: (tabId: string, status: { type: 'success' | 'error'; text: string }) => void;
  insertModalState: InsertModalState | null;
  setInsertModalState: React.Dispatch<React.SetStateAction<InsertModalState | null>>;
}

/** Manages cell edits, row inserts, row deletes, and staged transaction commits for table tabs. */
export function useTableTabMutations({
  activeTab,
  connections,
  setTableStatus,
  insertModalState,
  setInsertModalState,
}: UseTableTabMutationsParams) {
  const isCommittingRef = useRef(false);
  const setTableStates = useTableTabStore((s) => s.setTableStates);

  const handleCellEdited = useCallback(
    async (cellCoord: Item, newValueCell: EditableGridCell) => {
      if (!activeTab || activeTab.type !== 'table') return;
      const tabId = activeTab.id;
      const tableState = useTableTabStore.getState().tableStates[tabId];
      if (!tableState || !tableState.data) return;

      const [colIndex, rowIndex] = cellCoord;
      const column = tableState.data.columns[colIndex];
      const row = tableState.data.rows[rowIndex];
      if (!column || !row) return;

      const oldVal = row[colIndex];

      let rawNewVal: unknown;
      if (newValueCell.kind === GridCellKind.Text) {
        if (newValueCell.data === '' && newValueCell.displayData === 'NULL') {
          rawNewVal = null;
        } else {
          rawNewVal = newValueCell.data;
        }
      } else if (newValueCell.kind === GridCellKind.Number) {
        rawNewVal = newValueCell.data;
      } else if (newValueCell.kind === GridCellKind.Boolean) {
        rawNewVal = newValueCell.data;
      } else {
        rawNewVal = 'data' in newValueCell ? (newValueCell.data ?? null) : null;
      }

      rawNewVal = sanitizeEditedCellValue(rawNewVal, column);

      const oldRawVal = extractCellValue(oldVal).rawValue;
      if (oldRawVal === rawNewVal) return;

      const tableKey = buildTableKey({
        connectionId: activeTab.connectionId,
        schemaName: activeTab.schemaName,
        tableName: activeTab.tableName || activeTab.title,
        tabId: activeTab.id,
      });
      const isAutoCommit = usePendingChangesStore.getState().isAutoCommitMode(tableKey);
      if (!isAutoCommit) {
        const rowKey = computeRowKey(row, tableState.data.columns);
        usePendingChangesStore.getState().stageCellEdit(tableKey, {
          rowKey,
          originalRow: [...row],
          rowIndex,
          colIndex,
          colName: column.name,
          oldValue: oldRawVal,
          newValue: rawNewVal,
        });
        return;
      }

      const conn = connections.find((c) => c.id === activeTab.connectionId);
      const driver = conn?.driver ?? 'postgres';

      let updateSql: string;
      try {
        updateSql = buildUpdateSql({
          tableName: activeTab.tableName || activeTab.title,
          schemaName: activeTab.schemaName,
          columns: tableState.data.columns,
          row,
          colIndex,
          newValue: rawNewVal,
          driver,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTableStatus(tabId, {
          type: 'error',
          text: i18next.t('grid.cannotUpdate', 'Cannot update: {{error}}', { error: msg }),
        });
        return;
      }

      const updatedRows = [...tableState.data.rows];
      const updatedRow = [...updatedRows[rowIndex]];
      updatedRow[colIndex] = toCellValue(rawNewVal);
      updatedRows[rowIndex] = updatedRow;

      setTableStates((prev) => ({
        ...prev,
        [tabId]: {
          ...prev[tabId],
          data: {
            ...tableState.data!,
            rows: updatedRows,
          },
        },
      }));

      try {
        await dbApi.executeQuery(tabId, updateSql);
        setTableStatus(tabId, {
          type: 'success',
          text: i18next.t('grid.savedAutoCommit', 'Saved {{column}} successfully (Auto-Commit)', {
            column: column.name,
          }),
        });
      } catch (err) {
        setTableStates((prev) => {
          const current = prev[tabId];
          if (!current?.data) return prev;
          const rollbackRows = [...current.data.rows];
          rollbackRows[rowIndex] = row;
          return {
            ...prev,
            [tabId]: {
              ...current,
              data: {
                ...current.data,
                rows: rollbackRows,
              },
            },
          };
        });

        const msg = err instanceof Error ? err.message : String(err);
        setTableStatus(tabId, {
          type: 'error',
          text: i18next.t('grid.updateFailed', 'Update failed: {{error}}', { error: msg }),
        });
      }
    },
    [activeTab, connections, setTableStates, setTableStatus]
  );

  const updateTableRowsInPlace = useCallback(
    (
      tabId: string,
      mutations: {
        cellEdits?: Record<string, CellChange>;
        addedRows?: Record<string, unknown>[];
        resolvedAddedRows?: CellValue[][];
        deletedRowIndices?: number[];
        deletedRowKeys?: string[];
      }
    ) => {
      setTableStates((prev) => {
        const cur = prev[tabId];
        if (!cur?.data) return prev;
        const { rows: nextRows, rowDelta } = applyTableMutations({
          rows: cur.data.rows,
          columns: cur.data.columns,
          ...mutations,
        });
        const nextTotal = Math.max(0, (cur.totalRows ?? 0) + rowDelta);
        useStatusStore.getState().setTabStatus(tabId, { rowCount: nextTotal });
        return {
          ...prev,
          [tabId]: {
            ...cur,
            totalRows: nextTotal,
            data: { ...cur.data, rows: nextRows },
          },
        };
      });
    },
    [setTableStates]
  );

  const resolveInsertedRow = useCallback(
    async (
      tabId: string,
      insertRes: { columns: ColumnMeta[]; rows: CellValue[][] },
      driver: DatabaseDriver,
      tableName: string,
      schemaName: string | undefined,
      tableColumns: ColumnMeta[],
      fallbackValues: Record<string, unknown>
    ): Promise<CellValue[]> => {
      if (insertRes.rows && insertRes.rows.length > 0) {
        return mapReturnedRowToTableRow(
          insertRes.rows[0],
          insertRes.columns || [],
          tableColumns,
          fallbackValues
        );
      }

      if (driver?.toLowerCase() === 'mysql' || driver?.toLowerCase() === 'mariadb') {
        const autoPkCol = tableColumns.find(
          (c) => c.is_auto_increment || c.is_primary_key || c.name.toLowerCase() === 'id'
        );
        if (
          autoPkCol &&
          (fallbackValues[autoPkCol.name] === undefined ||
            fallbackValues[autoPkCol.name] === null ||
            fallbackValues[autoPkCol.name] === '')
        ) {
          try {
            const fullTable = formatTableName(tableName, schemaName, driver);
            const pkIdent = escapeIdentifier(autoPkCol.name, driver);
            const fetchSql = `SELECT * FROM ${fullTable} WHERE ${pkIdent} = LAST_INSERT_ID() LIMIT 1;`;
            const selectRes = await dbApi.executeQuery(tabId, fetchSql);
            if (selectRes.rows && selectRes.rows.length > 0) {
              return mapReturnedRowToTableRow(
                selectRes.rows[0],
                selectRes.columns || [],
                tableColumns,
                fallbackValues
              );
            }
          } catch {
            // Fall back to user-entered values if LAST_INSERT_ID lookup fails
          }
        }
      }

      return tableColumns.map((col) => toCellValue(fallbackValues[col.name]));
    },
    []
  );

  const handleRowDelete = useCallback(
    async (rowIndex: number) => {
      if (!activeTab || activeTab.type !== 'table') return;
      const tabId = activeTab.id;
      const tableState = useTableTabStore.getState().tableStates[tabId];
      if (!tableState || !tableState.data) return;

      const row = tableState.data.rows[rowIndex];
      if (!row) return;

      const tableKey = buildTableKey({
        connectionId: activeTab.connectionId,
        schemaName: activeTab.schemaName,
        tableName: activeTab.tableName || activeTab.title,
        tabId: activeTab.id,
      });
      const isAutoCommit = usePendingChangesStore.getState().isAutoCommitMode(tableKey);
      if (!isAutoCommit) {
        const rowKey = computeRowKey(row, tableState.data.columns);
        usePendingChangesStore.getState().stageDeleteRow(tableKey, rowIndex, rowKey, [...row]);
        return;
      }

      const confirmed = await showConfirmDialog(
        i18next.t('grid.deleteRowConfirm', 'Are you sure you want to delete row #{{row}}? This action cannot be undone.', {
          row: rowIndex + 1,
        }),
        { title: i18next.t('grid.deleteRowTitle', 'Delete Row'), kind: 'warning' }
      );
      if (!confirmed) return;

      const conn = connections.find((c) => c.id === activeTab.connectionId);
      const driver = conn?.driver ?? 'postgres';

      let deleteSql: string;
      try {
        deleteSql = buildDeleteSql({
          tableName: activeTab.tableName || activeTab.title,
          schemaName: activeTab.schemaName,
          columns: tableState.data.columns,
          row,
          driver,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTableStatus(tabId, {
          type: 'error',
          text: i18next.t('grid.cannotDelete', 'Cannot delete: {{error}}', { error: msg }),
        });
        return;
      }

      try {
        await dbApi.executeQuery(tabId, deleteSql);
        updateTableRowsInPlace(tabId, { deletedRowIndices: [rowIndex] });
        setTableStatus(tabId, {
          type: 'success',
          text: i18next.t('grid.rowDeletedSuccess', 'Row deleted successfully'),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTableStatus(tabId, {
          type: 'error',
          text: i18next.t('grid.deleteFailed', 'Delete failed: {{error}}', { error: msg }),
        });
      }
    },
    [activeTab, connections, updateTableRowsInPlace, setTableStatus]
  );

  const handleRowsDelete = useCallback(
    async (rowIndices: number[]) => {
      if (!activeTab || activeTab.type !== 'table' || rowIndices.length === 0) return;
      const tabId = activeTab.id;
      const tableState = useTableTabStore.getState().tableStates[tabId];
      if (!tableState || !tableState.data) return;

      const tableKey = buildTableKey({
        connectionId: activeTab.connectionId,
        schemaName: activeTab.schemaName,
        tableName: activeTab.tableName || activeTab.title,
        tabId: activeTab.id,
      });
      const isAutoCommit = usePendingChangesStore.getState().isAutoCommitMode(tableKey);
      if (!isAutoCommit) {
        for (const idx of rowIndices) {
          const targetRow = tableState.data.rows[idx];
          if (!targetRow) continue;
          const rowKey = computeRowKey(targetRow, tableState.data.columns);
          usePendingChangesStore.getState().stageDeleteRow(tableKey, idx, rowKey, [...targetRow]);
        }
        return;
      }

      const confirmed = await showConfirmDialog(
        `Are you sure you want to delete ${rowIndices.length} rows? This action cannot be undone.`,
        { title: 'Delete Rows', kind: 'warning' }
      );
      if (!confirmed) return;

      const conn = connections.find((c) => c.id === activeTab.connectionId);
      const driver = conn?.driver ?? 'postgres';
      const isMssql = driver.toLowerCase().includes('mssql');
      const beginTxSql = isMssql ? 'BEGIN TRANSACTION' : 'BEGIN';
      const commitTxSql = isMssql ? 'COMMIT TRANSACTION' : 'COMMIT';
      const rollbackTxSql = isMssql ? 'ROLLBACK TRANSACTION' : 'ROLLBACK';

      const deleteOps: Array<{ idx: number; sql: string }> = [];
      for (const idx of rowIndices) {
        const row = tableState.data.rows[idx];
        if (!row) continue;
        deleteOps.push({
          idx,
          sql: buildDeleteSql({
            tableName: activeTab.tableName || activeTab.title,
            schemaName: activeTab.schemaName,
            columns: tableState.data.columns,
            row,
            driver,
          }),
        });
      }

      if (deleteOps.length === 0) return;

      try {
        await dbApi.executeQuery(tabId, beginTxSql);
        try {
          for (const op of deleteOps) {
            await dbApi.executeQuery(tabId, op.sql);
          }
          await dbApi.executeQuery(tabId, commitTxSql);
        } catch (execErr) {
          try {
            await dbApi.executeQuery(tabId, rollbackTxSql);
          } catch (rbErr) {
            console.error('Failed to rollback row delete transaction:', rbErr);
            const rbMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
            toast.warning(
              i18next.t('grid.rollbackFailedAfterDelete', 'Rollback failed after delete error: {{error}}', {
                error: rbMsg,
              })
            );
          }
          throw execErr;
        }

        updateTableRowsInPlace(tabId, {
          deletedRowIndices: deleteOps.map((op) => op.idx),
        });
        setTableStatus(tabId, {
          type: 'success',
          text: i18next.t('grid.rowsDeletedSuccess', '{{count}} row(s) deleted successfully', {
            count: deleteOps.length,
          }),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        toast.error(i18next.t('grid.deleteFailed', 'Delete failed: {{error}}', { error: msg }));
        setTableStatus(tabId, {
          type: 'error',
          text: i18next.t('grid.deleteFailed', 'Delete failed: {{error}}', { error: msg }),
        });
      }
    },
    [activeTab, connections, updateTableRowsInPlace, setTableStatus]
  );

  const handleAddRow = useCallback(async () => {
    if (!activeTab || activeTab.type !== 'table') return;
    const tabId = activeTab.id;
    const tableState = useTableTabStore.getState().tableStates[tabId];
    if (!tableState) return;

    let cols = tableState.data?.columns || [];

    if (cols.length === 0) {
      try {
        const conn = connections.find((c) => c.id === activeTab.connectionId);
        const driver = conn?.driver ?? 'postgres';
        const tableName = activeTab.tableName || activeTab.title;
        const sql = getFetchColumnsSql(driver, tableName, activeTab.schemaName);
        const structRes = await dbApi.executeQuery(tabId, sql);
        const parsed = parseColumnsFromQueryResult(structRes, driver);
        if (parsed.length > 0) {
          cols = parsed.map((p) => ({
            name: p.name,
            data_type: p.dataType,
            nullable: p.isNullable,
          }));

          setTableStates((prev) => ({
            ...prev,
            [tabId]: {
              ...prev[tabId],
              data: {
                columns: cols,
                rows: prev[tabId]?.data?.rows || [],
                execution_time_ms: prev[tabId]?.data?.execution_time_ms || 0,
              },
            },
          }));
        }
      } catch (err) {
        console.warn('Fallback getFetchColumnsSql in handleAddRow failed:', err);
      }
    }

    setInsertModalState({
      tabId,
      tableName: activeTab.tableName || activeTab.title,
      schemaName: activeTab.schemaName,
      columns: cols,
    });
  }, [activeTab, connections, setTableStates, setInsertModalState]);

  const handleSubmitInsertRow = useCallback(
    async (values: Record<string, unknown>) => {
      if (!insertModalState || !activeTab) return;
      const tabId = insertModalState.tabId;
      const tableKey = buildTableKey({
        connectionId: activeTab.connectionId,
        schemaName: insertModalState.schemaName,
        tableName: insertModalState.tableName,
        tabId,
      });
      const isAutoCommit = usePendingChangesStore.getState().isAutoCommitMode(tableKey);

      if (!isAutoCommit) {
        usePendingChangesStore.getState().stageAddRow(tableKey, values);
        setInsertModalState(null);
        return;
      }

      const conn = connections.find((c) => c.id === activeTab.connectionId);
      const driver = conn?.driver ?? 'postgres';

      const insertSql = buildInsertSql({
        tableName: insertModalState.tableName,
        schemaName: insertModalState.schemaName,
        columns: insertModalState.columns,
        values,
        driver,
        returning: true,
      });

      const insertRes = await dbApi.executeQuery(tabId, insertSql);
      const resolvedRow = await resolveInsertedRow(
        tabId,
        insertRes,
        driver,
        insertModalState.tableName,
        insertModalState.schemaName,
        useTableTabStore.getState().tableStates[tabId]?.data?.columns || insertModalState.columns,
        values
      );
      updateTableRowsInPlace(tabId, { resolvedAddedRows: [resolvedRow] });
      setTableStatus(tabId, {
        type: 'success',
        text: i18next.t('grid.rowInsertedSuccess', 'Row inserted successfully'),
      });
      setInsertModalState(null);
    },
    [
      insertModalState,
      activeTab,
      connections,
      resolveInsertedRow,
      updateTableRowsInPlace,
      setTableStatus,
      setInsertModalState,
    ]
  );

  const handleCommitChanges = useCallback(
    async (tableKey: string) => {
      if (isCommittingRef.current) return;
      if (!activeTab || activeTab.type !== 'table') return;
      const tabId = activeTab.id;
      const changes = usePendingChangesStore.getState().getTableChanges(tableKey);
      const tableState = useTableTabStore.getState().tableStates[tabId];
      if (!tableState || !tableState.data) return;

      const conn = connections.find((c) => c.id === activeTab.connectionId);
      const driver = conn?.driver ?? 'postgres';
      const tableName = activeTab.tableName || activeTab.title;
      const schemaName = activeTab.schemaName;
      const columns = tableState.data.columns;

      const operations: Array<{ sql: string; insertIndex?: number }> = [];

      changes.addedRows.forEach((rowValues, idx) => {
        const insertSql = buildInsertSql({
          tableName,
          schemaName,
          columns,
          values: rowValues,
          driver,
          returning: true,
        });
        operations.push({ sql: insertSql, insertIndex: idx });
      });

      const editsByRow = new Map<
        string,
        {
          rowKey?: string;
          rowIndex: number;
          originalRow?: CellValue[];
          updates: Array<{ colIndex: number; newValue: unknown }>;
        }
      >();

      for (const edit of Object.values(changes.cellEdits)) {
        const groupKey = edit.rowKey ? `key:${edit.rowKey}` : `idx:${edit.rowIndex}`;
        let group = editsByRow.get(groupKey);
        if (!group) {
          group = {
            rowKey: edit.rowKey,
            rowIndex: edit.rowIndex,
            originalRow: edit.originalRow,
            updates: [],
          };
          editsByRow.set(groupKey, group);
        } else if (!group.originalRow && edit.originalRow) {
          group.originalRow = edit.originalRow;
        }
        const namedIdx = edit.colName ? columns.findIndex((c) => c.name === edit.colName) : -1;
        const resolvedColIdx = namedIdx >= 0 ? namedIdx : edit.colIndex;
        group.updates.push({ colIndex: resolvedColIdx, newValue: edit.newValue });
      }

      const deletedRowKeys = Object.keys(changes.deletedRows || {});
      const deletedRowKeySet = new Set(deletedRowKeys);
      const deletedIdxSet = new Set(changes.deletedRowIndices);

      for (const group of editsByRow.values()) {
        if (group.rowKey && deletedRowKeySet.has(group.rowKey)) continue;
        if (!group.rowKey && deletedIdxSet.has(group.rowIndex)) continue;
        const originalRow =
          group.originalRow ??
          (group.rowKey
            ? tableState.data.rows.find((r) => computeRowKey(r, columns) === group.rowKey)
            : tableState.data.rows[group.rowIndex]);
        if (!originalRow) continue;
        if (deletedRowKeySet.has(computeRowKey(originalRow, columns))) continue;

        const validUpdates = group.updates
          .filter(({ colIndex }) => Boolean(columns[colIndex]))
          .sort((a, b) => a.colIndex - b.colIndex);
        if (validUpdates.length === 0) continue;

        const updateSql = buildUpdateSql({
          tableName,
          schemaName,
          columns,
          row: originalRow,
          updates: validUpdates,
          driver,
        });
        operations.push({ sql: updateSql });
      }

      for (const delEntry of Object.values(changes.deletedRows || {})) {
        const row =
          delEntry.originalRow ??
          tableState.data.rows.find((r) => computeRowKey(r, columns) === delEntry.rowKey);
        if (!row) continue;
        operations.push({
          sql: buildDeleteSql({ tableName, schemaName, columns, row, driver }),
        });
      }
      for (const delIdx of changes.deletedRowIndices) {
        const row = tableState.data.rows[delIdx];
        if (!row) continue;
        operations.push({
          sql: buildDeleteSql({ tableName, schemaName, columns, row, driver }),
        });
      }

      if (operations.length === 0) return;

      const resolvedAddedRows: CellValue[][] = changes.addedRows.map((record) =>
        columns.map((col) => toCellValue(record[col.name]))
      );

      const isMssql = driver.toLowerCase().includes('mssql');
      const beginTxSql = isMssql ? 'BEGIN TRANSACTION' : 'BEGIN';
      const commitTxSql = isMssql ? 'COMMIT TRANSACTION' : 'COMMIT';
      const rollbackTxSql = isMssql ? 'ROLLBACK TRANSACTION' : 'ROLLBACK';

      isCommittingRef.current = true;
      try {
        await dbApi.executeQuery(tabId, beginTxSql);
        try {
          for (const op of operations) {
            const res = await dbApi.executeQuery(tabId, op.sql);
            if (op.insertIndex !== undefined) {
              resolvedAddedRows[op.insertIndex] = await resolveInsertedRow(
                tabId,
                res,
                driver,
                tableName,
                schemaName,
                columns,
                changes.addedRows[op.insertIndex]
              );
            }
          }
          await dbApi.executeQuery(tabId, commitTxSql);
        } catch (execErr) {
          try {
            await dbApi.executeQuery(tabId, rollbackTxSql);
          } catch (rbErr) {
            console.error('Failed to rollback staged transaction:', rbErr);
            const rbMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
            toast.warning(
              i18next.t('grid.rollbackFailedAfterCommit', 'Rollback failed after commit error: {{error}}', {
                error: rbMsg,
              })
            );
          }
          throw execErr;
        }

        usePendingChangesStore.getState().discardChanges(tableKey);
        updateTableRowsInPlace(tabId, {
          cellEdits: changes.cellEdits,
          resolvedAddedRows,
          deletedRowIndices: changes.deletedRowIndices,
          deletedRowKeys,
        });
        setTableStatus(tabId, {
          type: 'success',
          text: i18next.t('grid.committedChangesSuccess', 'Committed {{count}} change(s) successfully', {
            count: operations.length,
          }),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTableStatus(tabId, {
          type: 'error',
          text: i18next.t('grid.commitFailed', 'Commit failed: {{error}}', { error: msg }),
        });
      } finally {
        isCommittingRef.current = false;
      }
    },
    [activeTab, connections, resolveInsertedRow, updateTableRowsInPlace, setTableStatus]
  );

  return {
    handleCellEdited,
    handleRowDelete,
    handleRowsDelete,
    handleAddRow,
    handleSubmitInsertRow,
    handleCommitChanges,
  };
}
