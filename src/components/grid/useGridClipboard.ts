import { useCallback } from 'react';
import { CompactSelection, type GridSelection, type Item } from '@glideapps/glide-data-grid';
import { toast } from 'sonner';
import type { QueryResult } from '../../types/db';
import {
  formatSelectionAsText,
  formatSelectionAsSqlInsert,
  formatSelectionAsJson,
  formatSelectionAsMarkdownTable,
  formatSelectionAsSqlInClause,
  formatSelectionAsCsv,
} from './clipboardUtils';

export interface UseGridClipboardParams {
  data: QueryResult | null;
  gridSelection: GridSelection;
  setGridSelection: React.Dispatch<React.SetStateAction<GridSelection>>;
  selectedCell: Item | null;
  tableName?: string;
}

export function useGridClipboard({
  data,
  gridSelection,
  setGridSelection,
  selectedCell,
  tableName,
}: UseGridClipboardParams) {
  const handleSelectAll = useCallback(() => {
    if (!data?.columns?.length || !data?.rows?.length) return;
    const allCols = CompactSelection.fromSingleSelection([0, data.columns.length]);
    const allRows = CompactSelection.fromSingleSelection([0, data.rows.length]);
    setGridSelection({
      columns: allCols,
      rows: allRows,
      current: undefined,
    });
  }, [data?.columns?.length, data?.rows?.length, setGridSelection]);

  const handleCopy = useCallback(
    (includeHeaders: boolean) => {
      if (!data || !data.rows.length || !data.columns.length) return;
      let sel = gridSelection;
      if (
        sel.columns.length === 0 &&
        sel.rows.length === 0 &&
        !sel.current?.cell &&
        !sel.current?.range
      ) {
        const cell = selectedCell ?? [0, 0];
        sel = {
          ...sel,
          current: {
            cell,
            range: { x: cell[0], y: cell[1], width: 1, height: 1 },
            rangeStack: [],
          },
        };
      }
      const text = formatSelectionAsText(sel, data, includeHeaders);
      if (text !== null) {
        if (navigator?.clipboard?.writeText) {
          navigator.clipboard
            .writeText(text)
            .then(() => {
              toast.success(
                includeHeaders ? 'Copied with headers to clipboard' : 'Copied to clipboard'
              );
            })
            .catch((err) => {
              console.error('Failed to copy to clipboard', err);
              toast.error('Failed to copy to clipboard');
            });
        }
      }
    },
    [data, gridSelection, selectedCell]
  );

  const handleCopyAs = useCallback(
    (format: 'insert' | 'json' | 'markdown' | 'in' | 'csv') => {
      if (!data || !data.rows.length || !data.columns.length) return;
      let sel = gridSelection;
      if (
        sel.columns.length === 0 &&
        sel.rows.length === 0 &&
        !sel.current?.cell &&
        !sel.current?.range
      ) {
        const cell = selectedCell ?? [0, 0];
        sel = {
          ...sel,
          current: {
            cell,
            range: { x: cell[0], y: cell[1], width: 1, height: 1 },
            rangeStack: [],
          },
        };
      }

      let text: string | null = null;
      let label = '';

      switch (format) {
        case 'insert':
          text = formatSelectionAsSqlInsert(sel, data, tableName || 'my_table');
          label = 'SQL INSERT';
          break;
        case 'json':
          text = formatSelectionAsJson(sel, data);
          label = 'JSON';
          break;
        case 'markdown':
          text = formatSelectionAsMarkdownTable(sel, data);
          label = 'Markdown Table';
          break;
        case 'in':
          text = formatSelectionAsSqlInClause(sel, data);
          label = 'SQL IN (...)';
          break;
        case 'csv':
          text = formatSelectionAsCsv(sel, data, true);
          label = 'CSV';
          break;
      }

      if (text !== null && navigator?.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            toast.success(`Copied as ${label}`);
          })
          .catch((err) => {
            console.error(`Failed to copy as ${label}`, err);
            toast.error(`Failed to copy as ${label}`);
          });
      }
    },
    [data, gridSelection, selectedCell, tableName]
  );

  return {
    handleSelectAll,
    handleCopy,
    handleCopyAs,
  };
}
