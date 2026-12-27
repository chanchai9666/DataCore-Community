import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, CheckCircle2, AlertCircle, Loader2, Database, PlugZap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { DriverForm, type ConnectionFormData } from './DriverForm';
import { validateConnectionForm } from '../../schemas/connectionSchema';
import { useConnectionStore } from '../../stores/connectionStore';
import { dbApi } from '../../api/db';
import { ModalErrorBanner, truncateErrorForToast } from '../common/ModalErrorBanner';
import type { ConnectionConfig, DatabaseDriver } from '../../types/db';

export interface ConnectionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  initialConnection?: ConnectionConfig | null;
  onSaved?: (connection: ConnectionConfig, autoConnect?: boolean) => void;
}

type TestStatus =
  | { type: 'idle' }
  | { type: 'testing' }
  | { type: 'success'; latency: number }
  | { type: 'error'; message: string };

function getDefaultFormData(driver: DatabaseDriver): ConnectionFormData {
  const base = {
    timeoutSeconds: '',
    autoReconnect: true,
    readOnly: false,
  };

  switch (driver) {
    case 'postgres':
      return {
        ...base,
        name: '',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: '',
        user: 'postgres',
        password: '',
        folder: '',
        sslMode: 'require',
      };
    case 'mysql':
      return {
        ...base,
        name: '',
        driver: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        database: '',
        user: 'root',
        password: '',
        folder: '',
        sslMode: 'require',
      };
    case 'mariadb':
      return {
        ...base,
        name: '',
        driver: 'mariadb',
        host: '127.0.0.1',
        port: 3306,
        database: '',
        user: 'root',
        password: '',
        folder: '',
        sslMode: 'require',
      };
    case 'sqlite':
      return {
        ...base,
        name: '',
        driver: 'sqlite',
        host: '',
        port: '',
        database: '',
        user: '',
        password: '',
        folder: '',
        sslMode: 'require',
      };
    case 'duckdb':
      return {
        ...base,
        name: '',
        driver: 'duckdb',
        host: '',
        port: '',
        database: ':memory:',
        user: '',
        password: '',
        folder: '',
        sslMode: 'require',
      };
    case 'mssql':
      return {
        ...base,
        name: '',
        driver: 'mssql',
        host: '127.0.0.1',
        port: 1433,
        database: '',
        user: 'sa',
        password: '',
        folder: '',
        sslMode: 'require',
      };
    default:
      return {
        ...base,
        name: '',
        driver: 'sqlite',
        host: '',
        port: '',
        database: '',
        user: '',
        password: '',
        folder: '',
        sslMode: 'require',
      };
  }
}

function initializeFormData(initial?: ConnectionConfig | null): ConnectionFormData {
  if (!initial) {
    return getDefaultFormData('sqlite');
  }

  const defaults = getDefaultFormData(initial.driver);

  return {
    name: initial.name || '',
    driver: initial.driver,
    host: initial.host ?? defaults.host,
    port: initial.port ?? defaults.port,
    database: initial.database || '',
    user: initial.user ?? defaults.user,
    password: '',
    folder: initial.folder || '',
    sslMode: initial.ssl_mode || initial.sslMode || (initial.driver === 'sqlite' || initial.driver === 'duckdb' ? 'prefer' : 'require'),
    timeoutSeconds: initial.timeout_seconds ?? initial.timeoutSeconds ?? '',
    autoReconnect: initial.auto_reconnect ?? initial.autoReconnect ?? true,
    readOnly: initial.read_only ?? initial.readOnly ?? false,
    compatibilityPreset: initial.compatibility_preset || initial.compatibilityPreset || 'auto',
    charset: initial.charset || 'auto',
  };
}

export const ConnectionDialog: React.FC<ConnectionDialogProps> = ({
  isOpen,
  onClose,
  initialConnection,
  onSaved,
}) => {
  const { t } = useTranslation();
  const addConnection = useConnectionStore((s) => s.addConnection);

  const [formData, setFormData] = useState<ConnectionFormData>(() =>
    initializeFormData(initialConnection)
  );
  const [errors, setErrors] = useState<Partial<Record<keyof ConnectionFormData, string>>>({});
  const [testStatus, setTestStatus] = useState<TestStatus>({ type: 'idle' });
  const [isSaving, setIsSaving] = useState(false);
  const [connectImmediately, setConnectImmediately] = useState(!initialConnection);
  const [isCheckingStoredPassword, setIsCheckingStoredPassword] = useState(false);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const testSeqRef = useRef(0);
  const connections = useConnectionStore((s) => s.connections);

  const hasDuplicateName = useMemo(() => {
    const trimmed = formData.name.trim().toLowerCase();
    if (!trimmed) return false;
    return connections.some(
      (c) => c.id !== initialConnection?.id && c.name.trim().toLowerCase() === trimmed
    );
  }, [connections, formData.name, initialConnection?.id]);

  // Reset form when dialog opens or initialConnection changes
  useEffect(() => {
    if (isOpen) {
      setFormData(initializeFormData(initialConnection));
      setErrors({});
      setTestStatus({ type: 'idle' });
      setIsSaving(false);
      setConnectImmediately(!initialConnection);

      if (initialConnection?.id) {
        setIsCheckingStoredPassword(true);
        dbApi.hasStoredPassword(initialConnection.id).then((hasStored) => {
          setFormData((prev) => ({
            ...prev,
            rememberPassword: Boolean(hasStored),
          }));
        }).catch((e) => {
          console.debug('Failed to check stored password:', e);
        }).finally(() => {
          setIsCheckingStoredPassword(false);
        });
      } else {
        setIsCheckingStoredPassword(false);
      }
    }
  }, [isOpen, initialConnection]);

  // Handle Escape key to close dialog
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleFieldChange = useCallback(
    <K extends keyof ConnectionFormData>(field: K, value: ConnectionFormData[K]) => {
      setFormData((prev) => ({ ...prev, [field]: value }));
      setErrors((prev) => {
        if (prev[field]) {
          const next = { ...prev };
          delete next[field];
          return next;
        }
        return prev;
      });
    },
    []
  );

  const handleDriverSwitch = useCallback((driver: DatabaseDriver) => {
    setFormData((prev) => {
      if (prev.driver === driver) return prev;
      const defaults = getDefaultFormData(driver);
      const isPrevLocal = prev.driver === 'sqlite' || prev.driver === 'duckdb';
      const isNextLocal = driver === 'sqlite' || driver === 'duckdb';
      return {
        ...prev,
        driver,
        host: prev.host && !isPrevLocal ? prev.host : defaults.host,
        port: defaults.port,
        user: defaults.user,
        database: isPrevLocal || isNextLocal ? defaults.database : prev.database,
        compatibilityPreset: 'auto',
        charset: 'auto',
      };
    });
    setTestStatus({ type: 'idle' });
    setErrors({});
  }, []);

  const validateForm = (isTesting: boolean = false): boolean => {
    const { success, errors: validationErrors } = validateConnectionForm(formData, isTesting);
    setErrors(validationErrors as Partial<Record<keyof ConnectionFormData, string>>);
    return success;
  };

  const buildConnectionConfig = (): ConnectionConfig => {
    const id =
      initialConnection?.id ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `conn-${Date.now()}`);

    const timeoutSeconds =
      formData.timeoutSeconds !== undefined && formData.timeoutSeconds !== ''
        ? Number(formData.timeoutSeconds)
        : undefined;

    const isLocalFileDriver = formData.driver === 'sqlite' || formData.driver === 'duckdb';

    return {
      id,
      name: formData.name.trim() || 'Test Connection',
      driver: formData.driver,
      host: !isLocalFileDriver ? formData.host.trim() : undefined,
      port: !isLocalFileDriver ? Number(formData.port) : undefined,
      database: formData.database.trim(),
      user: !isLocalFileDriver ? formData.user.trim() : undefined,
      folder: formData.folder?.trim() || undefined,
      ssl_mode: !isLocalFileDriver ? (formData.sslMode || 'require') : undefined,
      timeout_seconds: timeoutSeconds,
      auto_reconnect: formData.autoReconnect,
      read_only: formData.readOnly,
      compatibility_preset:
        !isLocalFileDriver && formData.compatibilityPreset && formData.compatibilityPreset !== 'auto'
          ? formData.compatibilityPreset
          : undefined,
      charset:
        (formData.driver === 'mysql' || formData.driver === 'mariadb') &&
        formData.charset &&
        formData.charset !== 'auto'
          ? formData.charset
          : undefined,
    };
  };

  const resolvePassword = (): string | undefined => {
    if (formData.password && formData.password.length > 0) {
      return formData.password;
    }
    return initialConnection ? undefined : '';
  };

  const handleTestConnection = async () => {
    if (!validateForm(true)) return;

    const seq = ++testSeqRef.current;
    setTestStatus({ type: 'testing' });
    const config = buildConnectionConfig();

    try {
      const password = resolvePassword();
      const latency = await dbApi.testConnection(config, password);
      if (!isOpenRef.current || seq !== testSeqRef.current) return;
      if (password) {
        await dbApi.setSessionPassword(config.id, password).catch((e) => {
          console.warn('Failed to cache session password:', e);
          toast.warning('Connection succeeded, but session password caching failed.');
        });
      }
      if (!isOpenRef.current || seq !== testSeqRef.current) return;
      setTestStatus({ type: 'success', latency });
      toast.success(`Connection successful (${latency} ms)`);
    } catch (err: unknown) {
      if (!isOpenRef.current || seq !== testSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setTestStatus({
        type: 'error',
        message: msg,
      });
      toast.error(`Connection failed: ${truncateErrorForToast(msg)}`);
    }
  };

  const handleSave = async () => {
    if (!validateForm(false)) return;

    setIsSaving(true);
    const config = buildConnectionConfig();

    try {
      const password = resolvePassword();
      const warnSessionCacheFailure = (label: string, e: unknown) => {
        console.warn(`Failed to cache ${label}:`, e);
        toast.warning(`Connection saved, but ${label} caching failed.`);
      };

      if (formData.rememberPassword === false) {
        // User chose not to remember password on disk (Local Encrypted Vault).
        await dbApi.deleteStoredPassword(config.id);
        await addConnection(config, undefined);
        if (password) {
          await dbApi
            .setSessionPassword(config.id, password)
            .catch((e) => warnSessionCacheFailure('session password', e));
        }
      } else {
        await addConnection(config, password);
        if (password) {
          await dbApi
            .setSessionPassword(config.id, password)
            .catch((e) => warnSessionCacheFailure('session password', e));
        }
      }
      toast.success(`Connection "${config.name}" saved successfully`);
      if (onSaved) {
        onSaved(config, connectImmediately);
      }
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestStatus({
        type: 'error',
        message: msg,
      });
      toast.error(`Failed to save connection: ${truncateErrorForToast(msg)}`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => { if (!open && !isSaving) onClose(); }}>
      <Dialog.Portal>
        {/* Backdrop */}
        <Dialog.Overlay
          data-testid="connection-dialog-backdrop"
          className="fixed inset-0 z-50 bg-black/50 transition-opacity"
          onClick={() => { if (!isSaving) onClose(); }}
        />

        {/* Modal Container */}
        <Dialog.Content
          aria-describedby="connection-dialog-desc"
          className="fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl bg-panel border border-line rounded-lg shadow-lg flex flex-col overflow-hidden max-h-[90vh] text-text focus:outline-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4 border-b border-line bg-panel">
            <div className="flex items-center space-x-2">
              <Database className="w-5 h-5 text-accent" />
              <Dialog.Title asChild>
                <h2 id="connection-dialog-title" className="text-base font-semibold text-text">
                  {initialConnection ? t('connection.editConnection', 'Edit Connection') : t('connection.newConnection', 'New Connection')}
                </h2>
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={isSaving}
                className="p-1 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors disabled:opacity-40"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description id="connection-dialog-desc" className="sr-only">
            Database connection settings form
          </Dialog.Description>

        {/* Driver Tabs Selector */}
        <div className="px-5 pt-4 bg-panel">
          <div
            role="tablist"
            aria-label="Driver tabs"
            className="flex space-x-1 p-1 bg-sidebar rounded-lg border border-line"
          >
            <button
              type="button"
              role="tab"
              aria-selected={formData.driver === 'sqlite'}
              onClick={() => handleDriverSwitch('sqlite')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-all ${
                formData.driver === 'sqlite'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              SQLite
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={formData.driver === 'duckdb'}
              onClick={() => handleDriverSwitch('duckdb')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-all ${
                formData.driver === 'duckdb'
                  ? 'bg-yellow-600 text-white shadow-sm'
                  : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              DuckDB
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={formData.driver === 'postgres'}
              onClick={() => handleDriverSwitch('postgres')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-all ${
                formData.driver === 'postgres'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              PostgreSQL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={formData.driver === 'mysql'}
              onClick={() => handleDriverSwitch('mysql')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-all ${
                formData.driver === 'mysql'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              MySQL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={formData.driver === 'mariadb'}
              onClick={() => handleDriverSwitch('mariadb')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-all ${
                formData.driver === 'mariadb'
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              MariaDB
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={formData.driver === 'mssql'}
              onClick={() => handleDriverSwitch('mssql')}
              className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-all ${
                formData.driver === 'mssql'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              MSSQL
            </button>
          </div>
        </div>

        {/* Body / Driver Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
          className="flex flex-col flex-1 min-h-0 overflow-hidden"
        >
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {hasDuplicateName && (
            <div
              role="status"
              data-testid="duplicate-connection-name-warning"
              className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                {t(
                  'connection.duplicateNameWarning',
                  'Another connection with this name already exists.'
                )}
              </span>
            </div>
          )}
          <DriverForm
            driver={formData.driver}
            formData={formData}
            onChange={handleFieldChange}
            errors={errors}
            disabled={isSaving}
            isEditing={Boolean(initialConnection)}
          />

          {/* Test Status Feedback Banner */}
          {testStatus.type === 'success' && (
            <div
              data-testid="connection-test-badge"
              className="mt-4 flex items-center space-x-2 px-3 py-2 rounded-md bg-emerald-950/80 border border-emerald-500/30 text-emerald-300 text-xs"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              <span className="font-medium text-emerald-300">Success ({testStatus.latency}ms)</span>
            </div>
          )}

          {testStatus.type === 'error' && (
            <ModalErrorBanner
              error={testStatus.message}
              testId="connection-test-error"
              className="mt-4"
            />
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-4 px-5 py-3 border-t border-line bg-sidebar">
          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testStatus.type === 'testing' || isSaving}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded text-xs font-medium bg-panel text-text border border-line hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50"
            >
              {testStatus.type === 'testing' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('connection.testing', 'Testing...')}</span>
                </>
              ) : (
                <>
                  <PlugZap className="w-3.5 h-3.5 text-accent" />
                  <span>{t('connection.testConnection', 'Test Connection')}</span>
                </>
              )}
            </button>
            <label className="flex items-center space-x-1.5 text-xs text-text cursor-pointer select-none">
              <input
                type="checkbox"
                aria-label="Connect immediately after saving"
                checked={connectImmediately}
                onChange={(e) => setConnectImmediately(e.target.checked)}
                className="w-3.5 h-3.5 rounded bg-panel border-line text-blue-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
              />
              <span>{t('connection.connectImmediately', 'Connect immediately after saving')}</span>
            </label>
          </div>

          <div className="flex items-center space-x-2">
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={isSaving}
                className="px-3.5 py-1.5 rounded text-xs font-medium text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-40"
              >
                {t('common.cancel', 'Cancel')}
              </button>
            </Dialog.Close>
            <button
              type="submit"
              disabled={isSaving || isCheckingStoredPassword}
              className="flex items-center space-x-1.5 px-4 py-1.5 rounded text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 transition-colors shadow-sm disabled:opacity-50"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('connection.saving', 'Saving...')}</span>
                </>
              ) : (
                <span>{t('common.save', 'Save')}</span>
              )}
            </button>
          </div>
        </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
);
};
