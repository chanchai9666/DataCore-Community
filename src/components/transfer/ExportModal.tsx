import React, { useState, useEffect } from 'react';
import { Download, Loader2, FileSpreadsheet, FileCode, Database, Check } from 'lucide-react';
import { TransferModalShell } from './TransferModalShell';
import { AppSelect } from '../common/AppSelect';
import { toast } from 'sonner';
import { useCancelAndClose } from './useCancelAndClose';
import { useTranslation } from 'react-i18next';
import {
  exportData,
  pickExportFile,
  type ExportCompression,
} from '../../api/dataTransferApi';
import { useConnectionStore } from '../../stores/connectionStore';
import { formatTableName } from '../grid/tableEditHelpers';
import { useTransferJob } from './useTransferJob';
import type {
  ExportOptions,
  TransferFormat,
  JsonStructure,
} from '../../types/dataTransfer';

export interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  connectionId: string;
  tableName: string;
  schemaName?: string;
  driver?: string;
  initialQuery?: string;
  totalRows?: number;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  connectionId,
  tableName,
  schemaName,
  driver,
  initialQuery,
  totalRows,
}) => {
  const { t } = useTranslation();
  const connection = useConnectionStore((s) =>
    s.connections.find((c) => c.id === connectionId)
  );
  const resolvedDriver = driver ?? connection?.driver;
  const isPostgres =
    resolvedDriver?.toLowerCase() === 'postgres' ||
    resolvedDriver?.toLowerCase() === 'postgresql';

  const [format, setFormat] = useState<TransferFormat>('csv');
  const [delimiter, setDelimiter] = useState<string>(',');
  const [includeHeaders, setIncludeHeaders] = useState<boolean>(true);
  const [jsonStructure, setJsonStructure] = useState<JsonStructure>('array');
  const [scope, setScope] = useState<'entire' | 'filtered'>(initialQuery ? 'filtered' : 'entire');
  const [compression, setCompression] = useState<ExportCompression>('none');
  const [useNativeCopy, setUseNativeCopy] = useState<boolean>(false);
  const {
    isRunning: isExporting,
    progress,
    progressPct,
    rowsPerSec,
    etaSeconds,
    runJob,
    cancelActiveJob,
    resetJobState,
  } = useTransferJob(totalRows);

  useEffect(() => {
    if (isOpen) {
      setScope(initialQuery ? 'filtered' : 'entire');
    }
  }, [isOpen, initialQuery]);

  useEffect(() => {
    if ((!isPostgres || format !== 'csv') && useNativeCopy) {
      setUseNativeCopy(false);
    }
  }, [isPostgres, format, useNativeCopy]);

  const handleCancelOrClose = useCancelAndClose(
    cancelActiveJob,
    onClose,
    t('transfer.exportCancelled', 'Export cancelled')
  );

  const handleExport = async () => {
    try {
      const filePath =
        compression === 'none'
          ? await pickExportFile(tableName, format)
          : await pickExportFile(tableName, format, compression);
      if (!filePath) {
        return; // User cancelled the save dialog
      }

      const qualifiedTable =
        resolvedDriver || schemaName
          ? formatTableName(tableName, schemaName, resolvedDriver ?? 'postgres')
          : tableName;
      const sqlToRun =
        scope === 'filtered' && initialQuery
          ? initialQuery
          : `SELECT * FROM ${qualifiedTable}`;

      const result = await runJob({
        jobPrefix: 'export',
        label: `Export ${tableName}.${format}`,
        direction: 'export',
        totalRows,
        initialStatus: 'exporting',
        execute: (jobId) => {
          const options: ExportOptions = {
            format,
            delimiter: format === 'csv' ? delimiter : undefined,
            include_headers: includeHeaders,
            json_structure: format === 'json' ? jsonStructure : undefined,
            job_id: jobId,
            ...(totalRows !== undefined ? { total_rows: totalRows } : {}),
            ...(format === 'sql'
              ? {
                  table_name: tableName,
                  ...(schemaName ? { schema_name: schemaName } : {}),
                }
              : {}),
            ...(isPostgres && format === 'csv' && useNativeCopy
              ? { use_native_copy: true }
              : {}),
          };
          return exportData(connectionId, sqlToRun, filePath, options);
        },
        getCompletionMetrics: (res) => ({
          rowsProcessed: res.total_rows,
          bytesWritten: res.file_size_bytes,
          elapsedMs: res.elapsed_ms,
          totalRows: res.total_rows || totalRows,
        }),
      });

      toast.success(
        `Successfully exported ${result.total_rows.toLocaleString()} rows (${(
          result.file_size_bytes / 1024
        ).toFixed(1)} KB) in ${result.elapsed_ms}ms`
      );
      onClose();
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.toLowerCase().includes('cancelled')) {
        toast.info(t('transfer.exportCancelled', 'Export cancelled'));
      } else {
        toast.error(t('transfer.exportFailedMsg', { error: msg, defaultValue: `Export failed: ${msg}` }));
      }
    } finally {
      resetJobState();
    }
  };

  return (
    <TransferModalShell
      isOpen={isOpen}
      onCloseOrCancel={handleCancelOrClose}
      titleId="export-modal-title"
      descriptionId="export-modal-desc"
      description="Export table data to CSV, JSON, or SQL format"
      icon={<Download className="w-5 h-5" />}
      iconColorClass="text-blue-500"
      title={
        <>
          {t('transfer.exportTable', 'Export Data -')} <span className="font-mono">{tableName}</span>
        </>
      }
      footer={
        <>
          <button
            type="button"
            onClick={handleCancelOrClose}
            className="px-3 py-1.5 rounded text-xs text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={isExporting}
            data-testid="confirm-export-btn"
            className="px-4 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white flex items-center space-x-1.5 transition-colors disabled:opacity-50"
          >
            {isExporting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t('transfer.exportingWithPercent', { percent: progressPct, defaultValue: `Exporting (${progressPct}%)...` })}</span>
              </>
            ) : (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>{t('transfer.saveAndExport', 'Save & Export...')}</span>
              </>
            )}
          </button>
        </>
      }
    >

          {/* Form Content */}
          <div className="p-5 space-y-5 text-xs">
            {/* Format Selector */}
            <div>
              <label className="block text-text font-medium mb-2">{t('transfer.exportFormatLabel', 'Export Format')}</label>
              <div className="grid grid-cols-3 gap-2.5">
                <button
                  type="button"
                  data-testid="export-format-csv"
                  onClick={() => setFormat('csv')}
                  className={`flex items-center justify-center space-x-1.5 p-3 rounded-md border text-xs font-medium transition-all ${
                    format === 'csv'
                      ? 'border-blue-500 bg-blue-500/10 text-blue-500 font-semibold'
                      : 'border-line bg-sidebar hover:border-gray-500 text-muted hover:text-text'
                  }`}
                >
                  <FileSpreadsheet className="w-4 h-4 shrink-0" />
                  <span>{t('transfer.csvDelimited', 'CSV (Delimited)')}</span>
                </button>
                <button
                  type="button"
                  data-testid="export-format-json"
                  onClick={() => setFormat('json')}
                  className={`flex items-center justify-center space-x-1.5 p-3 rounded-md border text-xs font-medium transition-all ${
                    format === 'json'
                      ? 'border-blue-500 bg-blue-500/10 text-blue-500 font-semibold'
                      : 'border-line bg-sidebar hover:border-gray-500 text-muted hover:text-text'
                  }`}
                >
                  <FileCode className="w-4 h-4 shrink-0" />
                  <span>{t('transfer.jsonDocument', 'JSON Document')}</span>
                </button>
                <button
                  type="button"
                  data-testid="export-format-sql"
                  onClick={() => setFormat('sql')}
                  className={`flex items-center justify-center space-x-1.5 p-3 rounded-md border text-xs font-medium transition-all ${
                    format === 'sql'
                      ? 'border-blue-500 bg-blue-500/10 text-blue-500 font-semibold'
                      : 'border-line bg-sidebar hover:border-gray-500 text-muted hover:text-text'
                  }`}
                >
                  <Database className="w-4 h-4 shrink-0" />
                  <span>{t('transfer.sqlInsert', 'SQL (INSERT)')}</span>
                </button>
              </div>
            </div>

            {/* Scope selection if initial query exists */}
            {initialQuery && (
              <div>
                <label className="block text-text font-medium mb-2">{t('transfer.dataScope', 'Data Scope')}</label>
                <div className="space-y-2">
                  <label className="flex items-center space-x-2 text-text cursor-pointer">
                    <input
                      type="radio"
                      name="export-scope"
                      value="filtered"
                      checked={scope === 'filtered'}
                      onChange={() => setScope('filtered')}
                      className="rounded border-line text-blue-600 focus:ring-0 focus:outline-none"
                    />
                    <span>{t('transfer.filteredScope', 'Current Filtered / Sorted View')}</span>
                  </label>
                  <label className="flex items-center space-x-2 text-text cursor-pointer">
                    <input
                      type="radio"
                      name="export-scope"
                      value="entire"
                      checked={scope === 'entire'}
                      onChange={() => setScope('entire')}
                      className="rounded border-line text-blue-600 focus:ring-0 focus:outline-none"
                    />
                    <span>
                      {t('transfer.entireTableTitle', 'Entire Table')}{' '}
                      {totalRows !== undefined && (
                        <span className="text-muted">({totalRows.toLocaleString()} {t('transfer.rowsSuffix', 'rows')})</span>
                      )}
                    </span>
                  </label>
                </div>
              </div>
            )}

            {/* CSV Options */}
            {format === 'csv' && (
              <div className="p-3.5 bg-sidebar rounded border border-line space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-text">{t('transfer.delimiter', 'Delimiter')}</label>
                  <AppSelect
                    size="sm"
                    value={delimiter}
                    onChange={setDelimiter}
                    data-testid="export-delimiter-select"
                    popoverMinWidth={160}
                    options={[
                      { value: ',', label: t('transfer.commaOption', 'Comma ( , )') },
                      { value: ';', label: t('transfer.semicolonOption', 'Semicolon ( ; )') },
                      { value: '\t', label: t('transfer.tabOption', 'Tab ( \\t )') },
                    ]}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <label className="text-text">{t('transfer.includeColumnHeaders', 'Include Header Row')}</label>
                  <input
                    type="checkbox"
                    checked={includeHeaders}
                    onChange={(e) => setIncludeHeaders(e.target.checked)}
                    data-testid="export-include-headers-checkbox"
                    className="rounded border-line text-blue-600 focus:ring-0 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {/* JSON Options */}
            {format === 'json' && (
              <div className="p-3.5 bg-sidebar rounded border border-line space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-text">{t('transfer.jsonStructure', 'Structure')}</label>
                  <AppSelect
                    size="sm"
                    value={jsonStructure}
                    onChange={(val) => setJsonStructure(val as JsonStructure)}
                    data-testid="export-json-structure-select"
                    popoverMinWidth={240}
                    options={[
                      { value: 'array', label: 'JSON Array ( [ {...}, {...} ] )' },
                      { value: 'ndjson', label: 'NDJSON / Lines ( {...}\\n{...} )' },
                    ]}
                  />
                </div>
              </div>
            )}

            {/* SQL Options */}
            {format === 'sql' && (
              <div
                data-testid="export-sql-hint"
                className="p-3.5 bg-sidebar rounded border border-line text-muted leading-relaxed"
              >
                {t('transfer.sqlExportHint', 'Exports rows as batched INSERT INTO statements for the active database dialect.')}
              </div>
            )}

            {/* Compression & Fast COPY Options */}
            <div className="p-3.5 bg-sidebar rounded border border-line space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-text">{t('transfer.compressionLabel', 'Compression')}</label>
                <AppSelect
                  size="sm"
                  value={compression}
                  onChange={(val) => setCompression(val as ExportCompression)}
                  data-testid="export-compression-select"
                  popoverMinWidth={200}
                  options={[
                    { value: 'none', label: t('transfer.compressionNone', 'None (Plaintext)') },
                    { value: 'gzip', label: t('transfer.compressionGzip', 'Gzip (.gz)') },
                    { value: 'zstd', label: t('transfer.compressionZstd', 'Zstandard (.zst)') },
                  ]}
                />
              </div>
              {isPostgres && format === 'csv' && (
                <div className="flex items-center justify-between">
                  <label className="text-text">{t('transfer.useNativeCopyExport', 'Use PostgreSQL Fast COPY (CSV)')}</label>
                  <input
                    type="checkbox"
                    checked={useNativeCopy}
                    onChange={(e) => setUseNativeCopy(e.target.checked)}
                    data-testid="export-use-native-copy"
                    className="rounded border-line text-blue-600 focus:ring-0 focus:outline-none disabled:opacity-50"
                  />
                </div>
              )}
            </div>

            {isExporting && (
              <div
                data-testid="export-modal-progress"
                className="p-3.5 bg-sidebar rounded border border-blue-500/30 space-y-2"
              >
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="text-blue-400 flex items-center space-x-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('transfer.exportingRows', 'Exporting rows...')}</span>
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="text-muted">
                      {(progress?.current_row ?? 0).toLocaleString()}
                      {(progress?.total_rows ?? totalRows)
                        ? ` / ${(progress?.total_rows ?? totalRows)!.toLocaleString()} ${t('transfer.rowsSuffix', 'rows')}`
                        : ` ${t('transfer.rowsSuffix', 'rows')}`}
                      {rowsPerSec !== null ? ` • ${rowsPerSec.toLocaleString()} rows/s` : ''}
                      {etaSeconds !== null ? ` • ETA ~${etaSeconds}s` : ''}
                    </span>
                    <span
                      data-testid="export-modal-percent"
                      className="font-semibold text-blue-400"
                    >
                      {progressPct}%
                    </span>
                  </div>
                </div>
                <div className="w-full bg-grid h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-blue-500 h-full transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>
    </TransferModalShell>
  );
};
