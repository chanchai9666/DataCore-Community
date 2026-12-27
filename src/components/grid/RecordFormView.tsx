import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { ChevronLeft, ChevronRight, Search, Key, Link2, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CellValue, ColumnMeta } from '../../types/db';
import type { TableForeignKeyStructure } from '../structure/tableManagementHelpers';
import { extractCellValue } from './gridUtils';

export interface RecordFormViewProps {
  columns: ColumnMeta[];
  rows: CellValue[][];
  selectedRowIndex: number;
  onSelectRowIndex: (index: number) => void;
  isReadOnly?: boolean;
  foreignKeys?: TableForeignKeyStructure[];
  stagedValues?: Record<string, unknown>;
  onEditField?: (rowIndex: number, colIndex: number, newValue: unknown) => void;
  onNavigateToRecord?: (foreignTable: string, foreignColumn: string, value: unknown) => void;
}

export const RecordFormView: React.FC<RecordFormViewProps> = ({
  columns,
  rows,
  selectedRowIndex,
  onSelectRowIndex,
  isReadOnly = false,
  foreignKeys = [],
  stagedValues = {},
  onEditField,
  onNavigateToRecord,
}) => {
  const { t } = useTranslation();
  const [columnFilter, setColumnFilter] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const safeRowIndex = rows.length > 0 ? Math.min(Math.max(0, selectedRowIndex), rows.length - 1) : 0;
  const currentRow = rows[safeRowIndex];

  useEffect(() => {
    setDrafts({});
  }, [safeRowIndex, rows]);

  const commitDraft = useCallback(
    (stageKey: string, colIndex: number, baseDisplayStr: string) => {
      if (!Object.prototype.hasOwnProperty.call(drafts, stageKey)) return;
      const draftVal = drafts[stageKey];
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[stageKey];
        return next;
      });
      if (draftVal !== baseDisplayStr) {
        onEditField?.(safeRowIndex, colIndex, draftVal);
      }
    },
    [drafts, onEditField, safeRowIndex]
  );

  const fkByColumn = useMemo(() => {
    const map = new Map<string, { table: string; column: string }>();
    for (const fk of foreignKeys) {
      fk.columnNames.forEach((colName, idx) => {
        map.set(colName, {
          table: fk.foreignTableName,
          column: fk.foreignColumnNames[idx] || fk.foreignColumnNames[0] || 'id',
        });
      });
    }
    return map;
  }, [foreignKeys]);

  const filteredColumns = useMemo(() => {
    const q = columnFilter.trim().toLowerCase();
    return columns
      .map((col, idx) => ({ col, colIndex: idx }))
      .filter(({ col }) => !q || col.name.toLowerCase().includes(q) || col.data_type.toLowerCase().includes(q));
  }, [columns, columnFilter]);

  if (!currentRow || rows.length === 0) {
    return (
      <div
        data-testid="record-form-empty"
        className="flex items-center justify-center h-full bg-grid text-muted text-sm"
      >
        {t('grid.noRecords', 'No records to display')}
      </div>
    );
  }

  return (
    <div
      data-testid="record-form-view"
      className="flex flex-col h-full bg-grid text-text overflow-hidden"
    >
      {/* Top Record Navigation & Column Filter */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-line bg-panel flex-shrink-0 gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="form-prev-record-btn"
            onClick={() => onSelectRowIndex(Math.max(0, safeRowIndex - 1))}
            disabled={safeRowIndex <= 0}
            aria-label={t('grid.prevRecord', 'Previous Record')}
            className="p-1 rounded border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
          >
            <ChevronLeft size={14} />
          </button>
          <span
            data-testid="form-record-indicator"
            className="text-xs font-mono font-medium text-text px-1"
          >
            {t('grid.recordOfTotal', {
              current: safeRowIndex + 1,
              total: rows.length,
              defaultValue: `Record ${safeRowIndex + 1} of ${rows.length}`,
            })}
          </span>
          <button
            type="button"
            data-testid="form-next-record-btn"
            onClick={() => onSelectRowIndex(Math.min(rows.length - 1, safeRowIndex + 1))}
            disabled={safeRowIndex >= rows.length - 1}
            aria-label={t('grid.nextRecord', 'Next Record')}
            className="p-1 rounded border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
          >
            <ChevronRight size={14} />
          </button>
        </div>

        <div className="relative w-56">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="text"
            data-testid="form-column-filter"
            value={columnFilter}
            onChange={(e) => setColumnFilter(e.target.value)}
            placeholder={t('grid.filterColumns', 'Filter columns...')}
            className="w-full h-7 pl-7 pr-2.5 text-xs bg-sidebar border border-line rounded text-text placeholder:text-muted focus:outline-none focus:border-accent"
          />
        </div>
      </div>

      {/* Vertical Form Fields */}
      <div className="flex-1 overflow-y-auto p-4">
        {filteredColumns.length === 0 ? (
          <div
            data-testid="form-view-empty-filter"
            className="flex flex-col items-center justify-center py-12 text-center text-xs text-muted space-y-2"
          >
            <p>{t('grid.noMatchingFormColumns', 'No matching columns found.')}</p>
            {columnFilter && (
              <button
                type="button"
                data-testid="form-view-clear-filter-btn"
                onClick={() => setColumnFilter('')}
                className="px-2.5 py-1 rounded border border-line bg-panel text-text hover:border-accent transition-colors text-xs font-medium"
              >
                {t('common.clear', 'Clear')}
              </button>
            )}
          </div>
        ) : (
        <div className="max-w-3xl mx-auto space-y-2.5">
          {filteredColumns.map(({ col, colIndex }) => {
            const stageKey = `${safeRowIndex}:${colIndex}`;
            const hasStaged = Object.prototype.hasOwnProperty.call(stagedValues, stageKey);
            const rawCell = currentRow[colIndex];
            const extracted = extractCellValue(rawCell);
            const effectiveValue = hasStaged ? stagedValues[stageKey] : extracted.rawValue;
            const isNull = effectiveValue === null || effectiveValue === undefined;
            const baseDisplayStr = isNull
              ? ''
              : typeof effectiveValue === 'object'
              ? JSON.stringify(effectiveValue)
              : String(effectiveValue);
            const hasDraft = Object.prototype.hasOwnProperty.call(drafts, stageKey);
            const displayStr = hasDraft ? drafts[stageKey] : baseDisplayStr;
            const fieldReadOnly = isReadOnly || !onEditField;

            const fk = fkByColumn.get(col.name);

            return (
              <div
                key={col.name}
                data-testid={`form-field-row-${col.name}`}
                className={`grid grid-cols-12 gap-3 items-center p-2.5 rounded-lg border transition-colors ${
                  hasStaged
                    ? 'border-amber-500/50 bg-amber-500/5'
                    : 'border-line bg-panel'
                }`}
              >
                {/* Label & Badges */}
                <div className="col-span-4 flex flex-col min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-semibold text-text truncate font-mono">
                      {col.name}
                    </span>
                    {col.is_primary_key && (
                      <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-500 border border-amber-500/30">
                        <Key size={9} />
                        {t('grid.pkBadge', 'PK')}
                      </span>
                    )}
                    {fk && (
                      <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] font-semibold bg-blue-500/15 text-blue-500 border border-blue-500/30">
                        <Link2 size={9} />
                        {t('grid.fkBadge', 'FK')}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-muted font-mono truncate">
                    {col.data_type}
                  </span>
                </div>

                {/* Value Editor */}
                <div className="col-span-8 flex items-center gap-1.5">
                  <input
                    type="text"
                    data-testid={`form-input-${col.name}`}
                    value={displayStr}
                    readOnly={fieldReadOnly}
                    placeholder={isNull ? 'NULL' : ''}
                    onChange={(e) => {
                      if (fieldReadOnly) return;
                      const val = e.target.value;
                      setDrafts((prev) => ({ ...prev, [stageKey]: val }));
                    }}
                    onBlur={() => {
                      if (!fieldReadOnly) {
                        commitDraft(stageKey, colIndex, baseDisplayStr);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !fieldReadOnly) {
                        e.preventDefault();
                        commitDraft(stageKey, colIndex, baseDisplayStr);
                      }
                    }}
                    className={`flex-1 h-8 px-2.5 text-xs font-mono rounded border bg-grid text-text focus:outline-none focus:border-accent ${
                      isNull && !hasDraft ? 'italic text-muted border-line' : 'border-line'
                    } ${fieldReadOnly ? 'opacity-75 cursor-default' : ''}`}
                  />
                  {!fieldReadOnly && !isNull && (
                    <button
                      type="button"
                      data-testid={`form-null-btn-${col.name}`}
                      onClick={() => {
                        setDrafts((prev) => {
                          const next = { ...prev };
                          delete next[stageKey];
                          return next;
                        });
                        onEditField?.(safeRowIndex, colIndex, null);
                      }}
                      title={t('grid.setNull', 'Set NULL')}
                      className="px-2 h-8 text-[10px] font-mono rounded border border-line bg-sidebar text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors shrink-0"
                    >
                      NULL
                    </button>
                  )}
                  {fk && onNavigateToRecord && !isNull && (
                    <button
                      type="button"
                      data-testid={`form-fk-jump-${col.name}`}
                      onClick={() => onNavigateToRecord(fk.table, fk.column, effectiveValue)}
                      title={`${fk.table}.${fk.column}`}
                      className="p-1.5 h-8 rounded border border-line bg-sidebar text-blue-500 hover:bg-blue-500/10 transition-colors shrink-0"
                    >
                      <ExternalLink size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        )}
      </div>
    </div>
  );
};
