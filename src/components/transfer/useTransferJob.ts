import { useState, useRef, useCallback } from 'react';
import {
  cancelTransfer,
  onTransferProgress,
} from '../../api/dataTransferApi';
import {
  useTransferMonitorStore,
  calculateTransferPercent,
} from '../../stores/transferMonitorStore';
import type {
  ColumnMapping,
  TransferFormat,
  TransferProgress,
} from '../../types/dataTransfer';

export interface RunTransferJobParams<TResult> {
  jobPrefix: string;
  label: string;
  direction: 'export' | 'import';
  totalRows?: number;
  initialStatus: string;
  execute: (jobId: string) => Promise<TResult>;
  getCompletionMetrics: (result: TResult) => {
    rowsProcessed: number;
    bytesWritten?: number;
    elapsedMs: number;
    totalRows?: number;
  };
}

export interface UseTransferJobReturn {
  isRunning: boolean;
  isCancelling: boolean;
  progress: TransferProgress | null;
  progressPct: number;
  rowsPerSec: number | null;
  etaSeconds: number | null;
  activeJobIdRef: React.MutableRefObject<string | null>;
  runJob: <TResult>(params: RunTransferJobParams<TResult>) => Promise<TResult>;
  cancelActiveJob: () => Promise<boolean>;
  resetJobState: () => void;
}

/**
 * Computes live throughput (rows/s) and estimated remaining seconds from a TransferProgress snapshot.
 */
export function computeTransferRates(
  progress: TransferProgress | null,
  progressPct: number
): { rowsPerSec: number | null; etaSeconds: number | null } {
  const elapsedMs = progress?.elapsed_ms ?? 0;
  const rows = progress?.rows_processed ?? progress?.current_row ?? 0;
  const rowsPerSec =
    elapsedMs >= 200 && rows > 0 ? Math.round((rows / elapsedMs) * 1000) : null;
  const etaSeconds =
    elapsedMs >= 500 && progressPct > 0 && progressPct < 100
      ? Math.max(1, Math.round((elapsedMs / 1000) * ((100 - progressPct) / progressPct)))
      : null;
  return { rowsPerSec, etaSeconds };
}

/**
 * Shared lifecycle hook for data transfer modals (`ExportModal`, `DataExportWizardModal`,
 * `ImportModal`, `DataImportWizardModal`). Manages job IDs, `transfer://progress` listeners,
 * TransferMonitorStore synchronization, and cancellation.
 */
export function useTransferJob(fallbackTotalRows?: number): UseTransferJobReturn {
  const [isRunning, setIsRunning] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  const resetJobState = useCallback(() => {
    setIsRunning(false);
    setIsCancelling(false);
    setProgress(null);
    activeJobIdRef.current = null;
  }, []);

  const cancelActiveJob = useCallback(async (): Promise<boolean> => {
    const jobId = activeJobIdRef.current;
    if (!isRunning || !jobId || isCancelling) {
      return false;
    }
    setIsCancelling(true);
    try {
      await cancelTransfer(jobId);
      return true;
    } catch (err) {
      console.error('Failed to cancel transfer job:', err);
      return true;
    }
  }, [isRunning, isCancelling]);

  const runJob = useCallback(async <TResult,>({
    jobPrefix,
    label,
    direction,
    totalRows,
    initialStatus,
    execute,
    getCompletionMetrics,
  }: RunTransferJobParams<TResult>): Promise<TResult> => {
    const jobId = `${jobPrefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    activeJobIdRef.current = jobId;
    setIsRunning(true);
    setIsCancelling(false);
    setProgress({
      job_id: jobId,
      current_row: 0,
      total_rows: totalRows,
      percent: 0,
      status: initialStatus,
    });

    const monitorStore = useTransferMonitorStore.getState();
    monitorStore.startJob({
      jobId,
      label,
      direction,
      totalRows,
    });

    let unlisten: (() => void) | undefined;
    try {
      if (typeof onTransferProgress === 'function') {
        try {
          unlisten = await onTransferProgress((p) => {
            if (!p.job_id || p.job_id === jobId) {
              setProgress(p);
            }
            useTransferMonitorStore.getState().handleProgress(p);
          });
        } catch {
          // Ignore listener registration errors in non-Tauri environments
        }
      }

      const result = await execute(jobId);
      const metrics = getCompletionMetrics(result);
      monitorStore.completeJob(jobId, {
        rowsProcessed: metrics.rowsProcessed,
        bytesWritten: metrics.bytesWritten,
        elapsedMs: metrics.elapsedMs,
      });
      setProgress({
        job_id: jobId,
        current_row: metrics.rowsProcessed,
        total_rows: metrics.totalRows ?? totalRows,
        percent: 100,
        status: 'done',
      });
      return result;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (activeJobIdRef.current) {
        if (msg.toLowerCase().includes('cancelled')) {
          useTransferMonitorStore.getState().cancelJob(activeJobIdRef.current).catch(() => {});
        } else {
          useTransferMonitorStore.getState().failJob(activeJobIdRef.current, msg);
        }
      }
      throw err;
    } finally {
      if (unlisten) unlisten();
      setIsRunning(false);
      setIsCancelling(false);
      activeJobIdRef.current = null;
    }
  }, []);

  const progressPct = calculateTransferPercent(progress, fallbackTotalRows);
  const { rowsPerSec, etaSeconds } = computeTransferRates(progress, progressPct);

  return {
    isRunning,
    isCancelling,
    progress,
    progressPct,
    rowsPerSec,
    etaSeconds,
    activeJobIdRef,
    runJob,
    cancelActiveJob,
    resetJobState,
  };
}

/**
 * Auto-detects transfer format and delimiter from a file path (stripping optional .gz/.zst suffix).
 */
export function detectImportFileFormat(filePath: string): {
  format: TransferFormat;
  delimiter?: string;
} {
  const lower = filePath.toLowerCase().replace(/\.(gz|zst|zstd)$/i, '');
  if (lower.endsWith('.json') || lower.endsWith('.ndjson') || lower.endsWith('.jsonl')) {
    return { format: 'json' };
  }
  if (lower.endsWith('.tsv')) {
    return { format: 'csv', delimiter: '\t' };
  }
  return { format: 'csv', delimiter: ',' };
}

/**
 * Auto-maps source file headers to destination table columns (case- and underscore-insensitive).
 */
export function autoMapImportColumns(
  headers: string[],
  targetColumns: { name: string; dataType: string }[],
  unmatchedValue = ''
): Record<string, string> {
  const autoMappings: Record<string, string> = {};
  const targetColNames = targetColumns.map((c) => c.name);

  for (const src of headers) {
    const matched = targetColNames.find(
      (t) =>
        t.toLowerCase() === src.toLowerCase() ||
        t.toLowerCase().replace(/_/g, '') === src.toLowerCase().replace(/_/g, '')
    );
    if (matched) {
      autoMappings[src] = matched;
    } else if (unmatchedValue !== '') {
      autoMappings[src] = unmatchedValue;
    }
  }
  return autoMappings;
}

/**
 * Converts a UI mapping dictionary into `ColumnMapping[]` payload for `importData`.
 */
export function buildImportColumnMappings(
  mappings: Record<string, string>,
  targetColumns: { name: string; dataType: string }[],
  skipSentinel?: string
): ColumnMapping[] {
  return Object.entries(mappings)
    .filter(([_, target]) => Boolean(target) && target !== skipSentinel)
    .map(([source, target]) => {
      const matched = targetColumns.find((tc) => tc.name === target);
      return {
        source_column: source,
        target_column: target,
        target_type: matched?.dataType,
      };
    });
}
