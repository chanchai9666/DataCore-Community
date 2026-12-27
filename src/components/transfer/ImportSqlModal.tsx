import React, { useState, useEffect, useRef } from 'react';
import { Upload, X, Loader2, Database, Minimize2, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { dbApi } from '../../api/db';
import { AppSelect } from '../common/AppSelect';
import {
  pickSqlImportFile,
  checkIsPgBinaryDump,
  onTransferProgress,
  cancelTransfer,
} from '../../api/dataTransferApi';
import { useConnectionStore } from '../../stores/connectionStore';
import { useModalStore } from '../../stores/modalStore';
import { useTargetSchemaOptions } from '../../hooks/useTargetSchemaOptions';
import {
  useTransferMonitorStore,
  calculateTransferPercent,
  calculateTransferMetrics,
  formatBytes,
} from '../../stores/transferMonitorStore';
import { formatDurationElapsed as formatDuration } from '../../utils/format';
import { DbBadge } from '../sidebar/DbBadge';
import { ModalErrorBanner, truncateErrorForToast } from '../common/ModalErrorBanner';
import { useModalA11y } from '../common/AppModal';
import type { SqlImportResult, TransferProgress } from '../../types/dataTransfer';
import type { DatabaseDriver } from '../../types/db';

export interface ImportSqlModalProps {
  isOpen: boolean;
  isHidden?: boolean;
  connectionId: string;
  databaseName?: string;
  schemaName?: string;
  onClose: () => void;
  onSuccess?: (result: SqlImportResult) => void;
}

export const ImportSqlModal: React.FC<ImportSqlModalProps> = ({
  isOpen,
  isHidden = false,
  connectionId,
  databaseName,
  schemaName,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const connections = useConnectionStore((s) => s.connections);
  const [selectedConnectionId, setSelectedConnectionId] = useState<string>(connectionId);
  const [selectedDatabaseName, setSelectedDatabaseName] = useState<string>(databaseName || '');
  const [selectedSchemaName, setSelectedSchemaName] = useState<string>(schemaName || '');
  const [filePath, setFilePath] = useState<string>('');
  const [errorPolicy, setErrorPolicy] = useState<'abort' | 'continue'>('abort');
  const [loading, setLoading] = useState<boolean>(false);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [importSummary, setImportSummary] = useState<{
    result: SqlImportResult;
    elapsedMs: number;
    isBinaryDump: boolean;
  } | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({
    isOpen: isOpen && !isHidden,
    onClose,
    disabled: loading,
  });

  const fallbackDriver: DatabaseDriver = schemaName ? 'postgres' : 'sqlite';
  const connOptions = connections.some((c) => c.id === selectedConnectionId)
    ? connections
    : [{ id: selectedConnectionId, name: selectedConnectionId, driver: fallbackDriver, database: '' }, ...connections];

  const destConn = connections.find((c) => c.id === selectedConnectionId) || connOptions.find((c) => c.id === selectedConnectionId);
  const isSqlite = destConn?.driver === 'sqlite';
  const isDuckdb = destConn?.driver === 'duckdb';
  const isEmbedded = isSqlite || isDuckdb;
  const isPostgres = destConn?.driver === 'postgres';
  const isMysql = destConn?.driver === 'mysql' || destConn?.driver === 'mariadb';

  const { options: schemaOptions, databaseOptions } = useTargetSchemaOptions({
    isOpen,
    targetConnectionId: selectedConnectionId,
    driver: destConn?.driver,
    configuredDatabase: destConn?.database,
    targetDatabase: isPostgres ? selectedDatabaseName : undefined,
  });

  const mergedSchemaOptions = Array.from(
    new Set([
      ...schemaOptions,
      ...(selectedSchemaName.trim() ? [selectedSchemaName.trim()] : []),
    ])
  );

  useEffect(() => {
    if (isOpen) {
      setSelectedConnectionId(connectionId);
      const conn = connections.find((c) => c.id === connectionId) || { driver: fallbackDriver, database: '' };
      if (conn?.driver === 'postgres') {
        setSelectedDatabaseName(databaseName || conn?.database || '');
      } else {
        setSelectedDatabaseName('');
      }
      if (conn?.driver === 'sqlite' || conn?.driver === 'duckdb') {
        setSelectedSchemaName('');
      } else if (conn?.driver === 'mysql' || conn?.driver === 'mariadb') {
        setSelectedSchemaName(schemaName || databaseName || conn?.database || '');
      } else {
        setSelectedSchemaName(schemaName || 'public');
      }
      setFilePath('');
      setErrorPolicy('abort');
      setLoading(false);
      setProgress(null);
      setError(null);
      setImportSummary(null);
      activeJobIdRef.current = null;
    }
  }, [isOpen, connectionId, databaseName, schemaName, connections, fallbackDriver]);

  const handleConnectionChange = (newConnId: string) => {
    setSelectedConnectionId(newConnId);
    const newConn = connections.find((c) => c.id === newConnId);
    if (newConn?.driver === 'postgres') {
      setSelectedDatabaseName(newConn.database || '');
      setSelectedSchemaName(selectedSchemaName || 'public');
    } else if (newConn?.driver === 'sqlite' || newConn?.driver === 'duckdb') {
      setSelectedDatabaseName('');
      setSelectedSchemaName('');
    } else if (newConn?.driver === 'mysql' || newConn?.driver === 'mariadb') {
      setSelectedDatabaseName('');
      setSelectedSchemaName(newConn.database || '');
    }
  };

  const effectiveDatabase =
    isPostgres && selectedDatabaseName.trim() && selectedDatabaseName.trim() !== (destConn?.database || '')
      ? selectedDatabaseName.trim()
      : undefined;

  const effectiveSchema = isEmbedded ? undefined : (selectedSchemaName.trim() || undefined);

  useEffect(() => {
    if (!isOpen || !loading) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [isOpen, loading]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (isOpen && loading && typeof onTransferProgress === 'function') {
      Promise.resolve(
        onTransferProgress((p) => {
          if (!activeJobIdRef.current || !p.job_id || p.job_id === activeJobIdRef.current) {
            setProgress(p);
          }
          useTransferMonitorStore.getState().handleProgress(p);
        })
      )
        .then((unsub) => {
          if (typeof unsub === 'function') unlisten = unsub;
        })
        .catch(() => {
          // Ignore listener registration errors in non-Tauri environments
        });
    }
    return () => {
      if (unlisten) unlisten();
    };
  }, [isOpen, loading]);

  if (!isOpen) return null;

  const handleCancelOrClose = async () => {
    if (loading && activeJobIdRef.current) {
      try {
        await useTransferMonitorStore.getState().cancelJob(activeJobIdRef.current);
        toast.info(t('transfer.importCancelled', 'SQL import cancelled by user'));
      } catch (err) {
        console.error('Failed to cancel SQL import:', err);
        try {
          await cancelTransfer(activeJobIdRef.current);
        } catch {
          // ignore fallback cancel error
        }
      }
      return;
    }
    onClose();
  };

  const handlePickFile = async () => {
    try {
      const selected = await pickSqlImportFile();
      if (selected) {
        setFilePath(selected);
        setError(null);
      }
    } catch (err: unknown) {
      console.error('File pick error:', err);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!filePath.trim()) {
      setError(t('transfer.chooseValidFile', 'Please choose a valid SQL script file to import.'));
      return;
    }

    const jobId = `import-sql-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    activeJobIdRef.current = jobId;
    setLoading(true);
    setError(null);
    setProgress({
      job_id: jobId,
      current_row: 0,
      percent: 0,
      status: t('transfer.executingStatements', 'Executing statements...'),
    });

    const fileName = filePath.trim().split(/[\\/]/).pop() || 'script.sql';
    useTransferMonitorStore.getState().startJob({
      jobId,
      label: `Import SQL ${fileName}`,
      direction: 'import',
    });

    const startedAt = Date.now();
    try {
      const trimmedPath = filePath.trim();
      const isBinaryDump = trimmedPath.toLowerCase().endsWith('.dump')
        ? await checkIsPgBinaryDump(trimmedPath).catch(() => false)
        : false;

      if (isBinaryDump) {
        throw new Error(
          t(
            'transfer.pgDumpUnsupportedCommunity',
            'Binary PGDMP .dump files are not supported in DataCore Community. Please use plain-text .sql scripts.'
          )
        );
      }
      const result = await dbApi.importSql({
        connectionId: selectedConnectionId,
        ...(effectiveDatabase ? { database: effectiveDatabase } : {}),
        schema: effectiveSchema,
        filePath: trimmedPath,
        errorPolicy,
        jobId,
      });

      useTransferMonitorStore.getState().completeJob(jobId, {
        rowsProcessed: result.successfulStatements,
      });
      setProgress({
        job_id: jobId,
        current_row: result.successfulStatements,
        total_rows: result.totalStatements || undefined,
        percent: 100,
        status: 'done',
      });
      setImportSummary({
        result,
        elapsedMs: Date.now() - startedAt,
        isBinaryDump: false,
      });
      if (useModalStore.getState().isMinimized) {
        useModalStore
          .getState()
          .setBackgroundSummaryLabel(
            t('transfer.backgroundImportDone', 'Import Complete — View Summary')
          );
      }

      toast.success(
        t('transfer.importSuccessMsg', {
          success: result.successfulStatements,
          total: result.totalStatements,
          defaultValue: `SQL Script executed: ${result.successfulStatements} of ${result.totalStatements} statements succeeded.`,
        })
      );

      if (onSuccess) {
        onSuccess(result);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('cancelled')) {
        toast.info(t('transfer.importCancelled', 'SQL import cancelled by user'));
      } else {
        useTransferMonitorStore.getState().failJob(jobId, msg);
        setError(msg);
        const shortMsg = truncateErrorForToast(msg);
        toast.error(t('transfer.importFailedMsg', { error: shortMsg, defaultValue: `SQL Import failed: ${shortMsg}` }));
      }
    } finally {
      setLoading(false);
      activeJobIdRef.current = null;
    }
  };

  const progressPct = calculateTransferPercent(progress);

  return (
    <div
      ref={containerRef}
      {...dialogProps}
      aria-labelledby="import-sql-title"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-in fade-in duration-150 ${
        isHidden ? 'hidden pointer-events-none' : ''
      }`}
    >
      <div
        className="bg-panel border border-line rounded-lg shadow-lg w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden text-text"
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-line bg-sidebar">
          <div className="flex items-center space-x-2">
            <Upload className="w-4 h-4 text-emerald-500" />
            <h2 id="import-sql-title" className="text-sm font-semibold text-text">
              {t('transfer.sqlImportTitle', 'Execute SQL Script (Import)')}
            </h2>
          </div>
          <div className="flex items-center gap-1">
            {loading && (
              <button
                type="button"
                data-testid="import-sql-minimize-btn"
                onClick={() => useModalStore.getState().minimizeTransferModal()}
                title={t('transfer.runInBackground', 'Run in Background')}
                aria-label={t('transfer.runInBackground', 'Run in Background')}
                className="text-muted hover:text-text p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <Minimize2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handleCancelOrClose}
              aria-label={t('common.close', 'Close')}
              className="text-muted hover:text-text p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Form Body */}
        <form onSubmit={handleImport} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
            <ModalErrorBanner error={error} testId="import-sql-error-banner" />

          {/* Destination Connection Context Card */}
          <div className="p-3 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/50 rounded-lg space-y-2.5">
            <div className="flex items-center justify-between text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <div className="flex items-center space-x-1.5">
                <Database className="w-3.5 h-3.5" />
                <span>{t('transfer.destServerDb', 'Destination Server & Database')}</span>
              </div>
              {destConn && <DbBadge driver={destConn.driver} />}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div>
                <label
                  htmlFor="destination-connection-select"
                  className="block text-[11px] font-medium text-muted mb-1"
                >
                  {t('transfer.connection', 'Connection:')}
                </label>
                <AppSelect
                  id="destination-connection-select"
                  data-testid="destination-connection-select"
                  value={selectedConnectionId}
                  onChange={handleConnectionChange}
                  disabled={loading}
                  searchable={connOptions.length > 10}
                  className="w-full text-xs"
                  options={connOptions.map((c) => ({
                    value: c.id,
                    label: `${c.name} (${c.driver})`,
                  }))}
                />
              </div>

              {isPostgres && databaseOptions.length > 0 && (
                <div>
                  <label
                    htmlFor="destination-database-select"
                    className="block text-[11px] font-medium text-muted mb-1"
                  >
                    {t('transfer.database', 'Database:')}
                  </label>
                  <AppSelect
                    id="destination-database-select"
                    data-testid="destination-database-select"
                    value={selectedDatabaseName}
                    onChange={setSelectedDatabaseName}
                    disabled={loading}
                    searchable={databaseOptions.length > 10}
                    className="w-full text-xs font-mono"
                    optionClassName="font-mono"
                    options={databaseOptions.map((db) => ({ value: db, label: db }))}
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="destination-schema-input"
                  className="block text-[11px] font-medium text-muted mb-1"
                >
                  {isMysql ? t('transfer.dbSchema', 'Database / Schema:') : t('transfer.schema', 'Schema:')}
                </label>
                {isEmbedded ? (
                  <input
                    id="destination-schema-input"
                    data-testid="destination-schema-input"
                    type="text"
                    value=""
                    readOnly
                    placeholder={isSqlite ? 'N/A (SQLite)' : 'N/A (DuckDB)'}
                    disabled={true}
                    className="w-full h-[34px] px-2.5 py-1.5 text-xs font-mono border rounded bg-sidebar border-line text-muted opacity-70 cursor-not-allowed"
                  />
                ) : (
                  <AppSelect
                    id="destination-schema-input"
                    data-testid="destination-schema-input"
                    value={selectedSchemaName}
                    onChange={setSelectedSchemaName}
                    disabled={loading}
                    searchable={mergedSchemaOptions.length > 10}
                    className="w-full text-xs font-mono"
                    optionClassName="font-mono"
                    options={[
                      {
                        value: '',
                        label: t('transfer.noSchemaSelected', '-- Not specified (use script / default) --'),
                      },
                      ...mergedSchemaOptions.map((opt) => ({ value: opt, label: opt })),
                    ]}
                  />
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted mb-1">
              {t('transfer.targetDbSchema', 'Target Database / Schema')}
            </label>
            <div className="px-3 py-2 text-xs font-mono bg-sidebar border border-line rounded text-text">
              {isSqlite
                ? t('transfer.sqliteDb', { name: destConn?.name || 'Local', defaultValue: `SQLite Database (${destConn?.name || 'Local'})` })
                : isDuckdb
                ? `DuckDB (${destConn?.name || 'Local'})`
                : selectedSchemaName.trim() ||
                  t('transfer.noSchemaSelected', '-- Not specified (use script / default) --')}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted mb-1">
              {t('transfer.sqlFile', 'SQL File')} <span className="text-red-500">*</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                placeholder={t('transfer.sqlFilePlaceholder', 'Select or enter path to .sql or .dump file')}
                disabled={loading}
                className="flex-1 px-3 py-1.5 text-xs font-mono bg-grid border border-line rounded text-text focus:outline-none focus:border-emerald-500 truncate"
              />
              <button
                type="button"
                onClick={handlePickFile}
                disabled={loading}
                className="px-3 py-1.5 text-xs font-medium bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 text-text rounded border border-line transition-colors shrink-0"
              >
                {t('transfer.browse', 'Browse...')}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted mb-1">
              {t('transfer.errorPolicy', 'Error Handling Policy')}
            </label>
            <div className="flex items-center gap-4 text-xs">
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="radio"
                  name="errorPolicy"
                  value="abort"
                  checked={errorPolicy === 'abort'}
                  onChange={() => setErrorPolicy('abort')}
                  disabled={loading}
                  className="text-emerald-500 focus:ring-emerald-500 bg-grid border-line"
                />
                <span className="text-text">{t('transfer.abortOnError', 'Abort on error (Rollback)')}</span>
              </label>

              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="radio"
                  name="errorPolicy"
                  value="continue"
                  checked={errorPolicy === 'continue'}
                  onChange={() => setErrorPolicy('continue')}
                  disabled={loading}
                  className="text-emerald-500 focus:ring-emerald-500 bg-grid border-line"
                />
                <span className="text-text">{t('transfer.continueOnError', 'Continue on error')}</span>
              </label>
            </div>
          </div>

          {/* Progress display */}
          {loading && (() => {
            const elapsedMs = Math.max(progress?.elapsed_ms ?? elapsedSec * 1000, 1000);
            const bytesWritten = progress?.bytes_written ?? 0;
            const totalBytes = progress?.total_bytes;
            const metrics = calculateTransferMetrics({
              rowsProcessed: progress?.rows_processed ?? progress?.current_row ?? 0,
              bytesWritten,
              totalRows: progress?.total_rows,
              totalBytes,
              elapsedMs,
            });
            const fileLabel =
              progress?.current_file && progress?.total_files
                ? t('transfer.fileProgressLabel', {
                    index: progress.current_file_index ?? 1,
                    total: progress.total_files,
                    file: progress.current_file,
                    defaultValue: `File ${progress.current_file_index ?? 1}/${progress.total_files}: ${progress.current_file}`,
                  })
                : progress?.status || t('transfer.executingStatements', 'Executing statements...');

            return (
              <div className="p-3 bg-sidebar border border-line rounded space-y-2">
                <div className="flex items-center justify-between text-xs text-text">
                  <div className="flex items-center gap-2 min-w-0 pr-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                    <span className="truncate font-medium" title={fileLabel}>
                      {fileLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                    <span
                      data-testid="import-sql-percent"
                      className="font-semibold text-emerald-500"
                    >
                      {progressPct}%
                    </span>
                  </div>
                </div>
                <div className="w-full bg-grid h-1.5 rounded-full overflow-hidden">
                  <div
                    className="bg-emerald-500 h-full transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] font-mono text-muted">
                  <span>
                    {totalBytes
                      ? `${formatBytes(bytesWritten)} / ${formatBytes(totalBytes)}`
                      : `${progress?.current_row ?? 0} stmts`}
                    {typeof progress?.rows_imported === 'number' && progress.rows_imported > 0
                      ? ` · ${progress.rows_imported.toLocaleString()} ${t('status.rows', 'rows')}`
                      : ''}
                  </span>
                  <div className="flex items-center gap-2.5">
                    {metrics.mbPerSec > 0 && (
                      <span>{metrics.mbPerSec.toFixed(2)} MB/s</span>
                    )}
                    <span data-testid="import-sql-elapsed">
                      {t('transfer.elapsedShort', 'Elapsed')}: {formatDuration(elapsedSec * 1000)}
                    </span>
                    {metrics.etaSeconds !== null && (
                      <span data-testid="import-sql-eta">
                        ETA: ~{formatDuration(metrics.etaSeconds * 1000)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Completion Summary */}
          {importSummary && !loading && (
            <div
              data-testid="import-sql-summary"
              className="p-3.5 bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-lg space-y-2.5"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{t('transfer.importSummaryTitle', 'Import Completed')}</span>
                <span className="ml-auto font-mono text-[11px] text-muted">
                  {formatDuration(importSummary.elapsedMs)}
                </span>
              </div>
              {!importSummary.isBinaryDump && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
                  <div className="p-2 rounded bg-panel border border-line">
                    <div className="text-[10px] text-muted">
                      {t('transfer.totalStatementsLabel', 'Total Statements')}
                    </div>
                    <div className="font-mono font-semibold text-text">
                      {importSummary.result.totalStatements}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-panel border border-line">
                    <div className="text-[10px] text-muted">
                      {t('transfer.succeededStatementsLabel', 'Succeeded')}
                    </div>
                    <div className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                      {importSummary.result.successfulStatements}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-panel border border-line">
                    <div className="text-[10px] text-muted">
                      {t('transfer.failedStatementsLabel', 'Failed')}
                    </div>
                    <div
                      className={`font-mono font-semibold ${
                        importSummary.result.failedStatements > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-muted'
                      }`}
                    >
                      {importSummary.result.failedStatements}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-panel border border-line">
                    <div className="text-[10px] text-muted">
                      {t('transfer.rowsImportedLabel', 'Rows Imported')}
                    </div>
                    <div
                      data-testid="import-sql-summary-rows"
                      className="font-mono font-semibold text-emerald-600 dark:text-emerald-400"
                    >
                      {(importSummary.result.totalRowsAffected ?? 0).toLocaleString()}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          </div>

          {/* Footer Actions */}
          <div className="shrink-0 flex items-center justify-end space-x-2 px-5 py-3.5 border-t border-line bg-sidebar/40">
            {loading && (
              <button
                type="button"
                onClick={() => useModalStore.getState().minimizeTransferModal()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded text-text bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 border border-line transition-colors mr-auto"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span>{t('transfer.runInBackground', 'Run in Background')}</span>
              </button>
            )}
            {importSummary && !loading ? (
              <button
                type="button"
                data-testid="import-sql-summary-close-btn"
                onClick={onClose}
                className="px-4 py-1.5 text-xs font-medium rounded text-white bg-emerald-600 hover:bg-emerald-500 transition-colors shadow-sm"
              >
                {t('common.close', 'Close')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleCancelOrClose}
                  className="px-3.5 py-1.5 text-xs font-medium rounded text-muted hover:text-text bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 border border-line transition-colors"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={loading || !filePath.trim()}
                  className="inline-flex items-center space-x-1.5 px-4 py-1.5 text-xs font-medium rounded text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 transition-colors shadow-sm"
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t('transfer.executeSqlScript', 'Execute SQL Script')}</span>
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
