import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ReadOnlyWarning } from '../common/ReadOnlyWarning';
import { AlertTriangle, Trash2, X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import { buildDropViewSql } from './CreateViewModal';
import { buildDropTriggerSql } from './tabs/TriggersTab';
import { buildDropProcedureSql } from './procedureHelpers';
import { ModalErrorBanner, truncateErrorForToast } from '../common/ModalErrorBanner';
import { useModalA11y } from '../common/AppModal';

export interface DropObjectModalProps {
  isOpen: boolean;
  objectType: 'view' | 'materialized_view' | 'trigger' | 'procedure';
  objectName: string;
  tableName?: string;
  schemaName?: string;
  databaseName?: string;
  identityArgs?: string;
  connectionId: string;
  driver?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export const DropObjectModal: React.FC<DropObjectModalProps> = ({
  isOpen,
  objectType,
  objectName,
  tableName,
  schemaName,
  databaseName,
  identityArgs,
  connectionId,
  driver = 'postgres',
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const conn = useConnectionStore((s) => s.connections.find((c) => c.id === connectionId));
  const isReadOnly = Boolean(
    conn?.readOnly || (conn as { read_only?: boolean } | undefined)?.read_only
  );
  const [cascade, setCascade] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({ isOpen, onClose, disabled: loading });

  const isPostgres = driver.toLowerCase().includes('postgres');
  const isView = objectType === 'view' || objectType === 'materialized_view';
  const isProcedure = objectType === 'procedure';

  useEffect(() => {
    if (isOpen) {
      setCascade(false);
      setError(null);
      setLoading(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const sql = isView
    ? buildDropViewSql({
        viewName: objectName,
        schemaName: schemaName || databaseName,
        driver,
        materialized: objectType === 'materialized_view',
        cascade,
      })
    : isProcedure
    ? buildDropProcedureSql({
        procedureName: objectName,
        schemaName,
        databaseName,
        driver,
        identityArgs,
        cascade,
      })
    : buildDropTriggerSql({
        triggerName: objectName,
        tableName,
        schemaName: schemaName || databaseName,
        driver,
      });

  const handleDrop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || isReadOnly) return;
    setLoading(true);
    setError(null);
    try {
      await dbApi.executeDirectQuery(connectionId, sql, databaseName);

      if (isView) {
        const { tabs, closeTab } = useTabStore.getState();
        const openTabs = tabs.filter(
          (tab) =>
            tab.connectionId === connectionId &&
            tab.tableName === objectName &&
            (!schemaName || tab.schemaName === schemaName)
        );
        for (const tab of openTabs) {
          await closeTab(tab.id);
        }
      }

      toast.success(
        isView
          ? t('structure.viewDroppedSuccess', {
              name: objectName,
              defaultValue: `View "${objectName}" dropped successfully`,
            })
          : isProcedure
          ? t('structure.procedureDroppedSuccess', {
              name: objectName,
              defaultValue: `Procedure "${objectName}" dropped successfully`,
            })
          : t('structure.triggerDroppedSuccess', {
              name: objectName,
              defaultValue: `Trigger "${objectName}" dropped successfully`,
            })
      );
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.dropObjectFailed', {
          error: truncateErrorForToast(msg),
          defaultValue: `Failed to drop object: ${truncateErrorForToast(msg)}`,
        })
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in"
      ref={containerRef}
      {...dialogProps}
      aria-labelledby="drop-object-modal-title"
      data-testid="drop-object-modal"
    >
      <div className="w-full max-w-md rounded-xl border border-red-500/30 bg-panel shadow-2xl overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-line bg-red-500/10">
          <div className="flex items-center gap-2 text-red-500">
            <AlertTriangle size={16} />
            <h2 id="drop-object-modal-title" className="text-sm font-semibold">
              {isView
                ? t('structure.dropViewTitle', 'Drop View')
                : isProcedure
                ? t('structure.dropProcedureTitle', 'Drop Procedure')
                : t('structure.dropTriggerTitle', 'Drop Trigger')}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => { if (!loading) onClose(); }}
            disabled={loading}
            aria-label={t('common.close', 'Close')}
            className="p-1 rounded-md text-muted hover:text-text disabled:opacity-40"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={(e) => void handleDrop(e)} className="p-4 space-y-3">
          {isReadOnly && (
            <ReadOnlyWarning
              testId="drop-object-readonly-warning"
              message={t(
                'transfer.targetReadOnlyError',
                'Target connection is in Read-Only mode. Write operations are disabled.'
              )}
            />
          )}
          <p className="text-xs text-text leading-relaxed">
            {isView
              ? t('structure.dropViewConfirm', {
                  name: objectName,
                  defaultValue: `Are you sure you want to drop view "${objectName}"?`,
                })
              : isProcedure
              ? t('structure.dropProcedureConfirm', {
                  name: objectName,
                  defaultValue: `Are you sure you want to drop procedure "${objectName}"?`,
                })
              : t('structure.dropTriggerConfirm', {
                  name: objectName,
                  defaultValue: `Are you sure you want to drop trigger "${objectName}"?`,
                })}
          </p>

          {isPostgres && (isView || isProcedure) && (
            <label className="flex items-center gap-2 text-xs text-text cursor-pointer select-none">
              <input
                type="checkbox"
                checked={cascade}
                onChange={(e) => setCascade(e.target.checked)}
                className="rounded border-line text-red-500 focus:ring-0"
              />
              <span>CASCADE</span>
            </label>
          )}

          <pre className="p-2.5 rounded border border-line bg-surface text-[11px] font-mono text-muted whitespace-pre-wrap break-all">
            {sql}
          </pre>

          {error && <ModalErrorBanner error={error} />}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => { if (!loading) onClose(); }}
              disabled={loading}
              className="px-3 py-1.5 rounded-md border border-line bg-surface text-text text-xs font-medium disabled:opacity-50"
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={loading || isReadOnly}
              data-testid="drop-object-submit-btn"
              className="px-3.5 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-medium disabled:opacity-50 flex items-center gap-1.5"
            >
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              <span>{t('common.delete', 'Drop')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
