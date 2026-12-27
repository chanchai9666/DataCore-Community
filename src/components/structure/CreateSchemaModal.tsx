import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderPlus, X, Loader2, Code2 } from 'lucide-react';
import { toast } from 'sonner';
import { dbApi } from '../../api/db';
import { buildCreateSchemaSql } from '../../api/queryBuilder';
import { createSchemaFormSchema } from '../../schemas/databaseSchema';
import { ModalErrorBanner } from '../common/ModalErrorBanner';
import { useModalA11y } from '../common/AppModal';

export interface CreateSchemaModalProps {
  isOpen: boolean;
  connectionId: string;
  connectionName?: string;
  driver?: string;
  onClose: () => void;
  onSuccess?: (schemaName: string) => void;
}

export const CreateSchemaModal: React.FC<CreateSchemaModalProps> = ({
  isOpen,
  connectionId,
  driver,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const isPostgres = (driver || '').toLowerCase().includes('postgres');

  const [schemaName, setSchemaName] = useState('');
  const [ifNotExists, setIfNotExists] = useState(true);
  const [authorization, setAuthorization] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerRef, dialogProps } = useModalA11y({ isOpen, onClose, disabled: loading });

  useEffect(() => {
    if (isOpen) {
      setSchemaName('');
      setIfNotExists(isPostgres);
      setAuthorization('');
      setError(null);
      setLoading(false);
    }
  }, [isOpen, isPostgres]);

  if (!isOpen) return null;

  const trimmed = schemaName.trim();
  const previewSql = trimmed
    ? buildCreateSchemaSql({
        schemaName: trimmed,
        driver,
        ifNotExists: isPostgres ? ifNotExists : false,
        authorization: isPostgres ? authorization : undefined,
      })
    : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = createSchemaFormSchema.safeParse({
      schemaName,
      ifNotExists,
      authorization,
    });
    if (!validation.success) {
      setError(validation.error.issues[0]?.message || t('structure.provideSchemaName', 'Please provide a valid schema name.'));
      return;
    }

    setLoading(true);
    setError(null);

    try {
      await dbApi.executeDirectQuery(connectionId, previewSql);
      toast.success(
        t('structure.schemaCreatedSuccess', 'Schema "{{name}}" created successfully', {
          name: trimmed,
        })
      );
      if (onSuccess) onSuccess(trimmed);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(
        t('structure.failedToCreateSchema', 'Failed to create schema: {{error}}', {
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
      aria-labelledby="create-schema-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150"
    >
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden text-zinc-900 dark:text-zinc-100">
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60">
          <div className="flex items-center space-x-2">
            <FolderPlus className="w-4 h-4 text-blue-500" />
            <h2 id="create-schema-modal-title" className="text-sm font-semibold text-zinc-900 dark:text-white">
              {t('structure.createSchemaTitle', 'Create New Schema')}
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
            <label htmlFor="new-schema-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('structure.schemaName', 'Schema Name')}
            </label>
            <input
              id="new-schema-name"
              data-testid="new-schema-name-input"
              type="text"
              value={schemaName}
              onChange={(e) => {
                setSchemaName(e.target.value);
                if (error) setError(null);
              }}
              placeholder={t('structure.schemaNamePlaceholder', 'e.g. billing')}
              autoFocus
              disabled={loading}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
            />
          </div>

          {isPostgres && (
            <>
              <label className="flex items-center space-x-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="create-schema-if-not-exists"
                  checked={ifNotExists}
                  onChange={(e) => setIfNotExists(e.target.checked)}
                  disabled={loading}
                  className="rounded border-zinc-300 dark:border-zinc-700 text-blue-600 focus:ring-blue-500"
                />
                <span>{t('structure.ifNotExists', 'IF NOT EXISTS')}</span>
              </label>

              <div>
                <label htmlFor="schema-authorization" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  {t('structure.schemaAuthorization', 'Owner / Authorization (optional)')}
                </label>
                <input
                  id="schema-authorization"
                  data-testid="schema-authorization-input"
                  type="text"
                  value={authorization}
                  onChange={(e) => setAuthorization(e.target.value)}
                  placeholder="postgres"
                  disabled={loading}
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                />
              </div>
            </>
          )}

          {previewSql && (
            <div className="space-y-1">
              <div className="flex items-center space-x-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                <Code2 className="w-3.5 h-3.5" />
                <span>{t('structure.sqlPreview', 'SQL Preview')}</span>
              </div>
              <pre
                data-testid="create-schema-sql-preview"
                className="p-2.5 bg-zinc-950 text-blue-400 rounded text-[11px] font-mono overflow-x-auto border border-zinc-800 whitespace-pre-wrap break-all"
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
              data-testid="confirm-create-schema-btn"
              disabled={loading || !trimmed}
              className="px-4 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded flex items-center space-x-1.5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{t('structure.createSchemaButton', 'Create Schema')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
