import React, { useMemo, useState } from 'react';
import { Plus, Trash2, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { dbApi } from '../../../api/db';
import { quoteIdentifier as quoteIdent, type TableTriggerDef } from '../../../api/queryBuilder';
import { AppSelect } from '../../common/AppSelect';
import { ModalErrorBanner } from '../../common/ModalErrorBanner';
import { showConfirmDialog } from '../../../utils/dialog';

export interface TriggersTabProps {
  tabId: string;
  tableName: string;
  schemaName?: string;
  driver: string;
  isDark: boolean;
  triggers: TableTriggerDef[];
  filterText: string;
  loadStructure: () => Promise<void>;
  showStatus: (type: 'success' | 'error', message: string) => void;
  onStructureChanged?: () => void;
  isAddModalOpen: boolean;
  onCloseAddModal: () => void;
  onOpenAddModal: () => void;
}

export function isTriggerSupportedForDriver(driver?: string): boolean {
  return !(driver || '').toLowerCase().includes('duckdb');
}

export function buildCreateTriggerSql(params: {
  triggerName: string;
  tableName: string;
  schemaName?: string;
  driver: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  bodySql: string;
}): string {
  const { triggerName, tableName, schemaName, driver, timing, event, bodySql } = params;
  const d = driver.toLowerCase();
  const qTrigger = quoteIdent(triggerName.trim(), d);
  const qTable =
    schemaName && schemaName.trim() && !d.includes('sqlite')
      ? `${quoteIdent(schemaName.trim(), d)}.${quoteIdent(tableName, d)}`
      : quoteIdent(tableName, d);
  const trimmedBody = bodySql.trim().replace(/;+$/, '');

  if (d.includes('postgres')) {
    const execClause = /^EXECUTE\s+(FUNCTION|PROCEDURE)\b/i.test(trimmedBody)
      ? trimmedBody
      : `EXECUTE FUNCTION ${trimmedBody}`;
    return `CREATE TRIGGER ${qTrigger}\n${timing} ${event} ON ${qTable}\nFOR EACH ROW\n${execClause};`;
  }

  if (d.includes('mssql')) {
    const mssqlTrigger =
      schemaName && schemaName.trim()
        ? `${quoteIdent(schemaName.trim(), d)}.${qTrigger}`
        : qTrigger;
    const mssqlTiming = timing === 'BEFORE' ? 'AFTER' : timing;
    return `CREATE TRIGGER ${mssqlTrigger}\nON ${qTable}\n${mssqlTiming} ${event}\nAS\nBEGIN\n  SET NOCOUNT ON;\n  ${trimmedBody};\nEND;`;
  }

  return `CREATE TRIGGER ${qTrigger}\n${timing} ${event} ON ${qTable}\nFOR EACH ROW\nBEGIN\n  ${trimmedBody};\nEND;`;
}

export function buildDropTriggerSql(params: {
  triggerName: string;
  tableName?: string;
  schemaName?: string;
  driver: string;
}): string {
  const { triggerName, tableName, schemaName, driver } = params;
  const d = driver.toLowerCase();
  const qTrigger = quoteIdent(triggerName, d);
  if (d.includes('postgres') && tableName) {
    const qTable = schemaName
      ? `${quoteIdent(schemaName, d)}.${quoteIdent(tableName, d)}`
      : quoteIdent(tableName, d);
    return `DROP TRIGGER IF EXISTS ${qTrigger} ON ${qTable};`;
  }
  if ((d.includes('mssql') || d.includes('mysql') || d.includes('mariadb')) && schemaName) {
    return `DROP TRIGGER IF EXISTS ${quoteIdent(schemaName, d)}.${qTrigger};`;
  }
  return `DROP TRIGGER IF EXISTS ${qTrigger};`;
}

export const TriggersTab: React.FC<TriggersTabProps> = ({
  tabId,
  tableName,
  schemaName,
  driver,
  triggers,
  filterText,
  loadStructure,
  showStatus,
  onStructureChanged,
  isAddModalOpen,
  onCloseAddModal,
  onOpenAddModal,
}) => {
  const { t } = useTranslation();
  const [triggerName, setTriggerName] = useState(`trg_${tableName}_audit`);
  const [timing, setTiming] = useState<'BEFORE' | 'AFTER' | 'INSTEAD OF'>('AFTER');
  const [event, setEvent] = useState<'INSERT' | 'UPDATE' | 'DELETE'>('INSERT');
  const [bodySql, setBodySql] = useState('-- e.g. INSERT INTO audit_log(action) VALUES (\'insert\')');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredTriggers = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return triggers;
    return triggers.filter(
      (trg) =>
        trg.name.toLowerCase().includes(q) || trg.sql.toLowerCase().includes(q)
    );
  }, [triggers, filterText]);

  const previewSql = useMemo(
    () =>
      buildCreateTriggerSql({
        triggerName: triggerName || `trg_${tableName}`,
        tableName,
        schemaName,
        driver,
        timing,
        event,
        bodySql: bodySql || 'SELECT 1',
      }),
    [triggerName, tableName, schemaName, driver, timing, event, bodySql]
  );

  const handleCreateTrigger = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!triggerName.trim() || !bodySql.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await dbApi.executeQuery(tabId, previewSql);
      showStatus('success', `Trigger "${triggerName.trim()}" created`);
      onCloseAddModal();
      await loadStructure();
      onStructureChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDropTrigger = async (trgName: string) => {
    const ok = await showConfirmDialog(
      t('structure.dropTriggerConfirm', 'Drop trigger "{{name}}"?', { name: trgName }),
      { title: t('structure.dropTriggerTitle', 'Drop Trigger'), kind: 'warning' }
    );
    if (!ok) return;
    try {
      const sql = buildDropTriggerSql({ triggerName: trgName, tableName, schemaName, driver });
      await dbApi.executeQuery(tabId, sql);
      showStatus('success', `Trigger "${trgName}" dropped`);
      await loadStructure();
      onStructureChanged?.();
    } catch (err: unknown) {
      showStatus('error', err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div data-testid="triggers-tab" className="space-y-4">
      {error && <ModalErrorBanner error={error} onDismiss={() => setError(null)} />}

      {isAddModalOpen && (
        <form
          data-testid="create-trigger-form"
          onSubmit={(e) => void handleCreateTrigger(e)}
          className="p-4 rounded-xl border border-line bg-panel space-y-3 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-text flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-500" />
              <span>{t('structure.createTrigger', 'Create Trigger')}</span>
            </span>
            <button
              type="button"
              onClick={onCloseAddModal}
              className="text-muted hover:text-text"
            >
              {t('common.cancel', 'Cancel')}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-muted mb-1">Trigger Name</label>
              <input
                type="text"
                data-testid="trigger-name-input"
                value={triggerName}
                onChange={(e) => setTriggerName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-line bg-sidebar text-text font-mono text-xs"
                required
              />
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">Timing</label>
              <AppSelect
                size="sm"
                aria-label="Trigger Timing"
                value={timing}
                onChange={(v) => setTiming(v as 'BEFORE' | 'AFTER' | 'INSTEAD OF')}
                options={[
                  { value: 'BEFORE', label: 'BEFORE' },
                  { value: 'AFTER', label: 'AFTER' },
                  { value: 'INSTEAD OF', label: 'INSTEAD OF' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">Event</label>
              <AppSelect
                size="sm"
                aria-label="Trigger Event"
                value={event}
                onChange={(v) => setEvent(v as 'INSERT' | 'UPDATE' | 'DELETE')}
                options={[
                  { value: 'INSERT', label: 'INSERT' },
                  { value: 'UPDATE', label: 'UPDATE' },
                  { value: 'DELETE', label: 'DELETE' },
                ]}
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-muted mb-1">Trigger Body SQL</label>
            <textarea
              rows={3}
              data-testid="trigger-body-input"
              value={bodySql}
              onChange={(e) => setBodySql(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-line bg-sidebar text-text font-mono text-xs"
              required
            />
          </div>

          <pre className="p-2.5 rounded border border-line bg-sidebar text-[11px] font-mono text-muted overflow-x-auto whitespace-pre">
            {previewSql}
          </pre>

          <div className="flex justify-end gap-2">
            <button
              type="submit"
              data-testid="trigger-submit-btn"
              disabled={submitting}
              className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50"
            >
              {submitting ? 'Creating...' : 'Create Trigger'}
            </button>
          </div>
        </form>
      )}

      {filteredTriggers.length === 0 ? (
        <div
          data-testid="triggers-empty-state"
          className="text-center py-10 rounded-xl border border-dashed border-line bg-panel/40 text-xs text-muted space-y-2"
        >
          <Zap className="w-6 h-6 mx-auto opacity-40 text-amber-500" />
          <p>{t('structure.noTriggers', 'No triggers defined on this table.')}</p>
          <button
            type="button"
            data-testid="triggers-empty-add-btn"
            onClick={onOpenAddModal}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('structure.addTrigger', 'Add Trigger')}</span>
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredTriggers.map((trg) => (
            <div
              key={trg.name}
              data-testid={`trigger-card-${trg.name}`}
              className="rounded-xl border border-line bg-panel p-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-xs text-text">
                  <Zap className="w-3.5 h-3.5 text-amber-500" />
                  <span className="font-mono">{trg.name}</span>
                </div>
                <button
                  type="button"
                  data-testid={`drop-trigger-btn-${trg.name}`}
                  onClick={() => void handleDropTrigger(trg.name)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-red-600 dark:text-red-400 hover:bg-red-500/10"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Drop</span>
                </button>
              </div>
              <pre className="p-2 rounded border border-line bg-sidebar text-[11px] font-mono text-muted overflow-x-auto whitespace-pre-wrap">
                {trg.sql}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
