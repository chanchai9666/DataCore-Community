import { useCallback } from 'react';
import { toast } from 'sonner';

/**
 * Shared cancel-or-close handler for transfer modals backed by `cancelActiveJob`.
 * When an active job is cancelled, shows a toast and keeps the modal open so the user sees the status.
 */
export function useCancelAndClose(
  cancelActiveJob: () => Promise<boolean>,
  onClose: () => void,
  cancelledMessage: string
) {
  return useCallback(async () => {
    if (await cancelActiveJob()) {
      toast.info(cancelledMessage);
      return;
    }
    onClose();
  }, [cancelActiveJob, onClose, cancelledMessage]);
}
