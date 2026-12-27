// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  useTransferJob,
  computeTransferRates,
  detectImportFileFormat,
  autoMapImportColumns,
  buildImportColumnMappings,
} from './useTransferJob';
import { cancelTransfer, onTransferProgress } from '../../api/dataTransferApi';
import { useTransferMonitorStore } from '../../stores/transferMonitorStore';
import type { TransferProgress } from '../../types/dataTransfer';

vi.mock('../../api/dataTransferApi', () => ({
  cancelTransfer: vi.fn().mockResolvedValue(undefined),
  onTransferProgress: vi.fn(),
}));

describe('useTransferJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTransferMonitorStore.getState().reset();
  });

  it('tracks job start, matching progress updates, completion, and cleans up listener', async () => {
    let progressCb: ((p: TransferProgress) => void) | undefined;
    const unlisten = vi.fn();
    vi.mocked(onTransferProgress).mockImplementation(async (cb) => {
      progressCb = cb;
      return unlisten;
    });

    let resolveExec!: (val: { rows: number; bytes: number; ms: number }) => void;
    let capturedJobId = '';

    const { result } = renderHook(() => useTransferJob(100));
    expect(result.current.isRunning).toBe(false);
    expect(result.current.progress).toBeNull();
    expect(result.current.progressPct).toBe(0);

    let runPromise!: Promise<{ rows: number; bytes: number; ms: number }>;
    act(() => {
      runPromise = result.current.runJob({
        jobPrefix: 'exp',
        label: 'Export users',
        direction: 'export',
        totalRows: 100,
        initialStatus: 'Starting export...',
        execute: (jobId) => {
          capturedJobId = jobId;
          return new Promise((resolve) => {
            resolveExec = resolve;
          });
        },
        getCompletionMetrics: (r) => ({
          rowsProcessed: r.rows,
          bytesWritten: r.bytes,
          elapsedMs: r.ms,
        }),
      });
    });

    // Wait for onTransferProgress registration microtask
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.isRunning).toBe(true);
    expect(result.current.activeJobIdRef.current).toBe(capturedJobId);
    expect(useTransferMonitorStore.getState().jobs[capturedJobId]?.status).toBe('running');

    // Progress event for a different job should NOT overwrite local progress
    act(() => {
      progressCb?.({
        job_id: 'other_job',
        current_row: 99,
        total_rows: 100,
        percent: 99,
        status: 'Other job',
      });
    });
    expect(result.current.progress?.job_id).toBe(capturedJobId);
    expect(result.current.progressPct).toBe(0);

    // Progress event for this job updates local progress and monitor store
    act(() => {
      progressCb?.({
        job_id: capturedJobId,
        current_row: 40,
        total_rows: 100,
        percent: 40,
        status: 'Writing rows...',
      });
    });
    expect(result.current.progressPct).toBe(40);
    expect(result.current.progress?.status).toBe('Writing rows...');

    // Complete job
    await act(async () => {
      resolveExec({ rows: 100, bytes: 2048, ms: 500 });
      const res = await runPromise;
      expect(res).toEqual({ rows: 100, bytes: 2048, ms: 500 });
    });

    expect(result.current.isRunning).toBe(false);
    expect(result.current.isCancelling).toBe(false);
    expect(result.current.activeJobIdRef.current).toBeNull();
    expect(result.current.progressPct).toBe(100);
    expect(result.current.progress?.status).toBe('done');
    expect(unlisten).toHaveBeenCalledTimes(1);
    expect(useTransferMonitorStore.getState().jobs[capturedJobId]?.status).toBe('completed');

    act(() => {
      result.current.resetJobState();
    });
    expect(result.current.progress).toBeNull();
  });

  it('transitions monitor store to error and cleans up listener when execute fails', async () => {
    const unlisten = vi.fn();
    vi.mocked(onTransferProgress).mockResolvedValue(unlisten);
    let capturedJobId = '';

    const { result } = renderHook(() => useTransferJob());

    await act(async () => {
      await expect(
        result.current.runJob({
          jobPrefix: 'imp',
          label: 'Import orders',
          direction: 'import',
          initialStatus: 'Importing...',
          execute: async (jobId) => {
            capturedJobId = jobId;
            throw new Error('Disk full');
          },
          getCompletionMetrics: () => ({ rowsProcessed: 0, elapsedMs: 1 }),
        })
      ).rejects.toThrow('Disk full');
    });

    expect(result.current.isRunning).toBe(false);
    expect(result.current.activeJobIdRef.current).toBeNull();
    expect(unlisten).toHaveBeenCalledTimes(1);
    const job = useTransferMonitorStore.getState().jobs[capturedJobId];
    expect(job?.status).toBe('error');
    expect(job?.errorMessage).toBe('Disk full');
  });

  it('handles cancellation requests, guards against double-cancel, and marks cancelled errors', async () => {
    const unlisten = vi.fn();
    vi.mocked(onTransferProgress).mockResolvedValue(unlisten);
    let rejectExec!: (err: Error) => void;
    let capturedJobId = '';

    const { result } = renderHook(() => useTransferJob());

    // Cancel when idle returns false
    await expect(result.current.cancelActiveJob()).resolves.toBe(false);
    expect(cancelTransfer).not.toHaveBeenCalled();

    let runPromise!: Promise<void>;
    act(() => {
      runPromise = result.current.runJob({
        jobPrefix: 'exp',
        label: 'Export big table',
        direction: 'export',
        initialStatus: 'Exporting...',
        execute: (jobId) => {
          capturedJobId = jobId;
          return new Promise<void>((_, reject) => {
            rejectExec = reject;
          });
        },
        getCompletionMetrics: () => ({ rowsProcessed: 0, elapsedMs: 1 }),
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    // First cancel succeeds
    let cancelled = false;
    await act(async () => {
      cancelled = await result.current.cancelActiveJob();
    });
    expect(cancelled).toBe(true);
    expect(result.current.isCancelling).toBe(true);
    expect(cancelTransfer).toHaveBeenCalledWith(capturedJobId);

    // Second cancel while already cancelling is ignored
    let secondCancel = true;
    await act(async () => {
      secondCancel = await result.current.cancelActiveJob();
    });
    expect(secondCancel).toBe(false);
    expect(cancelTransfer).toHaveBeenCalledTimes(1);

    // Backend rejects with cancelled error
    await act(async () => {
      rejectExec(new Error('Transfer cancelled by user'));
      await expect(runPromise).rejects.toThrow('Transfer cancelled by user');
    });

    expect(unlisten).toHaveBeenCalledTimes(1);
    expect(result.current.isRunning).toBe(false);
    expect(result.current.isCancelling).toBe(false);
    expect(useTransferMonitorStore.getState().jobs[capturedJobId]?.status).toBe('cancelled');
  });

  it('continues when onTransferProgress throws and still invokes unlisten if unmounted while in flight', async () => {
    // 1. Listener registration failure should not abort the job
    vi.mocked(onTransferProgress).mockRejectedValueOnce(new Error('non-Tauri env'));
    const { result } = renderHook(() => useTransferJob());
    await act(async () => {
      const res = await result.current.runJob({
        jobPrefix: 'imp',
        label: 'Import CSV',
        direction: 'import',
        initialStatus: 'Running',
        execute: async () => ({ ok: true }),
        getCompletionMetrics: () => ({ rowsProcessed: 5, elapsedMs: 10 }),
      });
      expect(res).toEqual({ ok: true });
    });

    // 2. Unmounting while in-flight still cleans up listener once execute settles
    const unlisten = vi.fn();
    vi.mocked(onTransferProgress).mockResolvedValueOnce(unlisten);
    let resolveExec!: () => void;

    const { result: result2, unmount } = renderHook(() => useTransferJob());
    let inflight!: Promise<void>;
    act(() => {
      inflight = result2.current.runJob({
        jobPrefix: 'exp',
        label: 'Export while unmounting',
        direction: 'export',
        initialStatus: 'Running',
        execute: () =>
          new Promise<void>((resolve) => {
            resolveExec = resolve;
          }),
        getCompletionMetrics: () => ({ rowsProcessed: 1, elapsedMs: 5 }),
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    unmount();
    resolveExec();
    await inflight;

    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});

describe('useTransferJob pure helpers', () => {
  it('detectImportFileFormat handles plain and compressed CSV, TSV, and JSON files', () => {
    expect(detectImportFileFormat('/tmp/users.csv')).toEqual({ format: 'csv', delimiter: ',' });
    expect(detectImportFileFormat('/tmp/users.csv.gz')).toEqual({ format: 'csv', delimiter: ',' });
    expect(detectImportFileFormat('/tmp/users.tsv')).toEqual({ format: 'csv', delimiter: '\t' });
    expect(detectImportFileFormat('/tmp/users.tsv.zst')).toEqual({ format: 'csv', delimiter: '\t' });
    expect(detectImportFileFormat('/tmp/events.json')).toEqual({ format: 'json' });
    expect(detectImportFileFormat('/tmp/events.ndjson.gz')).toEqual({ format: 'json' });
    expect(detectImportFileFormat('/tmp/events.jsonl.zstd')).toEqual({ format: 'json' });
  });

  it('autoMapImportColumns matches case- and underscore-insensitively and applies unmatched sentinel', () => {
    const targetCols = [
      { name: 'user_id', dataType: 'integer' },
      { name: 'FullName', dataType: 'text' },
    ];
    expect(autoMapImportColumns(['UserId', 'full_name', 'extra'], targetCols, '__skip__')).toEqual({
      UserId: 'user_id',
      full_name: 'FullName',
      extra: '__skip__',
    });
  });

  it('buildImportColumnMappings filters skipped/empty columns and preserves target_type', () => {
    const targetCols = [
      { name: 'id', dataType: 'bigint' },
      { name: 'email', dataType: 'varchar' },
    ];
    expect(
      buildImportColumnMappings(
        { col_a: 'id', col_b: '__skip__', col_c: '', col_d: 'email' },
        targetCols,
        '__skip__'
      )
    ).toEqual([
      { source_column: 'col_a', target_column: 'id', target_type: 'bigint' },
      { source_column: 'col_d', target_column: 'email', target_type: 'varchar' },
    ]);
  });

  it('computeTransferRates calculates rowsPerSec and etaSeconds when elapsed_ms is sufficient', () => {
    expect(computeTransferRates(null, 0)).toEqual({ rowsPerSec: null, etaSeconds: null });
    expect(
      computeTransferRates({ current_row: 100, elapsed_ms: 100, status: 'exporting' }, 10)
    ).toEqual({ rowsPerSec: null, etaSeconds: null });
    expect(
      computeTransferRates(
        { current_row: 5000, rows_processed: 5000, elapsed_ms: 2000, status: 'exporting' },
        50
      )
    ).toEqual({ rowsPerSec: 2500, etaSeconds: 2 });
  });
});
