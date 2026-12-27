import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ReadOnlyWarning } from '../common/ReadOnlyWarning';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { AlertTriangle, Trash2, X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { buildDropDatabaseSql } from '../../api/queryBuilder';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import { ModalErrorBanner } from '../common/ModalErrorBanner';

export interface DropDatabaseModalProps {
  isOpen: boolean;
  databaseName: string;
  connectionId: string;
  connectionName?: string;
  driver?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export const DropDatabaseModal: React.FC<DropDatabaseModalProps> = ({
  isOpen,
  databaseName,
  connectionId,
  driver,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const conn = useConnectionStore((s) => s.connections.find((c) => c.id === connectionId));
  const isReadOnly = Boolean(
    conn?.readOnly || (conn as { read_only?: boolean } | undefined)?.read_only
  );
  const [confirmName, setConfirmName] = useState('');
  const [force, setForce] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setConfirmName('');
      setForce(false);
      setError(null);
      setLoading(false);
    }
  }, [isOpen, databaseName]);

  if (!isOpen) return null;

  const isPostgres = (driver || '').toLowerCase().includes('postgres');
  const sql = buildDropDatabaseSql({
    databaseName,
    driver,
    ifExists: true,
    force: isPostgres ? force : false,
  });

  const handleDrop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || isReadOnly) return;
    if (confirmName !== databaseName) {
      setError(
        t('structure.confirmExactError', 'Please type "{{name}}" exactly to confirm.', {
          name: databaseName,
        })
      );
      return;
    }

    setLoading(true);
    setError(null);

    try {
      await dbApi.executeDirectQuery(connectionId, sql);

      // Close open tabs associated with this database
      const { tabs, closeTab } = useTabStore.getState();
      const openTabs = tabs.filter(
        (tab) =>
          tab.connectionId === connectionId &&
          (tab.databaseName === databaseName || tab.schemaName === databaseName)
      );
      for (const tab of openTabs) {
        await closeTab(tab.id);
      }

      toast.success(
        t('structure.databaseDroppedSuccess', 'Database "{{name}}" dropped successfully', {
          name: databaseName,
        })
      );
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.failedToDropDatabase', 'Failed to drop database: {{error}}', {
          error: msg,
        })
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog.Root open={isOpen} onOpenChange={(open) => { if (!open && !loading) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/50 animate-in fade-in duration-150" />
        <AlertDialog.Content
          aria-describedby="drop-database-description"
          className="fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-panel border border-red-500/30 rounded-lg shadow-lg max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden text-text focus:outline-none"
        >
          <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-line bg-red-50 dark:bg-red-950/20">
            <div className="flex items-center space-x-2 text-red-500 dark:text-red-400">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <AlertDialog.Title asChild>
                <h2 id="drop-database-title" className="text-sm font-semibold tracking-wide">
                  {t('structure.dropDatabaseTitle', 'Drop Database')}
                </h2>
              </AlertDialog.Title>
            </div>
            <AlertDialog.Cancel asChild>
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                aria-label={t('common.close', 'Close dialog')}
                className="text-muted hover:text-text transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </AlertDialog.Cancel>
          </div>

          <form onSubmit={handleDrop} className="flex flex-col flex-1 min-h-0">
            <div className="p-4 space-y-4 overflow-y-auto flex-1 min-h-0">
            {isReadOnly && (
              <ReadOnlyWarning
                testId="drop-database-readonly-warning"
                message={t(
                  'transfer.targetReadOnlyError',
                  'Target connection is in Read-Only mode. Write operations are disabled.'
                )}
              />
            )}
            <AlertDialog.Description asChild>
              <div id="drop-database-description" className="text-xs text-muted space-y-2">
                <p>
                  {t('structure.dropDatabaseConfirm', 'Are you sure you want to drop database')}{' '}
                  <span className="font-mono font-bold text-red-700 dark:text-red-300 bg-red-100 dark:bg-red-950/40 px-1 py-0.5 rounded">
                    {databaseName}
                  </span>
                  ?
                </p>
                <p className="text-red-600 dark:text-red-400">
                  {t(
                    'structure.dropDatabaseWarning',
                    'This action is permanent and cannot be undone. All tables, views, routines, and data in this database will be permanently deleted.'
                  )}
                </p>
              </div>
            </AlertDialog.Description>

            <ModalErrorBanner error={error} testId="drop-database-error-banner" />

            {isPostgres && (
              <label className="flex items-center space-x-2 text-xs text-text cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="drop-database-force-checkbox"
                  checked={force}
                  onChange={(e) => setForce(e.target.checked)}
                  disabled={loading}
                  className="rounded border-line bg-bg text-red-600 focus:ring-red-500"
                />
                <span>{t('structure.forceDisconnectSessions', 'Force disconnect active sessions (WITH (FORCE))')}</span>
              </label>
            )}

            <div>
              <label htmlFor="drop-database-confirm-input" className="block text-xs font-medium text-text mb-1">
                {t('structure.typeToConfirm', 'Type "{{name}}" to confirm', { name: databaseName })}
              </label>
              <input
                id="drop-database-confirm-input"
                data-testid="drop-database-confirm-input"
                type="text"
                value={confirmName}
                onChange={(e) => {
                  setConfirmName(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={databaseName}
                autoFocus
                disabled={loading}
                className="w-full px-3 py-2 text-xs bg-bg border border-line text-text rounded-md focus:outline-none focus:ring-2 focus:ring-red-500 font-mono"
              />
            </div>

            <pre
              data-testid="drop-database-sql-preview"
              className="p-2.5 bg-sidebar text-red-600 dark:text-red-400 rounded text-[11px] font-mono overflow-x-auto border border-line whitespace-pre-wrap break-all"
            >
              {sql}
            </pre>

            </div>

            <div className="shrink-0 flex items-center justify-end space-x-2 px-4 py-3 border-t border-line bg-sidebar">
              <AlertDialog.Cancel asChild>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={loading}
                  className="px-3 py-1.5 text-xs font-medium text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5 rounded transition-colors"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
              </AlertDialog.Cancel>
              <button
                type="submit"
                data-testid="confirm-drop-database-btn"
                disabled={loading || isReadOnly || confirmName !== databaseName}
                className="px-4 py-1.5 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded flex items-center space-x-1.5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{t('structure.dropDatabaseButton', 'Drop Database')}</span>
              </button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
};
