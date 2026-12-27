import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, X, Loader2, Code2, Terminal } from 'lucide-react';
import { toast } from 'sonner';
import { qualifyTable } from '../../api/queryBuilder';
import { dbApi } from '../../api/db';
import { openQueryTab } from '../sidebar/tabHelpers';
import { useModalA11y } from '../common/AppModal';
import { ModalErrorBanner, truncateErrorForToast } from '../common/ModalErrorBanner';

export interface CreateViewModalProps {
  isOpen: boolean;
  connectionId: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
  onClose: () => void;
  onSuccess?: (viewName: string) => void;
}

function qualifyName(name: string, schemaName?: string, driver = 'postgres'): string {
  return qualifyTable(name.trim(), schemaName?.trim(), driver);
}

export function buildCreateViewSql(params: {
  viewName: string;
  schemaName?: string;
  driver?: string;
  selectSql: string;
  orReplace?: boolean;
  ifNotExists?: boolean;
  materialized?: boolean;
}): string {
  const {
    viewName,
    schemaName,
    driver = 'postgres',
    selectSql,
    orReplace = false,
    ifNotExists = false,
    materialized = false,
  } = params;
  const d = driver.toLowerCase();
  const qualified = qualifyName(viewName, schemaName, d);
  const body = selectSql.trim().replace(/;+$/, '');

  if (d.includes('mssql')) {
    const createKw = orReplace ? 'CREATE OR ALTER VIEW' : 'CREATE VIEW';
    return `${createKw} ${qualified}\nAS\n${body};`;
  }

  if (d.includes('mysql') || d.includes('mariadb')) {
    const createKw = orReplace ? 'CREATE OR REPLACE VIEW' : 'CREATE VIEW';
    return `${createKw} ${qualified}\nAS\n${body};`;
  }

  if (d.includes('sqlite')) {
    const ine = ifNotExists ? 'IF NOT EXISTS ' : '';
    return `CREATE VIEW ${ine}${qualified}\nAS\n${body};`;
  }

  // PostgreSQL / DuckDB
  const isPg = d.includes('postgres');
  const isDuck = d.includes('duckdb');
  const mat = materialized && (isPg || isDuck) ? 'MATERIALIZED ' : '';
  const replace = orReplace && !mat ? 'OR REPLACE ' : '';
  const ine = ifNotExists && (isPg || isDuck) && !replace ? 'IF NOT EXISTS ' : '';
  return `CREATE ${replace}${mat}VIEW ${ine}${qualified}\nAS\n${body};`;
}

export function buildDropViewSql(params: {
  viewName: string;
  schemaName?: string;
  driver?: string;
  materialized?: boolean;
  cascade?: boolean;
}): string {
  const { viewName, schemaName, driver = 'postgres', materialized = false, cascade = false } = params;
  const d = driver.toLowerCase();
  const qualified = qualifyName(viewName, schemaName, d);
  const mat = materialized && (d.includes('postgres') || d.includes('duckdb')) ? 'MATERIALIZED ' : '';
  const casc = cascade && d.includes('postgres') ? ' CASCADE' : '';
  return `DROP ${mat}VIEW IF EXISTS ${qualified}${casc};`;
}

export const CreateViewModal: React.FC<CreateViewModalProps> = ({
  isOpen,
  connectionId,
  schemaName,
  databaseName,
  driver = 'postgres',
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const d = driver.toLowerCase();
  const isPostgres = d.includes('postgres');
  const isDuckdb = d.includes('duckdb');
  const isMssql = d.includes('mssql');
  const isSqlite = d.includes('sqlite');
  const supportsOrReplace = isPostgres || d.includes('mysql') || d.includes('mariadb') || isDuckdb || isMssql;
  const supportsIfNotExists = isPostgres || isSqlite || isDuckdb;
  const supportsMaterialized = isPostgres || isDuckdb;

  const [viewName, setViewName] = useState('');
  const [selectSql, setSelectSql] = useState('SELECT * FROM ');
  const [orReplace, setOrReplace] = useState(false);
  const [ifNotExists, setIfNotExists] = useState(false);
  const [materialized, setMaterialized] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({ isOpen, onClose, disabled: loading });

  useEffect(() => {
    if (isOpen) {
      setViewName('');
      setSelectSql('SELECT * FROM ');
      setOrReplace(false);
      setIfNotExists(false);
      setMaterialized(false);
      setError(null);
      setLoading(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const trimmedName = viewName.trim();
  const trimmedSql = selectSql.trim();
  const previewSql =
    trimmedName && trimmedSql
      ? buildCreateViewSql({
          viewName: trimmedName,
          schemaName: schemaName || databaseName,
          driver,
          selectSql: trimmedSql,
          orReplace: supportsOrReplace ? orReplace : false,
          ifNotExists: supportsIfNotExists ? ifNotExists : false,
          materialized: supportsMaterialized ? materialized : false,
        })
      : '';

  const handleOpenInEditor = () => {
    const sqlToOpen =
      previewSql ||
      `CREATE VIEW ${qualifyName(trimmedName || 'new_view', schemaName || databaseName, d)}\nAS\n${trimmedSql || 'SELECT 1'};`;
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
    if (!trimmedName) {
      setError(t('structure.viewNameRequired', 'View name is required.'));
      return;
    }
    if (!trimmedSql) {
      setError(t('structure.viewSelectRequired', 'SELECT query is required.'));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await dbApi.executeDirectQuery(connectionId, previewSql, databaseName);
      toast.success(
        t('structure.viewCreatedSuccess', {
          name: trimmedName,
          defaultValue: `View "${trimmedName}" created successfully`,
        })
      );
      onSuccess?.(trimmedName);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.viewCreateFailed', {
          error: truncateErrorForToast(msg),
          defaultValue: `Failed to create view: ${truncateErrorForToast(msg)}`,
        })
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in"
      data-testid="create-view-modal"
    >
      <div
        ref={containerRef}
        {...dialogProps}
        aria-labelledby="create-view-modal-title"
        className="w-full max-w-xl rounded-xl border border-line bg-panel shadow-lg overflow-hidden flex flex-col max-h-[90vh] focus:outline-none"
      >
        <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-line bg-surface">
          <div className="flex items-center gap-2">
            <Eye size={16} className="text-sky-500" />
            <h2 id="create-view-modal-title" className="text-sm font-semibold text-text">
              {t('structure.createViewTitle', 'Create View')}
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

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5 overflow-y-auto">
          <div>
            <label htmlFor="create-view-name" className="block text-xs font-medium text-text mb-1">
              {t('structure.viewNameLabel', 'View Name')}
            </label>
            <input
              id="create-view-name"
              data-testid="create-view-name-input"
              type="text"
              value={viewName}
              onChange={(e) => {
                setViewName(e.target.value);
                setError(null);
              }}
              placeholder="e.g. v_active_users"
              className="w-full px-3 py-1.5 rounded-md bg-[var(--bg-input)] border border-line focus:border-accent text-text text-xs font-mono focus:outline-none"
              autoFocus
            />
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-text">
            {supportsOrReplace && (
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={orReplace}
                  onChange={(e) => {
                    setOrReplace(e.target.checked);
                    if (e.target.checked) setIfNotExists(false);
                  }}
                  className="rounded border-line text-accent focus:ring-0"
                />
                <span>{isMssql ? 'OR ALTER' : 'OR REPLACE'}</span>
              </label>
            )}
            {supportsIfNotExists && (
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={ifNotExists}
                  onChange={(e) => {
                    setIfNotExists(e.target.checked);
                    if (e.target.checked) setOrReplace(false);
                  }}
                  className="rounded border-line text-accent focus:ring-0"
                />
                <span>IF NOT EXISTS</span>
              </label>
            )}
            {supportsMaterialized && (
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={materialized}
                  onChange={(e) => setMaterialized(e.target.checked)}
                  className="rounded border-line text-accent focus:ring-0"
                />
                <span>MATERIALIZED VIEW</span>
              </label>
            )}
          </div>

          <div>
            <label htmlFor="create-view-select" className="block text-xs font-medium text-text mb-1">
              {t('structure.viewSelectLabel', 'SELECT Query Definition')}
            </label>
            <textarea
              id="create-view-select"
              data-testid="create-view-select-input"
              rows={5}
              value={selectSql}
              onChange={(e) => {
                setSelectSql(e.target.value);
                setError(null);
              }}
              placeholder="SELECT id, email FROM users WHERE active = 1"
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
                disabled={loading || !trimmedName || !trimmedSql}
                data-testid="create-view-submit-btn"
                className="px-3.5 py-1.5 rounded-md bg-accent text-accent-fg text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center gap-1.5"
              >
                {loading && <Loader2 size={13} className="animate-spin" />}
                <span>{t('structure.createViewBtn', 'Create View')}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
