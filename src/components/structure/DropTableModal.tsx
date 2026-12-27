import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ReadOnlyWarning } from '../common/ReadOnlyWarning';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { AlertTriangle, Trash2, X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import { buildDropTableSql } from './tableManagementHelpers';
import { ModalErrorBanner, truncateErrorForToast } from '../common/ModalErrorBanner';

export interface DropTableModalProps {
  isOpen: boolean;
  tableName: string;
  schemaName?: string;
  databaseName?: string;
  connectionId: string;
  driver?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export const DropTableModal: React.FC<DropTableModalProps> = ({
  isOpen,
  tableName,
  schemaName,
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
  const [cascade, setCascade] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setCascade(false);
      setConfirmName('');
      setError(null);
      setLoading(false);
    }
  }, [isOpen, tableName]);

  if (!isOpen) return null;

  const fullDisplay = schemaName ? `${schemaName}.${tableName}` : tableName;
  const isPostgres = !driver || driver.toLowerCase().includes('postgres');
  const sql = buildDropTableSql(tableName, schemaName, driver, cascade);

  const handleDrop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || isReadOnly) return;
    if (confirmName !== tableName) {
      setError(t('structure.confirmExactError', 'Please type "{{name}}" exactly to confirm.', { name: tableName }));
      return;
    }

    setLoading(true);
    setError(null);

    try {
      await (databaseName
        ? dbApi.executeDirectQuery(connectionId, sql, databaseName)
        : dbApi.executeDirectQuery(connectionId, sql));

      // Close open tabs for this table
      const { tabs, closeTab } = useTabStore.getState();
      const openTabs = tabs.filter(
        (t) =>
          t.connectionId === connectionId &&
          t.tableName === tableName &&
          (!schemaName || t.schemaName === schemaName)
      );
      for (const t of openTabs) {
        await closeTab(t.id);
      }

      toast.success(t('structure.droppedSuccess', 'Table "{{name}}" dropped successfully', { name: fullDisplay }));
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(t('structure.failedToDrop', 'Failed to drop table: {{error}}', { error: truncateErrorForToast(msg) }));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog.Root open={isOpen} onOpenChange={(open) => { if (!open && !loading) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/50 animate-in fade-in duration-150" />
        <AlertDialog.Content
          aria-describedby="drop-table-description"
          className="fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-panel border border-red-500/30 rounded-lg shadow-lg max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden text-text focus:outline-none"
        >
          <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-line bg-red-50 dark:bg-red-950/20">
            <div className="flex items-center space-x-2 text-red-500 dark:text-red-400">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <AlertDialog.Title asChild>
                <h2 id="drop-table-title" className="text-sm font-semibold tracking-wide">
                  {t('structure.dropTableTitle', 'Drop Table')}
                </h2>
              </AlertDialog.Title>
            </div>
            <AlertDialog.Cancel asChild>
              <button
                type="button"
                onClick={() => { if (!loading) onClose(); }}
                disabled={loading}
                aria-label={t('common.close', 'Close dialog')}
                className="text-muted hover:text-text transition-colors disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </AlertDialog.Cancel>
          </div>

          <form onSubmit={handleDrop} className="flex flex-col flex-1 min-h-0">
            <div className="p-4 space-y-4 overflow-y-auto flex-1 min-h-0">
            {isReadOnly && (
              <ReadOnlyWarning
                testId="drop-table-readonly-warning"
                message={t(
                  'transfer.targetReadOnlyError',
                  'Target connection is in Read-Only mode. Write operations are disabled.'
                )}
              />
            )}
            <AlertDialog.Description asChild>
              <div id="drop-table-description" className="text-xs text-muted space-y-2">
                <p>
                  {t('structure.dropTableConfirm', 'Are you sure you want to drop table')}{' '}
                  <span className="font-mono font-bold text-red-700 dark:text-red-300 bg-red-100 dark:bg-red-950/40 px-1 py-0.5 rounded">
                    {fullDisplay}
                  </span>
                  ?
                </p>
                <p className="text-red-600 dark:text-red-400">
                  {t('structure.dropTableWarning', 'This action is permanent and cannot be undone. All data, indexes, and triggers associated with this table will be deleted.')}
                </p>
              </div>
            </AlertDialog.Description>

            {isPostgres && (
              <label className="flex items-center space-x-2 text-xs text-muted cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cascade}
                  onChange={(e) => setCascade(e.target.checked)}
                  className="rounded border-line bg-bg text-red-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                />
                <span>{t('structure.cascade', 'Cascade drop dependent objects (foreign keys, views)')}</span>
              </label>
            )}

            <div>
              <label htmlFor="drop-table-confirm-input" className="block text-xs text-muted mb-1">
                {t('structure.typeToConfirm', 'Type {{name}} to confirm:', { name: tableName })}
              </label>
              <input
                id="drop-table-confirm-input"
                type="text"
                autoFocus
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={tableName}
                className="w-full bg-bg border border-line rounded px-2.5 py-1.5 text-xs text-text font-mono focus:outline-none focus:border-red-500"
                data-testid="drop-table-confirm-input"
              />
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                {t('structure.sqlStatement', 'SQL Statement:')}
              </div>
              <pre className="text-xs bg-sidebar border border-line p-2 rounded font-mono text-red-700 dark:text-red-300 whitespace-pre-wrap select-all">
                {sql}
              </pre>
            </div>

            <ModalErrorBanner error={error} testId="drop-table-error-banner" />
            </div>

            <div className="shrink-0 flex justify-end space-x-2 px-4 py-3 border-t border-line bg-sidebar">
              <AlertDialog.Cancel asChild>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={loading}
                  className="px-3 py-1.5 text-xs font-medium text-muted hover:text-text transition-colors"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
              </AlertDialog.Cancel>
              <button
                type="submit"
                disabled={loading || isReadOnly || confirmName !== tableName}
                data-testid="confirm-drop-table-btn"
                className="px-3 py-1.5 text-xs font-medium rounded bg-red-600 hover:bg-red-500 text-white flex items-center space-x-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('structure.dropping', 'Dropping...')}</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('structure.dropTableTitle', 'Drop Table')}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
};
