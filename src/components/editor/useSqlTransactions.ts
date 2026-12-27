import { useCallback } from 'react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';

interface UseSqlTransactionsParams {
  targetTabId: string | null | undefined;
  ensureSession: () => Promise<void>;
  setAutoCommitStore: (tabId: string, enabled: boolean) => void;
  setErrorMessage: (msg: string | null) => void;
  onError?: (err: unknown) => void;
}

export function useSqlTransactions({
  targetTabId,
  ensureSession,
  setAutoCommitStore,
  setErrorMessage,
  onError,
}: UseSqlTransactionsParams) {
  const handleToggleAutoCommit = useCallback(
    async (enabled: boolean) => {
      if (!targetTabId) return;
      try {
        await ensureSession();
        await dbApi.setAutocommit(targetTabId, enabled);
        setAutoCommitStore(targetTabId, enabled);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
        onError?.(err);
      }
    },
    [targetTabId, setAutoCommitStore, setErrorMessage, onError, ensureSession]
  );

  const handleCommit = useCallback(async () => {
    if (!targetTabId) return;
    try {
      await ensureSession();
      await dbApi.commitTransaction(targetTabId);
      toast.success('Transaction committed');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      toast.error(`Commit failed: ${msg}`);
      onError?.(err);
    }
  }, [targetTabId, setErrorMessage, onError, ensureSession]);

  const handleRollback = useCallback(async () => {
    if (!targetTabId) return;
    try {
      await ensureSession();
      await dbApi.rollbackTransaction(targetTabId);
      toast.info('Transaction rolled back');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      toast.error(`Rollback failed: ${msg}`);
      onError?.(err);
    }
  }, [targetTabId, setErrorMessage, onError, ensureSession]);

  return {
    handleToggleAutoCommit,
    handleCommit,
    handleRollback,
  };
}
