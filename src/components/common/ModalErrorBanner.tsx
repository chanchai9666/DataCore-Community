import React from 'react';
import { AlertCircle, Copy, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { cleanErrorMessage } from '../../utils/sqlErrorParser';

export interface ModalErrorBannerProps {
  error: string | null | undefined;
  onDismiss?: () => void;
  recoveryHint?: string;
  copyButtonTestId?: string;
  testId?: string;
  className?: string;
}

function inferRecoveryHint(raw: string, t: (key: string, fallback: string) => string): string | null {
  const lower = raw.toLowerCase();
  if (lower.includes('connection refused') || lower.includes('econnrefused') || lower.includes('timed out') || lower.includes('timeout')) {
    return t('common.errorHintConnection', 'Verify the host, port, and network/SSH settings, then try again.');
  }
  if (lower.includes('password') || lower.includes('authentication') || lower.includes('access denied') || lower.includes('permission')) {
    return t('common.errorHintAuth', 'Check your username, password, or database permissions.');
  }
  return null;
}

/**
 * Truncate a potentially multi-line/very long error message for toast notifications
 * so the full details stay inside the scrollable modal banner instead of overflowing the viewport.
 */
export function truncateErrorForToast(message: string, maxLength = 180): string {
  const normalized = message.trim();
  const firstLine = normalized.split(/\r?\n/)[0]?.trim() || normalized;
  const hasMoreLines = /\r?\n/.test(normalized);
  if (!hasMoreLines && firstLine.length <= maxLength) {
    return firstLine;
  }
  const clipped = firstLine.slice(0, maxLength).trimEnd();
  return `${clipped}…`;
}

/**
 * Scrollable error banner for modals with word wrapping and a Copy Error action.
 */
export const ModalErrorBanner: React.FC<ModalErrorBannerProps> = ({
  error,
  onDismiss,
  recoveryHint,
  copyButtonTestId,
  testId = 'modal-error-banner',
  className = '',
}) => {
  const { t } = useTranslation();

  if (!error) return null;

  const cleanedMessage = cleanErrorMessage(error);
  const hasRawDetails = cleanedMessage !== error.trim();
  const hint = recoveryHint ?? inferRecoveryHint(error, t);

  const handleCopy = () => {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(error);
      toast.success(t('transfer.errorsCopied', 'Errors copied to clipboard'));
    }
  };

  return (
    <div
      role="alert"
      data-testid={testId}
      className={`text-xs text-red-600 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded overflow-hidden min-w-0 ${className}`.trim()}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-red-100/60 dark:bg-red-900/30 border-b border-red-200/80 dark:border-red-800/50">
        <div className="flex items-center gap-1.5 font-semibold text-[11px] text-red-700 dark:text-red-300">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{t('common.error', 'Error')}</span>
        </div>
        <div className="shrink-0 flex items-center gap-1">
          <button
            type="button"
            data-testid={copyButtonTestId}
            onClick={handleCopy}
            title={t('transfer.copyErrors', 'Copy Error')}
            aria-label={t('transfer.copyErrors', 'Copy Error')}
            className="inline-flex items-center space-x-1 px-2 py-0.5 rounded bg-white/80 dark:bg-zinc-900/80 hover:bg-white dark:hover:bg-zinc-800 border border-red-200 dark:border-red-800/60 text-[11px] font-medium transition-colors"
          >
            <Copy className="w-3 h-3" />
            <span>{t('transfer.copyErrors', 'Copy Error')}</span>
          </button>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label={t('common.close', 'Close')}
              className="p-0.5 rounded hover:bg-red-200/60 dark:hover:bg-red-900/40 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
      <div
        data-testid={`${testId}-message`}
        className="w-full max-h-36 overflow-y-auto px-3 py-2 whitespace-pre-wrap break-words select-text"
      >
        {cleanedMessage}
      </div>
      {hint && (
        <div
          data-testid={`${testId}-hint`}
          className="px-3 py-1.5 text-[11px] text-red-700/90 dark:text-red-200/90 bg-red-100/40 dark:bg-red-900/20 border-t border-red-200/70 dark:border-red-800/40"
        >
          {hint}
        </div>
      )}
      {hasRawDetails && (
        <details className="px-3 py-1.5 text-[11px] border-t border-red-200/70 dark:border-red-800/40 bg-red-50/60 dark:bg-red-950/30">
          <summary className="cursor-pointer select-none font-medium text-red-700 dark:text-red-300">
            {t('common.technicalDetails', 'Technical details')}
          </summary>
          <pre className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] opacity-85 select-text">
            {error}
          </pre>
        </details>
      )}
    </div>
  );
};
