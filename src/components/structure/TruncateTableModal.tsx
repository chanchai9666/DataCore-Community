import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ReadOnlyWarning } from '../common/ReadOnlyWarning';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { AlertTriangle, Eraser, X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { buildTruncateTablePlan } from './tableManagementHelpers';
import { ModalErrorBanner } from '../common/ModalErrorBanner';

export interface TruncateTableModalProps {
  isOpen: boolean;
  tableName: string;
  schemaName?: string;
  databaseName?: string;
  connectionId: string;
  driver?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export const TruncateTableModal: React.FC<TruncateTableModalProps> = ({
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
  const connections = useConnectionStore((s) => s.connections);
  const conn = connections.find((c) => c.id === connectionId);
  const isReadOnly = Boolean(
    conn?.readOnly || (conn as { read_only?: boolean } | undefined)?.read_only
  );

  const d = (driver || '').toLowerCase();
  const isSqlite = d.includes('sqlite');
  const isMysql = d.includes('mysql') || d.includes('mariadb');
  const isMssql = d === 'mssql' || d === 'sqlserver';
  const isDuckdb = d.includes('duckdb');
  const isPostgres = !driver || (!isSqlite && !isMysql && !isMssql && !isDuckdb);

  const [method, setMethod] = useState<'truncate' | 'delete'>(isSqlite ? 'delete' : 'truncate');
  const [restartIdentity, setRestartIdentity] = useState(false);
  const [cascade, setCascade] = useState(false);
  const [disableFkChecks, setDisableFkChecks] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setMethod(isSqlite ? 'delete' : 'truncate');
      setRestartIdentity(false);
      setCascade(false);
      setDisableFkChecks(false);
      setConfirmName('');
      setLoading(false);
      setError(null);
    }
  }, [isOpen, tableName, schemaName, connectionId, driver, isSqlite]);

  if (!isOpen) return null;

  const fullDisplay = schemaName ? `${schemaName}.${tableName}` : tableName;
  const effectiveMethod = isSqlite ? 'delete' : method;
  const plan = buildTruncateTablePlan({
    tableName,
    schemaName,
    driver,
    method: effectiveMethod,
    restartIdentity,
    cascade,
    disableFkChecks,
  });

  const handleTruncate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || isReadOnly) return;
    if (confirmName !== tableName) {
      setError(
        t('structure.confirmExactError', 'Please type "{{name}}" exactly to confirm.', {
          name: tableName,
        })
      );
      return;
    }

    setLoading(true);
    setError(null);

    const needsSession =
      plan.statements.length > 1 || plan.cleanupStatements.length > 0;
    const canReuseSession =
      needsSession &&
      typeof dbApi.openSession === 'function' &&
      typeof dbApi.executeQuery === 'function' &&
      typeof dbApi.closeSession === 'function';

    const tempTabId = `temp-truncate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let sessionOpened = false;
    const ignoredSet = new Set(plan.ignoreErrorsForStatements || []);

    try {
      if (canReuseSession) {
        await (databaseName
          ? dbApi.openSession(connectionId, tempTabId, databaseName)
          : dbApi.openSession(connectionId, tempTabId));
        sessionOpened = true;
      }

      for (let i = 0; i < plan.statements.length; i++) {
        const stmt = plan.statements[i];
        try {
          if (sessionOpened) {
            await dbApi.executeQuery(tempTabId, stmt);
          } else {
            await (databaseName
              ? dbApi.executeDirectQuery(connectionId, stmt, databaseName)
              : dbApi.executeDirectQuery(connectionId, stmt));
          }
        } catch (stmtErr) {
          if (ignoredSet.has(i)) {
            const msg = stmtErr instanceof Error ? stmtErr.message : String(stmtErr);
            if (/no such table:\s*sqlite_sequence/i.test(msg)) {
              continue;
            }
          }
          throw stmtErr;
        }
      }

      toast.success(
        t('structure.truncatedSuccess', 'Table "{{name}}" truncated successfully', {
          name: fullDisplay,
        })
      );
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.failedToTruncate', 'Failed to truncate table: {{error}}', { error: msg })
      );
    } finally {
      if (plan.cleanupStatements.length > 0) {
        for (const cleanupSql of plan.cleanupStatements) {
          try {
            if (sessionOpened) {
              await dbApi.executeQuery(tempTabId, cleanupSql);
            } else {
              await (databaseName
                ? dbApi.executeDirectQuery(connectionId, cleanupSql, databaseName)
                : dbApi.executeDirectQuery(connectionId, cleanupSql));
            }
          } catch {
            // best-effort cleanup
          }
        }
      }
      if (sessionOpened) {
        await dbApi.closeSession(tempTabId).catch(() => {});
      }
      setLoading(false);
    }
  };

  return (
    <AlertDialog.Root
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !loading) onClose();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/50 animate-in fade-in duration-150" />
        <AlertDialog.Content
          aria-describedby="truncate-table-description"
          className="fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-panel border border-amber-500/40 rounded-lg shadow-lg max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden text-text focus:outline-none"
        >
          <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-line bg-amber-50 dark:bg-amber-950/30">
            <div className="flex items-center space-x-2 text-amber-600 dark:text-amber-400">
              <Eraser className="w-5 h-5 flex-shrink-0" />
              <AlertDialog.Title asChild>
                <h2 id="truncate-table-title" className="text-sm font-semibold tracking-wide">
                  {t('structure.truncateTableTitle', 'Truncate Table')}
                </h2>
              </AlertDialog.Title>
            </div>
            <AlertDialog.Cancel asChild>
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                aria-label={t('common.close', 'Close')}
                className="text-muted hover:text-text transition-colors disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </AlertDialog.Cancel>
          </div>

          <form onSubmit={handleTruncate} className="flex flex-col flex-1 min-h-0">
            <div className="p-4 space-y-4 overflow-y-auto flex-1 min-h-0">
            {isReadOnly && (
              <ReadOnlyWarning
                testId="truncate-table-readonly-warning"
                message={t(
                  'transfer.targetReadOnlyError',
                  'Target connection is in Read-Only mode. Write operations are disabled.'
                )}
              />
            )}

            <AlertDialog.Description asChild>
              <div
                id="truncate-table-description"
                className="text-xs text-muted space-y-2"
              >
                <p>
                  {t('structure.truncateTableConfirm', 'Are you sure you want to clear all rows from table')}{' '}
                  <span className="font-mono font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/40 px-1 py-0.5 rounded">
                    {fullDisplay}
                  </span>
                  ?
                </p>
                <p className="text-amber-700 dark:text-amber-400">
                  {t(
                    'structure.truncateTableWarning',
                    'All rows in this table will be permanently deleted, while the table structure, columns, and indexes will remain intact.'
                  )}
                </p>
              </div>
            </AlertDialog.Description>

            {/* Clear Method Selector (non-SQLite) */}
            {isSqlite ? (
              <div className="text-[11px] px-2.5 py-1.5 rounded bg-sidebar text-muted border border-line">
                {t(
                  'structure.sqliteDeleteMethodNote',
                  'SQLite does not support TRUNCATE TABLE, so DELETE FROM will be used.'
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-muted">
                  {t('structure.truncateMethodLabel', 'Clear Method')}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="truncate-method-truncate"
                    onClick={() => setMethod('truncate')}
                    className={`px-2.5 py-1.5 rounded border text-xs font-mono text-left transition-colors ${
                      method === 'truncate'
                        ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-500 text-amber-800 dark:text-amber-200 font-semibold'
                        : 'bg-panel border-line text-muted hover:bg-black/5 dark:hover:bg-white/5'
                    }`}
                  >
                    <div>TRUNCATE TABLE</div>
                    <div className="font-sans text-[10px] opacity-75">
                      {t('structure.truncateMethodFastDesc', 'Fast, reclaims space')}
                    </div>
                  </button>
                  <button
                    type="button"
                    data-testid="truncate-method-delete"
                    onClick={() => setMethod('delete')}
                    className={`px-2.5 py-1.5 rounded border text-xs font-mono text-left transition-colors ${
                      method === 'delete'
                        ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-500 text-amber-800 dark:text-amber-200 font-semibold'
                        : 'bg-panel border-line text-muted hover:bg-black/5 dark:hover:bg-white/5'
                    }`}
                  >
                    <div>DELETE FROM</div>
                    <div className="font-sans text-[10px] opacity-75">
                      {t('structure.truncateMethodDeleteDesc', 'Respects triggers & FKs')}
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* Driver-Specific Options */}
            <div className="space-y-2">
              {isPostgres && effectiveMethod === 'truncate' && (
                <>
                  <label className="flex items-center space-x-2 text-xs text-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="truncate-restart-identity-checkbox"
                      checked={restartIdentity}
                      onChange={(e) => setRestartIdentity(e.target.checked)}
                      className="rounded border-line bg-bg text-amber-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                    />
                    <span>
                      {t(
                        'structure.truncateRestartIdentity',
                        'RESTART IDENTITY (Reset sequences / serial counters)'
                      )}
                    </span>
                  </label>
                  <label className="flex items-start space-x-2 text-xs text-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="truncate-cascade-checkbox"
                      checked={cascade}
                      onChange={(e) => setCascade(e.target.checked)}
                      className="mt-0.5 rounded border-line bg-bg text-red-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                    />
                    <span>
                      {t(
                        'structure.truncateCascade',
                        'CASCADE (Also truncate tables referencing this table via foreign keys)'
                      )}
                    </span>
                  </label>
                  {cascade && (
                    <div className="p-2 rounded bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-[11px] text-red-700 dark:text-red-300 flex items-start space-x-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        {t(
                          'structure.truncateCascadeWarning',
                          'CASCADE will also clear all rows from dependent child tables!'
                        )}
                      </span>
                    </div>
                  )}
                </>
              )}

              {isMysql && (
                <>
                  {effectiveMethod === 'delete' && (
                    <label className="flex items-center space-x-2 text-xs text-muted cursor-pointer select-none">
                      <input
                        type="checkbox"
                        data-testid="truncate-restart-identity-checkbox"
                        checked={restartIdentity}
                        onChange={(e) => setRestartIdentity(e.target.checked)}
                        className="rounded border-line bg-bg text-amber-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                      />
                      <span>
                        {t(
                          'structure.truncateMysqlResetAutoInc',
                          'Reset AUTO_INCREMENT to 1'
                        )}
                      </span>
                    </label>
                  )}
                  <label className="flex items-start space-x-2 text-xs text-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="truncate-disable-fk-checkbox"
                      checked={disableFkChecks}
                      onChange={(e) => setDisableFkChecks(e.target.checked)}
                      className="mt-0.5 rounded border-line bg-bg text-amber-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                    />
                    <span>
                      {t(
                        'structure.truncateDisableFkChecksMysql',
                        'Temporarily disable FOREIGN_KEY_CHECKS (restored automatically)'
                      )}
                    </span>
                  </label>
                </>
              )}

              {isSqlite && (
                <>
                  <label className="flex items-center space-x-2 text-xs text-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="truncate-restart-identity-checkbox"
                      checked={restartIdentity}
                      onChange={(e) => setRestartIdentity(e.target.checked)}
                      className="rounded border-line bg-bg text-amber-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                    />
                    <span>
                      {t(
                        'structure.truncateSqliteResetSeq',
                        'Reset AUTOINCREMENT sequence (sqlite_sequence)'
                      )}
                    </span>
                  </label>
                  <label className="flex items-start space-x-2 text-xs text-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="truncate-disable-fk-checkbox"
                      checked={disableFkChecks}
                      onChange={(e) => setDisableFkChecks(e.target.checked)}
                      className="mt-0.5 rounded border-line bg-bg text-amber-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                    />
                    <span>
                      {t(
                        'structure.truncateDisableFkChecksSqlite',
                        'Temporarily disable PRAGMA foreign_keys (restored automatically)'
                      )}
                    </span>
                  </label>
                </>
              )}

              {isMssql && effectiveMethod === 'delete' && (
                <label className="flex items-center space-x-2 text-xs text-muted cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="truncate-restart-identity-checkbox"
                    checked={restartIdentity}
                    onChange={(e) => setRestartIdentity(e.target.checked)}
                    className="rounded border-line bg-bg text-amber-600 focus-visible:ring-2 focus-visible:ring-accent focus:ring-offset-0"
                  />
                  <span>
                    {t(
                      'structure.truncateMssqlReseed',
                      'Reseed IDENTITY column to 0 (DBCC CHECKIDENT)'
                    )}
                  </span>
                </label>
              )}
            </div>

            <div>
              <label htmlFor="truncate-table-confirm-input" className="block text-xs text-muted mb-1">
                {t('structure.typeToConfirm', 'Please type "{{name}}" to confirm:', {
                  name: tableName,
                })}
              </label>
              <input
                id="truncate-table-confirm-input"
                type="text"
                autoFocus
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={tableName}
                className="w-full bg-bg border border-line rounded px-2.5 py-1.5 text-xs text-text font-mono focus:outline-none focus:border-amber-500"
                data-testid="truncate-table-confirm-input"
              />
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                {t('structure.sqlStatement', 'SQL Statement:')}
              </div>
              <pre
                data-testid="truncate-table-sql-preview"
                className="text-xs bg-sidebar border border-line p-2 rounded font-mono text-amber-700 dark:text-amber-300 whitespace-pre-wrap select-all"
              >
                {plan.previewSql}
              </pre>
            </div>

            <ModalErrorBanner error={error} testId="truncate-table-error-banner" />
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
                data-testid="confirm-truncate-table-btn"
                className="px-3 py-1.5 text-xs font-medium rounded bg-amber-600 hover:bg-amber-500 text-white flex items-center space-x-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('structure.truncating', 'Truncating...')}</span>
                  </>
                ) : (
                  <>
                    <Eraser className="w-3.5 h-3.5" />
                    <span>{t('structure.truncateTableTitle', 'Truncate Table')}</span>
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
