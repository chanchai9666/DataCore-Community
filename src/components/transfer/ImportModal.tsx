import React, { useState, useEffect } from 'react';
import { Upload, Loader2, FileUp, CheckCircle, ArrowRight, Table } from 'lucide-react';
import { TransferModalShell } from './TransferModalShell';
import { AppSelect } from '../common/AppSelect';
import { toast } from 'sonner';
import { useCancelAndClose } from './useCancelAndClose';
import { useTranslation } from 'react-i18next';
import { useModalStore } from '../../stores/modalStore';
import {
  previewImportFile,
  importData,
  pickImportFile,
} from '../../api/dataTransferApi';
import {
  useTransferJob,
  detectImportFileFormat,
  autoMapImportColumns,
  buildImportColumnMappings,
} from './useTransferJob';
import type {
  ImportErrorPolicy,
  ImportMode,
  ImportOptions,
  ImportPreview,
  TransferFormat,
} from '../../types/dataTransfer';

export interface ImportModalProps {
  isOpen: boolean;
  isHidden?: boolean;
  onClose: () => void;
  connectionId: string;
  tableName: string;
  tableColumns: { name: string; dataType: string }[];
  onImportSuccess?: () => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  isOpen,
  isHidden = false,
  onClose,
  connectionId,
  tableName,
  tableColumns,
  onImportSuccess,
}) => {
  const { t } = useTranslation();
  const [filePath, setFilePath] = useState<string | null>(null);
  const [format, setFormat] = useState<TransferFormat>('csv');
  const [delimiter, setDelimiter] = useState<string>(',');
  const [hasHeaders, setHasHeaders] = useState<boolean>(true);
  const [errorPolicy, setErrorPolicy] = useState<ImportErrorPolicy>('abort');
  const [importMode, setImportMode] = useState<ImportMode>('atomic');
  const [resumeFromCheckpoint, setResumeFromCheckpoint] = useState<boolean>(false);
  const [useNativeCopy, setUseNativeCopy] = useState<boolean>(false);

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mappings, setMappings] = useState<Record<string, string>>({}); // sourceColumn -> targetColumn
  const [isLoadingPreview, setIsLoadingPreview] = useState<boolean>(false);
  const {
    isRunning: isImporting,
    progress,
    progressPct,
    rowsPerSec,
    etaSeconds,
    runJob,
    cancelActiveJob,
    resetJobState,
  } = useTransferJob();

  // Reset state when opened or closed
  useEffect(() => {
    if (!isOpen) {
      setFilePath(null);
      setPreview(null);
      setMappings({});
      setImportMode('atomic');
      setResumeFromCheckpoint(false);
      setUseNativeCopy(false);
      resetJobState();
    }
  }, [isOpen, resetJobState]);

  const handleCancelOrClose = useCancelAndClose(cancelActiveJob, onClose, 'Import cancelled');

  // Load preview whenever filePath or delimiter changes
  const loadPreview = async (path: string, delim?: string) => {
    try {
      setIsLoadingPreview(true);
      const detected = detectImportFileFormat(path);
      setFormat(detected.format);

      const previewData = await previewImportFile(path, delim);
      setPreview(previewData);
      if (previewData.detected_delimiter) {
        setDelimiter(previewData.detected_delimiter);
      }

      setMappings(autoMapImportColumns(previewData.headers, tableColumns, '__SKIP__'));
    } catch (err: any) {
      toast.error(`Failed to preview file: ${err.message || String(err)}`);
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const handleChooseFile = async () => {
    const selected = await pickImportFile();
    if (selected) {
      setFilePath(selected);
      await loadPreview(selected);
    }
  };

  const handleDelimiterChange = async (newDelim: string) => {
    setDelimiter(newDelim);
    if (filePath) {
      await loadPreview(filePath, newDelim);
    }
  };

  const handleMappingChange = (sourceCol: string, targetCol: string) => {
    setMappings((prev) => ({
      ...prev,
      [sourceCol]: targetCol,
    }));
  };

  const handleStartImport = async () => {
    if (!filePath) {
      toast.error('Please choose a file to import');
      return;
    }

    const columnMappings = buildImportColumnMappings(mappings, tableColumns, '__SKIP__');

    if (columnMappings.length === 0) {
      toast.error('Please map at least one column to import');
      return;
    }

    try {
      const result = await runJob({
        jobPrefix: 'import_modal',
        label: `Import into ${tableName}`,
        direction: 'import',
        initialStatus: 'importing',
        execute: (jobId) => {
          const options: ImportOptions = {
            file_path: filePath,
            format,
            delimiter: format === 'csv' ? delimiter : undefined,
            has_headers: hasHeaders,
            column_mappings: columnMappings,
            error_policy: errorPolicy,
            job_id: jobId,
            import_mode: importMode,
            ...(resumeFromCheckpoint ? { resume_from_checkpoint: true } : {}),
            ...(useNativeCopy ? { use_native_copy: true } : {}),
          };
          return importData(connectionId, tableName, options);
        },
        getCompletionMetrics: (res) => ({
          rowsProcessed: res.imported_rows,
          elapsedMs: res.elapsed_ms,
          totalRows: res.total_rows || undefined,
        }),
      });

      if (result.skipped_rows > 0) {
        toast.warning(
          `Imported ${result.imported_rows.toLocaleString()} rows (${result.skipped_rows.toLocaleString()} skipped due to errors) in ${result.elapsed_ms}ms`
        );
      } else {
        toast.success(
          `Successfully imported ${result.imported_rows.toLocaleString()} rows in ${result.elapsed_ms}ms`
        );
      }

      onImportSuccess?.();
      onClose();
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.toLowerCase().includes('cancelled')) {
        toast.info('Import cancelled by user');
      } else {
        toast.error(`Import failed: ${msg}`);
      }
    }
  };

  return (
    <TransferModalShell
      isOpen={isOpen}
      isHidden={isHidden}
      onCloseOrCancel={handleCancelOrClose}
      titleId="import-modal-title"
      descriptionId="import-modal-desc"
      description="Import CSV or JSON data with column mapping into the current table"
      icon={<Upload className="w-5 h-5" />}
      iconColorClass="text-emerald-500"
      maxWidthClass="max-w-2xl"
      maxHeightClass="max-h-[90vh]"
      canMinimize={isImporting}
      onMinimize={() => useModalStore.getState().minimizeTransferModal()}
      title={
        <>
          {t('transfer.importIntoTable', 'Import Data into')} <span className="font-mono text-text">{tableName}</span>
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
            onClick={handleStartImport}
            disabled={isImporting || !filePath || !preview}
            data-testid="confirm-import-btn"
            className="px-4 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white flex items-center space-x-1.5 transition-colors disabled:opacity-50"
          >
            {isImporting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t('transfer.importingWithPercent', { percent: progressPct, defaultValue: `Importing (${progressPct}%)...` })}</span>
              </>
            ) : (
              <>
                <CheckCircle className="w-3.5 h-3.5" />
                <span>{t('transfer.startImport', 'Start Import')}</span>
              </>
            )}
          </button>
        </>
      }
    >

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
            {/* File Picker Section */}
            <div className="p-4 bg-sidebar rounded border border-line space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="font-medium text-text block">{t('transfer.sourceFileLabel', 'Select Data Source')}</span>
                  <span className="text-muted text-[11px]">
                    Supported formats: CSV, JSON Array, and NDJSON
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleChooseFile}
                  disabled={isImporting}
                  data-testid="choose-import-file-btn"
                  className="px-3 py-1.5 rounded bg-panel hover:bg-black/5 dark:hover:bg-white/10 border border-line text-text font-medium flex items-center space-x-1.5 transition-colors disabled:opacity-50"
                >
                  <FileUp className="w-3.5 h-3.5 text-blue-500" />
                  <span>{filePath ? t('transfer.browse', 'Change File...') : t('transfer.browseFile', 'Choose File...')}</span>
                </button>
              </div>

              {filePath && (
                <div className="pt-2 border-t border-line flex items-center justify-between font-mono text-[11px] text-text">
                  <span className="truncate max-w-sm" title={filePath}>
                    {filePath}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-500 uppercase font-semibold">
                    {format}
                  </span>
                </div>
              )}
            </div>

            {/* Delimiter & Header Options (CSV) */}
            {filePath && format === 'csv' && (
              <div className="grid grid-cols-2 gap-4 p-3 bg-sidebar rounded border border-line">
                <div className="flex items-center justify-between">
                  <label className="text-text">{t('transfer.delimiter', 'Delimiter')}</label>
                  <AppSelect
                    size="sm"
                    value={delimiter}
                    onChange={handleDelimiterChange}
                    data-testid="import-delimiter-select"
                    popoverMinWidth={160}
                    options={[
                      { value: ',', label: t('transfer.commaOption', 'Comma ( , )') },
                      { value: ';', label: t('transfer.semicolonOption', 'Semicolon ( ; )') },
                      { value: '\t', label: t('transfer.tabOption', 'Tab ( \\t )') },
                    ]}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <label className="text-text">{t('transfer.firstRowHeaders', 'First row is Header')}</label>
                  <input
                    type="checkbox"
                    checked={hasHeaders}
                    onChange={(e) => setHasHeaders(e.target.checked)}
                    data-testid="import-has-headers-checkbox"
                    className="rounded border-line text-blue-600 focus:ring-0 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {/* Preview Section */}
            {isLoadingPreview && (
              <div className="p-6 text-center text-muted flex flex-col items-center justify-center space-y-2">
                <Loader2 className="w-6 h-6 animate-spin text-emerald-500" />
                <span>{t('transfer.loadingPreview', 'Reading file preview...')}</span>
              </div>
            )}

            {preview && preview.preview_rows.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-text flex items-center space-x-1.5">
                    <Table className="w-3.5 h-3.5 text-blue-500" />
                    <span>{t('transfer.previewRowsCount', { count: preview.preview_rows.length, defaultValue: `File Preview (First ${preview.preview_rows.length} rows)` })}</span>
                  </span>
                  <span className="text-[11px] text-muted">
                    {preview.headers.length} columns detected
                  </span>
                </div>
                <div className="border border-line rounded overflow-x-auto max-h-36">
                  <table className="w-full text-left text-[11px] border-collapse font-mono">
                    <thead className="bg-sidebar text-muted sticky top-0 border-b border-line">
                      <tr>
                        {preview.headers.map((h, i) => (
                          <th key={i} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-grid">
                      {preview.preview_rows.map((row, rIdx) => (
                        <tr key={rIdx} className="hover:bg-black/5 dark:hover:bg-white/5">
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className="px-2.5 py-1 truncate max-w-xs text-text"
                              title={cell}
                            >
                              {cell === '' ? <span className="text-muted italic">empty</span> : cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Column Mapping Section */}
            {preview && preview.headers.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-text">{t('transfer.columnMapping', 'Column Mapping')}</span>
                  <span className="text-[11px] text-muted">
                    {t('transfer.matchColumnsHelp', 'Map file columns to destination table columns')}
                  </span>
                </div>
                <div className="border border-line rounded overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-sidebar text-[11px] text-muted border-b border-line">
                      <tr>
                        <th className="px-3 py-2 w-1/2">{t('transfer.sourceFileColumn', 'Source File Column')}</th>
                        <th className="px-1 py-2 text-center w-8"></th>
                        <th className="px-3 py-2 w-1/2">{t('transfer.targetDbColumn', 'Target Table Column')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-grid">
                      {preview.headers.map((srcCol, idx) => (
                        <tr key={srcCol} className="hover:bg-black/5 dark:hover:bg-white/5">
                          <td className="px-3 py-2 font-mono text-text truncate">
                            {srcCol}
                          </td>
                          <td className="px-1 py-2 text-center text-muted">
                            <ArrowRight className="w-3.5 h-3.5 inline" />
                          </td>
                          <td className="px-3 py-1.5">
                            <AppSelect
                              size="sm"
                              value={mappings[srcCol] || '__SKIP__'}
                              onChange={(val) => handleMappingChange(srcCol, val)}
                              data-testid={`mapping-select-${idx}`}
                              searchable={tableColumns.length > 10}
                              className={`w-full ${
                                mappings[srcCol] && mappings[srcCol] !== '__SKIP__'
                                  ? 'border-emerald-500/60 text-emerald-600 dark:text-emerald-400'
                                  : 'text-muted italic'
                              }`}
                              options={[
                                { value: '__SKIP__', label: t('transfer.skipColumn', '(Skip this column)') },
                                ...tableColumns.map((col) => ({
                                  value: col.name,
                                  label: `${col.name} (${col.dataType})`,
                                })),
                              ]}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Error Handling Policy */}
            {preview && (
              <div className="p-3.5 bg-sidebar rounded border border-line space-y-2">
                <label className="block text-text font-medium mb-1">
                  {t('transfer.errorPolicyLabel', 'Error Handling Policy')}
                </label>
                <div className="space-y-1.5">
                  <label className="flex items-center space-x-2 text-muted cursor-pointer">
                    <input
                      type="radio"
                      name="error-policy"
                      value="abort"
                      checked={errorPolicy === 'abort'}
                      onChange={() => setErrorPolicy('abort')}
                      data-testid="error-policy-abort"
                      className="rounded border-line text-emerald-600 focus:ring-0 focus:outline-none"
                    />
                    <span>
                      <strong className="text-text">{t('transfer.errorPolicyAbort', 'Atomic Transaction (Rollback on error)')}</strong>
                    </span>
                  </label>
                  <label className="flex items-center space-x-2 text-muted cursor-pointer">
                    <input
                      type="radio"
                      name="error-policy"
                      value="skip"
                      checked={errorPolicy === 'skip'}
                      onChange={() => setErrorPolicy('skip')}
                      data-testid="error-policy-skip"
                      className="rounded border-line text-emerald-600 focus:ring-0 focus:outline-none"
                    />
                    <span>
                      <strong className="text-text">{t('transfer.errorPolicySkip', 'Skip Invalid Rows')}</strong>
                    </span>
                  </label>
                </div>

                {/* Import Mode & Advanced Options */}
                <div className="pt-2.5 border-t border-line space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="import-mode-select" className="text-text font-medium">
                      {t('transfer.importModeLabel', 'Import Mode')}
                    </label>
                    <AppSelect
                      id="import-mode-select"
                      data-testid="import-mode-select"
                      size="sm"
                      value={importMode}
                      onChange={(val) => setImportMode(val as ImportMode)}
                      popoverMinWidth={260}
                      options={[
                        { value: 'atomic', label: t('transfer.importModeAtomic', 'Atomic (Single Transaction)') },
                        { value: 'chunked', label: t('transfer.importModeChunked', 'Chunked (Periodic Commits + Checkpoint)') },
                        { value: 'staging', label: t('transfer.importModeStaging', 'Staging (Temp Table Swap)') },
                      ]}
                    />
                  </div>
                  <label className="flex items-center space-x-2 text-text cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="import-resume-checkpoint"
                      checked={resumeFromCheckpoint}
                      onChange={(e) => setResumeFromCheckpoint(e.target.checked)}
                      className="rounded border-line text-emerald-600 focus:ring-0 focus:outline-none"
                    />
                    <span>{t('transfer.resumeCheckpoint', 'Resume from previous checkpoint if available')}</span>
                  </label>
                  <label className="flex items-center space-x-2 text-text cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="import-use-native-copy"
                      checked={useNativeCopy}
                      onChange={(e) => setUseNativeCopy(e.target.checked)}
                      className="rounded border-line text-emerald-600 focus:ring-0 focus:outline-none"
                    />
                    <span>{t('transfer.useNativeCopyImport', 'Use PostgreSQL Fast COPY (CSV, Abort mode)')}</span>
                  </label>
                </div>
              </div>
            )}

            {/* Real-time Progress Bar */}
            {isImporting && (
              <div className="p-4 bg-sidebar rounded border border-emerald-500/30 space-y-2">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="text-emerald-500 flex items-center space-x-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('transfer.importingRows', 'Importing rows...')}</span>
                  </span>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-muted">
                      {progress?.current_row?.toLocaleString() || 0}{' '}
                      {progress?.total_rows ? `/ ${progress.total_rows.toLocaleString()} rows` : 'rows processed'}
                      {rowsPerSec !== null ? ` • ${rowsPerSec.toLocaleString()} rows/s` : ''}
                      {etaSeconds !== null ? ` • ETA ~${etaSeconds}s` : ''}
                    </span>
                    <span
                      data-testid="import-modal-percent"
                      className="font-semibold text-emerald-500"
                    >
                      {progressPct}%
                    </span>
                  </div>
                </div>
                <div className="w-full bg-grid h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-emerald-500 h-full transition-all duration-200"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>
    </TransferModalShell>
  );
};
