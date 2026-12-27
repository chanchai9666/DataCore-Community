import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Zap, X, Loader2, Code2, Terminal, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { openQueryTab } from '../sidebar/tabHelpers';
import { ModalErrorBanner, truncateErrorForToast } from '../common/ModalErrorBanner';
import { AppSelect } from '../common/AppSelect';
import { useModalA11y } from '../common/AppModal';
import {
  buildCreateTriggerSql,
  isTriggerSupportedForDriver,
} from './tabs/TriggersTab';

export interface CreateTriggerModalProps {
  isOpen: boolean;
  connectionId: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
  availableTables?: string[];
  initialTableName?: string;
  onClose: () => void;
  onSuccess?: (triggerName: string) => void;
}

export const CreateTriggerModal: React.FC<CreateTriggerModalProps> = ({
  isOpen,
  connectionId,
  schemaName,
  databaseName,
  driver = 'postgres',
  availableTables = [],
  initialTableName,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const d = driver.toLowerCase();
  const isPostgres = d.includes('postgres');
  const isMssql = d.includes('mssql');
  const supported = isTriggerSupportedForDriver(driver);

  const [triggerName, setTriggerName] = useState('');
  const [tableName, setTableName] = useState(initialTableName || availableTables[0] || '');
  const [timing, setTiming] = useState<'BEFORE' | 'AFTER' | 'INSTEAD OF'>(
    isMssql ? 'AFTER' : 'AFTER'
  );
  const [event, setEvent] = useState<'INSERT' | 'UPDATE' | 'DELETE'>('INSERT');
  const [bodySql, setBodySql] = useState(
    isPostgres ? 'my_trigger_fn()' : '/* trigger SQL statements */'
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({ isOpen, onClose, disabled: loading });

  useEffect(() => {
    if (isOpen) {
      setTriggerName('');
      setTableName(initialTableName || availableTables[0] || '');
      setTiming('AFTER');
      setEvent('INSERT');
      setBodySql(isPostgres ? 'my_trigger_fn()' : '/* trigger SQL statements */');
      setError(null);
      setLoading(false);
    }
  }, [isOpen, initialTableName, availableTables, isPostgres]);

  if (!isOpen) return null;

  const trimmedTrigger = triggerName.trim();
  const trimmedTable = tableName.trim();
  const trimmedBody = bodySql.trim();

  const previewSql =
    supported && trimmedTrigger && trimmedTable && trimmedBody
      ? buildCreateTriggerSql({
          triggerName: trimmedTrigger,
          tableName: trimmedTable,
          schemaName: schemaName || databaseName,
          driver,
          timing,
          event,
          bodySql: trimmedBody,
        })
      : '';

  const handleOpenInEditor = () => {
    const sqlToOpen =
      previewSql ||
      buildCreateTriggerSql({
        triggerName: trimmedTrigger || 'trg_new',
        tableName: trimmedTable || 'my_table',
        schemaName: schemaName || databaseName,
        driver,
        timing,
        event,
        bodySql: trimmedBody || (isPostgres ? 'my_trigger_fn()' : 'SELECT 1'),
      });
    openQueryTab({
      connectionId,
      schemaName,
      databaseName,
      driver,
      initialQuery: sqlToOpen,
    });
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supported) return;
    if (!trimmedTrigger) {
      setError(t('structure.triggerNameRequired', 'Trigger name is required.'));
      return;
    }
    if (!trimmedTable) {
      setError(t('structure.triggerTableRequired', 'Target table is required.'));
      return;
    }
    if (!trimmedBody) {
      setError(t('structure.triggerBodyRequired', 'Trigger body / function is required.'));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await dbApi.executeDirectQuery(connectionId, previewSql, databaseName);
      toast.success(
        t('structure.triggerCreatedSuccess', {
          name: trimmedTrigger,
          defaultValue: `Trigger "${trimmedTrigger}" created successfully`,
        })
      );
      onSuccess?.(trimmedTrigger);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.triggerCreateFailed', {
          error: truncateErrorForToast(msg),
          defaultValue: `Failed to create trigger: ${truncateErrorForToast(msg)}`,
        })
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in"
      data-testid="create-trigger-modal"
    >
      <div
        ref={containerRef}
        {...dialogProps}
        aria-labelledby="create-trigger-modal-title"
        className="w-full max-w-xl rounded-xl border border-line bg-panel shadow-lg overflow-hidden flex flex-col max-h-[90vh] focus:outline-none"
      >
        <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-line bg-surface">
          <div className="flex items-center gap-2">
            <Zap size={16} className="text-amber-500" />
            <h2 id="create-trigger-modal-title" className="text-sm font-semibold text-text">
              {t('structure.createTrigger', 'Create Trigger')}
            </h2>
            {(schemaName || databaseName) && (
              <span className="text-[11px] px-2 py-0.5 rounded bg-black/5 dark:bg-white/10 text-muted font-mono">
                {schemaName || databaseName}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="p-1 rounded-md text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            <X size={15} />
          </button>
        </div>

        {!supported ? (
          <div className="p-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-text">
              <AlertTriangle size={16} className="text-amber-500 shrink-0 mt-0.5" />
              <span>
                {t(
                  'structure.triggerUnsupportedDuckdb',
                  'DuckDB does not support CREATE TRIGGER statements.'
                )}
              </span>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-md border border-line bg-surface text-text text-xs font-medium"
              >
                {t('common.close', 'Close')}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5 overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="create-trigger-name" className="block text-xs font-medium text-text mb-1">
                  {t('structure.triggerNameLabel', 'Trigger Name')}
                </label>
                <input
                  id="create-trigger-name"
                  data-testid="create-trigger-name-input"
                  type="text"
                  value={triggerName}
                  onChange={(e) => {
                    setTriggerName(e.target.value);
                    setError(null);
                  }}
                  placeholder="e.g. trg_audit_users"
                  className="w-full h-[30px] px-3 rounded-md bg-[var(--bg-input)] border border-line focus:border-accent text-text text-xs font-mono focus:outline-none"
                  autoFocus
                />
              </div>

              <div>
                <label htmlFor="create-trigger-table" className="block text-xs font-medium text-text mb-1">
                  {t('structure.triggerTargetTableLabel', 'Target Table')}
                </label>
                {availableTables.length > 0 ? (
                  <AppSelect
                    id="create-trigger-table"
                    data-testid="create-trigger-table-select"
                    size="sm"
                    searchable={availableTables.length > 8}
                    value={tableName}
                    onChange={(v) => setTableName(v)}
                    options={availableTables.map((tbl) => ({ value: tbl, label: tbl }))}
                    className="font-mono"
                  />
                ) : (
                  <input
                    id="create-trigger-table"
                    data-testid="create-trigger-table-input"
                    type="text"
                    value={tableName}
                    onChange={(e) => setTableName(e.target.value)}
                    placeholder="e.g. users"
                    className="w-full h-[30px] px-3 rounded-md bg-[var(--bg-input)] border border-line focus:border-accent text-text text-xs font-mono focus:outline-none"
                  />
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="create-trigger-timing" className="block text-xs font-medium text-text mb-1">
                  {t('structure.triggerTimingLabel', 'Timing')}
                </label>
                <AppSelect
                  id="create-trigger-timing"
                  data-testid="create-trigger-timing-select"
                  size="sm"
                  value={timing}
                  onChange={(v) =>
                    setTiming(v as 'BEFORE' | 'AFTER' | 'INSTEAD OF')
                  }
                  options={[
                    ...(!isMssql ? [{ value: 'BEFORE', label: 'BEFORE' }] : []),
                    { value: 'AFTER', label: 'AFTER' },
                    { value: 'INSTEAD OF', label: 'INSTEAD OF' },
                  ]}
                />
              </div>
              <div>
                <label htmlFor="create-trigger-event" className="block text-xs font-medium text-text mb-1">
                  {t('structure.triggerEventLabel', 'Event')}
                </label>
                <AppSelect
                  id="create-trigger-event"
                  data-testid="create-trigger-event-select"
                  size="sm"
                  value={event}
                  onChange={(v) =>
                    setEvent(v as 'INSERT' | 'UPDATE' | 'DELETE')
                  }
                  options={[
                    { value: 'INSERT', label: 'INSERT' },
                    { value: 'UPDATE', label: 'UPDATE' },
                    { value: 'DELETE', label: 'DELETE' },
                  ]}
                />
              </div>
            </div>

            <div>
              <label htmlFor="create-trigger-body" className="block text-xs font-medium text-text mb-1">
                {isPostgres
                  ? t('structure.triggerFunctionLabel', 'Trigger Function Call (PostgreSQL)')
                  : t('structure.triggerBodyLabel', 'Trigger Body SQL')}
              </label>
              <textarea
                id="create-trigger-body"
                data-testid="create-trigger-body-input"
                rows={4}
                value={bodySql}
                onChange={(e) => {
                  setBodySql(e.target.value);
                  setError(null);
                }}
                placeholder={
                  isPostgres
                    ? 'audit_log_fn()'
                    : 'UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id'
                }
                className="w-full px-3 py-2 rounded-md bg-[var(--bg-input)] border border-line focus:border-accent text-text text-xs font-mono focus:outline-none resize-y"
              />
            </div>

            {previewSql && (
              <div className="rounded-md border border-line bg-surface p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted mb-1">
                  <Code2 size={12} />
                  <span>{t('structure.sqlPreviewLabel', 'SQL Preview')}</span>
                </div>
                <pre className="text-[11px] font-mono text-text whitespace-pre-wrap break-all max-h-32 overflow-y-auto">
                  {previewSql}
                </pre>
              </div>
            )}

            {error && <ModalErrorBanner error={error} />}

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleOpenInEditor}
                className="px-2.5 py-1.5 rounded-md border border-line bg-surface text-text text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10 transition-colors flex items-center gap-1.5"
              >
                <Terminal size={13} />
                <span>{t('structure.openInSqlEditor', 'Open in SQL Editor')}</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md border border-line bg-surface text-text text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={loading || !trimmedTrigger || !trimmedTable || !trimmedBody}
                  data-testid="create-trigger-submit-btn"
                  className="px-3.5 py-1.5 rounded-md bg-accent text-accent-fg text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center gap-1.5"
                >
                  {loading && <Loader2 size={13} className="animate-spin" />}
                  <span>{t('structure.createTrigger', 'Create Trigger')}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
