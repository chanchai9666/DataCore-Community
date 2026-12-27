import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ReadOnlyWarning } from '../common/ReadOnlyWarning';
import { Play, X, Loader2, Code2 } from 'lucide-react';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { openQueryTab } from '../sidebar/tabHelpers';
import { useModalA11y } from '../common/AppModal';
import { ModalErrorBanner } from '../common/ModalErrorBanner';
import type { RoutineParameter } from '../../types/db';
import {
  buildExecuteProcedureSql,
  type ProcedureParamInputValue,
} from './procedureHelpers';

export interface ExecuteProcedureModalProps {
  isOpen: boolean;
  connectionId: string;
  procedureName: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
  identityArgs?: string;
  onClose: () => void;
}

export const ExecuteProcedureModal: React.FC<ExecuteProcedureModalProps> = ({
  isOpen,
  connectionId,
  procedureName,
  schemaName,
  databaseName,
  driver = 'postgres',
  identityArgs,
  onClose,
}) => {
  const { t } = useTranslation();
  const conn = useConnectionStore((s) => s.connections.find((c) => c.id === connectionId));
  const isReadOnly = Boolean(
    conn?.readOnly || (conn as { read_only?: boolean } | undefined)?.read_only
  );

  const [parameters, setParameters] = useState<RoutineParameter[]>([]);
  const [values, setValues] = useState<Record<string, ProcedureParamInputValue>>({});
  const [loadingParams, setLoadingParams] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({ isOpen, onClose, disabled: loadingParams });

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoadingParams(true);
    setError(null);
    setParameters([]);
    setValues({});

    dbApi
      .getRoutineParameters(
        connectionId,
        schemaName ?? null,
        procedureName,
        'procedure',
        identityArgs,
        databaseName
      )
      .then((params) => {
        if (cancelled) return;
        setParameters(params);
        const initial: Record<string, ProcedureParamInputValue> = {};
        params.forEach((p, idx) => {
          const key = p.name || String(idx);
          initial[key] = {
            value: p.defaultValue ?? '',
            isNull: p.mode.toUpperCase() === 'OUT',
          };
        });
        setValues(initial);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingParams(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, connectionId, schemaName, databaseName, procedureName, identityArgs]);

  const previewSql = useMemo(
    () =>
      buildExecuteProcedureSql({
        procedureName,
        schemaName,
        databaseName,
        driver,
        parameters,
        values,
      }),
    [procedureName, schemaName, databaseName, driver, parameters, values]
  );

  if (!isOpen) return null;

  const updateParamValue = (key: string, patch: Partial<ProcedureParamInputValue>) => {
    setValues((prev) => ({
      ...prev,
      [key]: {
        value: prev[key]?.value ?? '',
        isNull: prev[key]?.isNull ?? false,
        ...patch,
      },
    }));
  };

  const handleOpenInEditor = () => {
    openQueryTab({
      connectionId,
      schemaName,
      databaseName,
      driver,
      tableName: procedureName,
      tabTitle: `CALL ${procedureName}`,
      initialQuery: previewSql,
    });
    onClose();
  };

  const handleExecute = () => {
    if (isReadOnly) return;
    openQueryTab({
      connectionId,
      schemaName,
      databaseName,
      driver,
      tableName: procedureName,
      tabTitle: `CALL ${procedureName}`,
      initialQuery: previewSql,
      autoRun: true,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in"
      data-testid="execute-procedure-modal"
    >
      <div
        ref={containerRef}
        {...dialogProps}
        aria-labelledby="execute-procedure-modal-title"
        className="w-full max-w-2xl rounded-xl border border-line bg-panel shadow-lg overflow-hidden flex flex-col max-h-[88vh] focus:outline-none"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-line bg-surface">
          <div className="flex items-center gap-2">
            <Play size={16} className="text-emerald-500" />
            <h2 id="execute-procedure-modal-title" className="text-sm font-semibold text-text">
              {t('structure.executeProcedureTitle', {
                name: procedureName,
                defaultValue: `Execute Procedure: ${procedureName}`,
              })}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="p-1 rounded-md text-muted hover:text-text"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {isReadOnly && (
            <ReadOnlyWarning
              testId="execute-procedure-readonly-warning"
              message={t(
                'transfer.targetReadOnlyError',
                'Target connection is in Read-Only mode. Write operations are disabled.'
              )}
            />
          )}

          {error && <ModalErrorBanner error={error} />}

          {loadingParams ? (
            <div className="flex items-center justify-center py-6 text-xs text-muted gap-2">
              <Loader2 size={14} className="animate-spin" />
              <span>{t('structure.loadingParameters', 'Loading parameters...')}</span>
            </div>
          ) : parameters.length === 0 ? (
            <p className="text-xs text-muted py-2">
              {t(
                'structure.noProcedureParameters',
                'This procedure takes no parameters.'
              )}
            </p>
          ) : (
            <div className="border border-line rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-surface border-b border-line text-muted">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">
                      {t('structure.paramNameCol', 'Parameter')}
                    </th>
                    <th className="text-left px-3 py-2 font-medium">
                      {t('structure.paramModeCol', 'Mode')}
                    </th>
                    <th className="text-left px-3 py-2 font-medium">
                      {t('structure.paramTypeCol', 'Type')}
                    </th>
                    <th className="text-left px-3 py-2 font-medium">
                      {t('structure.paramValueCol', 'Value')}
                    </th>
                    <th className="text-center px-2 py-2 font-medium">NULL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {parameters.map((param, idx) => {
                    const key = param.name || String(idx);
                    const entry = values[key] ?? { value: '', isNull: false };
                    const isOutOnly = param.mode.toUpperCase() === 'OUT';
                    return (
                      <tr key={`${key}-${idx}`} className="bg-panel">
                        <td className="px-3 py-2 font-mono text-text">
                          {param.name || `$${param.ordinalPosition}`}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              isOutOnly
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                : param.mode.toUpperCase() === 'INOUT'
                                ? 'bg-purple-500/15 text-purple-600 dark:text-purple-300'
                                : 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                            }`}
                          >
                            {param.mode}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-muted">{param.dataType}</td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            data-testid={`proc-param-input-${key}`}
                            value={entry.value}
                            disabled={isOutOnly || entry.isNull}
                            placeholder={
                              isOutOnly
                                ? t('structure.paramOutPlaceholder', '(output)')
                                : entry.isNull
                                ? 'NULL'
                                : t('structure.paramValuePlaceholder', 'Enter value...')
                            }
                            onChange={(e) => updateParamValue(key, { value: e.target.value })}
                            className="w-full px-2 py-1 rounded border border-line bg-surface text-text font-mono text-xs disabled:opacity-50"
                          />
                        </td>
                        <td className="px-2 py-2 text-center">
                          <input
                            type="checkbox"
                            data-testid={`proc-param-null-${key}`}
                            checked={entry.isNull}
                            disabled={isOutOnly}
                            onChange={(e) => updateParamValue(key, { isNull: e.target.checked })}
                            className="rounded border-line"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div>
            <div className="text-[11px] font-medium text-muted mb-1">
              {t('structure.sqlPreviewLabel', 'SQL Preview')}
            </div>
            <pre
              data-testid="execute-procedure-sql-preview"
              className="p-2.5 rounded border border-line bg-surface text-[11px] font-mono text-text whitespace-pre-wrap break-all max-h-40 overflow-y-auto"
            >
              {previewSql}
            </pre>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line bg-surface">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md border border-line bg-panel text-text text-xs font-medium"
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            onClick={handleOpenInEditor}
            data-testid="execute-procedure-open-editor-btn"
            className="px-3 py-1.5 rounded-md border border-line bg-panel hover:bg-surface text-text text-xs font-medium flex items-center gap-1.5"
          >
            <Code2 size={13} />
            <span>{t('structure.openInEditor', 'Open in Editor')}</span>
          </button>
          <button
            type="button"
            onClick={handleExecute}
            disabled={loadingParams || isReadOnly}
            data-testid="execute-procedure-submit-btn"
            className="px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50 flex items-center gap-1.5"
          >
            <Play size={13} />
            <span>{t('structure.executeBtn', 'Execute')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
