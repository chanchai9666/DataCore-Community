import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Database, X, Loader2, Code2 } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { buildCreateDatabaseSql, isMysqlLikeDriver } from '../../api/queryBuilder';
import { createDatabaseSchema } from '../../schemas/databaseSchema';
import { ModalErrorBanner } from '../common/ModalErrorBanner';
import { AppSelect } from '../common/AppSelect';
import { useModalA11y } from '../common/AppModal';

export interface CreateDatabaseModalProps {
  isOpen: boolean;
  connectionId: string;
  connectionName?: string;
  driver?: string;
  onClose: () => void;
  onSuccess?: (databaseName: string) => void;
}

const MYSQL_CHARSETS = ['', 'utf8mb4', 'utf8mb3', 'latin1', 'ascii'];
const MYSQL_COLLATIONS = [
  '',
  'utf8mb4_unicode_ci',
  'utf8mb4_general_ci',
  'utf8mb4_0900_ai_ci',
  'utf8mb3_general_ci',
  'latin1_swedish_ci',
];
const PG_ENCODINGS = ['', 'UTF8', 'SQL_ASCII', 'LATIN1'];

export const CreateDatabaseModal: React.FC<CreateDatabaseModalProps> = ({
  isOpen,
  connectionId,
  driver,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const isMysql = isMysqlLikeDriver(driver);
  const isPostgres = (driver || '').toLowerCase().includes('postgres');

  const [databaseName, setDatabaseName] = useState('');
  const [ifNotExists, setIfNotExists] = useState(true);
  const [charset, setCharset] = useState(isMysql ? 'utf8mb4' : '');
  const [collation, setCollation] = useState(isMysql ? 'utf8mb4_unicode_ci' : '');
  const [encoding, setEncoding] = useState(isPostgres ? 'UTF8' : '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({ isOpen, onClose, disabled: loading });

  useEffect(() => {
    if (isOpen) {
      setDatabaseName('');
      setIfNotExists(isMysql);
      setCharset(isMysql ? 'utf8mb4' : '');
      setCollation(isMysql ? 'utf8mb4_unicode_ci' : '');
      setEncoding(isPostgres ? 'UTF8' : '');
      setError(null);
      setLoading(false);
    }
  }, [isOpen, isMysql, isPostgres]);

  if (!isOpen) return null;

  const trimmed = databaseName.trim();
  const previewSql = trimmed
    ? buildCreateDatabaseSql({
        databaseName: trimmed,
        driver,
        ifNotExists: isMysql ? ifNotExists : false,
        charset: isMysql ? charset : undefined,
        collation: isMysql ? collation : undefined,
        encoding: isPostgres ? encoding : undefined,
      })
    : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = createDatabaseSchema.safeParse({
      databaseName,
      ifNotExists,
      charset,
      collation,
      encoding,
    });
    if (!validation.success) {
      setError(validation.error.issues[0]?.message || t('structure.provideDatabaseName', 'Please provide a valid database name.'));
      return;
    }

    setLoading(true);
    setError(null);

    try {
      await dbApi.executeDirectQuery(connectionId, previewSql);
      toast.success(
        t('structure.databaseCreatedSuccess', 'Database "{{name}}" created successfully', {
          name: trimmed,
        })
      );
      if (onSuccess) onSuccess(trimmed);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.failedToCreateDatabase', 'Failed to create database: {{error}}', {
          error: msg,
        })
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      ref={containerRef}
      {...dialogProps}
      aria-labelledby="create-database-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150"
    >
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden text-zinc-900 dark:text-zinc-100">
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
          <div className="flex items-center space-x-2">
            <Database className="w-4 h-4 text-emerald-500" />
            <h2 id="create-database-modal-title" className="text-sm font-semibold text-zinc-900 dark:text-white">
              {t('structure.createDatabaseTitle', 'Create New Database')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            aria-label={t('common.close', 'Close dialog')}
            className="text-zinc-400 hover:text-zinc-600 dark:hover:text-white p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
            <ModalErrorBanner error={error} />

          <div>
            <label htmlFor="new-database-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('structure.databaseName', 'Database Name')}
            </label>
            <input
              id="new-database-name"
              data-testid="new-database-name-input"
              type="text"
              value={databaseName}
              onChange={(e) => {
                setDatabaseName(e.target.value);
                if (error) setError(null);
              }}
              placeholder={t('structure.databaseNamePlaceholder', 'e.g. analytics_prod')}
              autoFocus
              disabled={loading}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
            />
          </div>

          {isMysql && (
            <>
              <label className="flex items-center space-x-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="create-db-if-not-exists"
                  checked={ifNotExists}
                  onChange={(e) => setIfNotExists(e.target.checked)}
                  disabled={loading}
                  className="rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                />
                <span>{t('structure.ifNotExists', 'IF NOT EXISTS')}</span>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="db-charset" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    {t('structure.charset', 'Character Set')}
                  </label>
                  <AppSelect
                    id="db-charset"
                    data-testid="db-charset-select"
                    size="sm"
                    value={charset}
                    onChange={setCharset}
                    disabled={loading}
                    searchable
                    className="w-full font-mono"
                    optionClassName="font-mono"
                    options={MYSQL_CHARSETS.map((c) => ({
                      value: c,
                      label: c || t('structure.serverDefault', 'Server Default'),
                    }))}
                  />
                </div>

                <div>
                  <label htmlFor="db-collation" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    {t('structure.collation', 'Collation')}
                  </label>
                  <AppSelect
                    id="db-collation"
                    data-testid="db-collation-select"
                    size="sm"
                    value={collation}
                    onChange={setCollation}
                    disabled={loading}
                    searchable
                    className="w-full font-mono"
                    optionClassName="font-mono"
                    options={MYSQL_COLLATIONS.map((c) => ({
                      value: c,
                      label: c || t('structure.serverDefault', 'Server Default'),
                    }))}
                  />
                </div>
              </div>
            </>
          )}

          {isPostgres && (
            <div>
              <label htmlFor="db-encoding" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('structure.encoding', 'Encoding')}
              </label>
              <AppSelect
                id="db-encoding"
                data-testid="db-encoding-select"
                size="sm"
                value={encoding}
                onChange={setEncoding}
                disabled={loading}
                className="w-full font-mono"
                optionClassName="font-mono"
                options={PG_ENCODINGS.map((enc) => ({
                  value: enc,
                  label: enc || t('structure.serverDefault', 'Server Default'),
                }))}
              />
            </div>
          )}

          {previewSql && (
            <div className="space-y-1">
              <div className="flex items-center space-x-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                <Code2 className="w-3.5 h-3.5" />
                <span>{t('structure.sqlPreview', 'SQL Preview')}</span>
              </div>
              <pre
                data-testid="create-database-sql-preview"
                className="p-2.5 bg-zinc-950 text-emerald-400 rounded text-[11px] font-mono overflow-x-auto border border-zinc-800 whitespace-pre-wrap break-all"
              >
                {previewSql}
              </pre>
            </div>
          )}

          </div>

          <div className="shrink-0 flex items-center justify-end space-x-2 px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded transition-colors"
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="submit"
              data-testid="confirm-create-database-btn"
              disabled={loading || !trimmed}
              className="px-4 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center space-x-1.5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{t('structure.createDatabaseButton', 'Create Database')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
