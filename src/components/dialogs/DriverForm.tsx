import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppSelect } from '../common/AppSelect';
import { Eye, EyeOff, ShieldCheck, FolderOpen, Sliders } from 'lucide-react';
import type { DatabaseDriver } from '../../types/db';
import { pickSqliteDatabaseFile } from '../../utils/dialog';

export interface ConnectionFormData {
  name: string;
  driver: DatabaseDriver;
  host: string;
  port: number | string;
  database: string;
  user: string;
  password?: string;
  rememberPassword?: boolean;
  folder?: string;
  readOnly?: boolean;
  sslMode?: string;
  // Advanced
  timeoutSeconds?: number | string;
  autoReconnect?: boolean;
  compatibilityPreset?: string;
  charset?: string;
}

export interface DriverFormProps {
  driver: DatabaseDriver;
  formData: ConnectionFormData;
  onChange: <K extends keyof ConnectionFormData>(field: K, value: ConnectionFormData[K]) => void;
  errors?: Partial<Record<keyof ConnectionFormData, string>>;
  disabled?: boolean;
  isEditing?: boolean;
}

export const DriverForm: React.FC<DriverFormProps> = ({
  driver,
  formData,
  onChange,
  errors = {},
  disabled = false,
  isEditing = false,
}) => {
  const { t } = useTranslation();
  const [showPassword, setShowPassword] = useState(false);
  const [subTab, setSubTab] = useState<'general' | 'advanced'>('general');

  const handleBrowseFile = async () => {
    const selected = await pickSqliteDatabaseFile();
    if (selected) {
      onChange('database', selected);
      // Auto-suggest connection name if currently empty
      if (!formData.name.trim()) {
        const fileName = selected.split(/[/\\]/).pop() || '';
        if (fileName) {
          onChange('name', fileName);
        }
      }
    }
  };

  return (
    <div className="space-y-4 text-sm text-text">
      {/* General Settings: Connection Name & Folder */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="conn-name" className="block text-xs font-medium text-text mb-1">
            {t('connection.connectionName', 'Connection Name')} <span className="text-danger">*</span>
          </label>
          <input
            id="conn-name"
            type="text"
            value={formData.name}
            onChange={(e) => onChange('name', e.target.value)}
            disabled={disabled}
            placeholder={t('connection.connectionNamePlaceholder', 'e.g. Production Database')}
            className={`w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border ${
              errors.name ? 'border-danger' : 'border-border focus:border-accent'
            } text-text placeholder:text-muted focus:outline-none transition-colors text-xs`}
          />
          {errors.name && <p className="mt-1 text-xs text-danger">{errors.name}</p>}
        </div>

        <div>
          <label htmlFor="conn-folder" className="block text-xs font-medium text-text mb-1">
            {t('connection.folder', 'Folder (Optional)')}
          </label>
          <input
            id="conn-folder"
            type="text"
            value={formData.folder || ''}
            onChange={(e) => onChange('folder', e.target.value)}
            disabled={disabled}
            placeholder={t('connection.folderPlaceholder', 'e.g. Production, Analytics')}
            className="w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border border-border focus:border-accent text-text placeholder:text-muted focus:outline-none transition-colors text-xs"
          />
        </div>
      </div>

      {/* Read-Only Settings */}
      <div className="pt-1">
        <label className="flex items-start gap-2.5 cursor-pointer select-none">
          <input
            id="conn-readonly"
            type="checkbox"
            aria-label="Read-Only Mode"
            checked={formData.readOnly ?? false}
            onChange={(e) => onChange('readOnly', e.target.checked)}
            disabled={disabled}
            className="mt-0.5 rounded bg-[var(--bg-input)] border-border text-blue-600 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 w-3.5 h-3.5 shrink-0"
          />
          <div className="leading-tight">
            <div className="text-xs text-text font-medium">{t('connection.readOnlyMode', 'Read-Only Mode')}</div>
            <div className="text-[11px] text-muted mt-0.5">{t('connection.readOnlyDesc', 'Enforce read-only queries')}</div>
          </div>
        </label>
      </div>

      {driver !== 'sqlite' && driver !== 'duckdb' && (
        <div role="tablist" className="flex border-b border-line text-xs gap-4 pt-1">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'general'}
            onClick={() => setSubTab('general')}
            className={`pb-2 font-medium flex items-center gap-1.5 transition-colors border-b-2 ${
              subTab === 'general'
                ? 'text-accent border-accent'
                : 'text-muted border-transparent hover:text-text'
            }`}
          >
            <span>{t('connection.generalTab', 'General')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'advanced'}
            onClick={() => setSubTab('advanced')}
            className={`pb-2 font-medium flex items-center gap-1.5 transition-colors border-b-2 ${
              subTab === 'advanced'
                ? 'text-accent border-accent'
                : 'text-muted border-transparent hover:text-text'
            }`}
          >
            <Sliders size={13} />
            <span>{t('connection.advancedTab', 'Advanced')}</span>
          </button>
        </div>
      )}

      <div className="pt-1">
        {/* SQLite / DuckDB Driver Form */}
        {(driver === 'sqlite' || driver === 'duckdb') && (
          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="conn-database" className="block text-xs font-medium text-text">
                {driver === 'duckdb' ? t('connection.duckdbPathLabel', 'DuckDB File / Memory / Parquet') : t('connection.databasePathLabel', 'Database Path')} <span className="text-danger">*</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="conn-database"
                  type="text"
                  value={formData.database}
                  onChange={(e) => onChange('database', e.target.value)}
                  disabled={disabled}
                  placeholder={driver === 'duckdb' ? ':memory: or path to .duckdb / .parquet / .csv file' : ':memory: or select a .db/.sqlite file'}
                  className={`flex-1 px-3 py-1.5 rounded bg-[var(--bg-input)] border ${
                    errors.database ? 'border-danger' : 'border-border focus:border-accent'
                  } text-text placeholder:text-muted focus:outline-none transition-colors text-xs font-mono`}
                />
                <button
                  type="button"
                  onClick={handleBrowseFile}
                  disabled={disabled}
                  title={driver === 'duckdb' ? 'Browse database file or dataset from disk' : 'Browse SQLite file from disk'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                >
                  <FolderOpen size={14} />
                  <span>{t('connection.browse', 'Browse...')}</span>
                </button>
              </div>
              {errors.database ? (
                <p className="mt-1 text-xs text-danger">{errors.database}</p>
              ) : (
                <p className="mt-1 text-xs text-muted flex items-center gap-1">
                  <span>{t('connection.clickBrowseOrMemory', 'Click Browse or use in-memory mode')}</span>
                  <button
                    type="button"
                    onClick={() => onChange('database', ':memory:')}
                    className="text-accent hover:underline font-mono inline"
                  >
                    :memory:
                  </button>
                </p>
              )}
            </div>

            <div className="border-t border-line pt-3">
              <label className="flex items-center space-x-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={formData.autoReconnect ?? true}
                  onChange={(e) => onChange('autoReconnect', e.target.checked)}
                  disabled={disabled}
                  className="rounded bg-[var(--bg-input)] border-border text-blue-600 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 w-3.5 h-3.5"
                />
                <span className="text-xs text-text">{t('connection.autoReconnectLabel', 'Auto-reconnect on connection loss')}</span>
              </label>
            </div>
          </div>
        )}

        {/* Postgres / MySQL / MariaDB / MSSQL Driver Form */}
        {(driver === 'postgres' || driver === 'mysql' || driver === 'mariadb' || driver === 'mssql') && (
          <div>
            {/* SubTab: General */}
            {subTab === 'general' && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div className="md:col-span-9">
                    <label htmlFor="conn-host" className="block text-xs font-medium text-text mb-1">
                      {t('connection.host', 'Host')} <span className="text-danger">*</span>
                    </label>
                    <input
                      id="conn-host"
                      type="text"
                      value={formData.host}
                      onChange={(e) => onChange('host', e.target.value)}
                      disabled={disabled}
                      placeholder="127.0.0.1"
                      className={`w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border ${
                        errors.host ? 'border-danger' : 'border-border focus:border-accent'
                      } text-text placeholder:text-muted focus:outline-none transition-colors text-xs`}
                    />
                    {errors.host && <p className="mt-1 text-xs text-danger">{errors.host}</p>}
                  </div>

                  <div className="md:col-span-3">
                    <label htmlFor="conn-port" className="block text-xs font-medium text-text mb-1">
                      {t('connection.port', 'Port')} <span className="text-danger">*</span>
                    </label>
                    <input
                      id="conn-port"
                      type="number"
                      value={formData.port}
                      onChange={(e) => onChange('port', e.target.value)}
                      disabled={disabled}
                      placeholder={driver === 'postgres' ? '5432' : driver === 'mssql' ? '1433' : '3306'}
                      className={`w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${
                        errors.port ? 'border-danger' : 'border-border focus:border-accent'
                      } text-text placeholder:text-muted focus:outline-none transition-colors text-xs font-mono`}
                    />
                    {errors.port && <p className="mt-1 text-xs text-danger">{errors.port}</p>}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="conn-database" className="block text-xs font-medium text-text mb-1">
                      {driver === 'postgres' ? (
                        <>
                          {t('connection.database', 'Database')} <span className="text-danger">*</span>
                        </>
                      ) : (
                        t('connection.databaseOptional', 'Database (Optional)')
                      )}
                    </label>
                    <input
                      id="conn-database"
                      type="text"
                      value={formData.database}
                      onChange={(e) => onChange('database', e.target.value)}
                      disabled={disabled}
                      placeholder={
                        driver === 'postgres'
                          ? 'postgres'
                          : t('connection.databaseOptionalPlaceholder', 'Leave blank to browse all databases')
                      }
                      className={`w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border ${
                        errors.database ? 'border-danger' : 'border-border focus:border-accent'
                      } text-text placeholder:text-muted focus:outline-none transition-colors text-xs`}
                    />
                    {errors.database && <p className="mt-1 text-xs text-danger">{errors.database}</p>}
                  </div>

                  <div>
                    <label htmlFor="conn-user" className="block text-xs font-medium text-text mb-1">
                      {t('connection.username', 'Username')} <span className="text-danger">*</span>
                    </label>
                    <input
                      id="conn-user"
                      type="text"
                      value={formData.user}
                      onChange={(e) => onChange('user', e.target.value)}
                      disabled={disabled}
                      placeholder={driver === 'postgres' ? 'postgres' : driver === 'mssql' ? 'sa' : 'root'}
                      className={`w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border ${
                        errors.user ? 'border-danger' : 'border-border focus:border-accent'
                      } text-text placeholder:text-muted focus:outline-none transition-colors text-xs`}
                    />
                    {errors.user && <p className="mt-1 text-xs text-danger">{errors.user}</p>}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="conn-password" className="block text-xs font-medium text-text mb-1">
                      {t('connection.password', 'Password')}
                    </label>
                    <div className="relative">
                      <input
                        id="conn-password"
                        type={showPassword ? 'text' : 'password'}
                        value={formData.password || ''}
                        onChange={(e) => onChange('password', e.target.value)}
                        disabled={disabled}
                        placeholder={isEditing ? t('connection.leaveBlankKeepPassword', 'Leave blank to keep existing password') : '••••••••'}
                        className="w-full pl-3 pr-8 py-1.5 rounded bg-[var(--bg-input)] border border-border focus:border-accent text-text placeholder:text-muted focus:outline-none transition-colors text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        tabIndex={-1}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text p-0.5 transition-colors"
                        title={showPassword ? 'Hide password' : 'Show password'}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="conn-ssl" className="block text-xs font-medium text-text mb-1">
                      {t('connection.sslMode', 'SSL Mode')}
                    </label>
                    <AppSelect
                      id="conn-ssl"
                      size="sm"
                      value={formData.sslMode || 'require'}
                      onChange={(val) => onChange('sslMode', val)}
                      disabled={disabled}
                      className="w-full text-xs"
                      options={[
                        { value: 'disable', label: t('connection.sslDisableDesc', 'disable (Plaintext - No encryption)') },
                        { value: 'prefer', label: t('connection.sslPreferDesc', 'prefer (Attempt TLS, fallback to unencrypted)') },
                        { value: 'require', label: t('connection.sslRequireDesc', 'require (Enforce TLS encryption)') },
                      ]}
                    />
                    {(formData.sslMode === 'disable' || formData.sslMode === 'disabled') && (
                      <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400" data-testid="ssl-disable-warning">
                        {t('connection.sslDisableWarning', 'Security warning: traffic is unencrypted.')}
                      </p>
                    )}
                  </div>
                </div>

                {/* Remember Password & Local Vault Status (Full-Width Row) */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <label className="flex items-center space-x-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      id="conn-remember-password"
                      checked={formData.rememberPassword ?? true}
                      onChange={(e) => onChange('rememberPassword', e.target.checked)}
                      disabled={disabled}
                      className="rounded bg-[var(--bg-input)] border-border text-blue-600 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 w-3.5 h-3.5 cursor-pointer"
                    />
                    <span className="text-xs text-text font-medium">
                      {t('connection.rememberPassword', 'Remember password')}
                    </span>
                  </label>
                  <div className="flex items-center space-x-1 text-[11px] text-success">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('connection.savedInLocalVault', 'Saved in local encrypted vault (No OS Keychain access)')}</span>
                  </div>
                </div>
              </div>
            )}

            {/* SubTab: Advanced */}
            {subTab === 'advanced' && (
              <div className="space-y-3 py-1">
                <div>
                  <label htmlFor="conn-timeout" className="block text-xs font-medium text-text mb-1">
                    {t('connection.connectionTimeoutLabel', 'Connection Timeout (seconds)')}
                  </label>
                  <input
                    id="conn-timeout"
                    type="number"
                    value={formData.timeoutSeconds ?? ''}
                    onChange={(e) => onChange('timeoutSeconds', e.target.value)}
                    disabled={disabled}
                    placeholder="15 (Default)"
                    className="w-full px-3 py-1.5 rounded bg-[var(--bg-input)] border border-border focus:border-accent text-text placeholder:text-muted focus:outline-none transition-colors text-xs"
                  />
                  <p className="mt-1 text-xs text-muted">
                    {t('connection.connectionTimeoutDesc', 'Maximum time to establish connection before aborting.')}
                  </p>
                </div>

                <div className="pt-2">
                  <label className="flex items-center space-x-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      id="conn-auto-reconnect"
                      checked={formData.autoReconnect ?? true}
                      onChange={(e) => onChange('autoReconnect', e.target.checked)}
                      disabled={disabled}
                      className="rounded bg-[var(--bg-input)] border-border text-blue-600 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 w-3.5 h-3.5"
                    />
                    <span className="text-xs text-text font-medium">{t('connection.autoReconnectLabel', 'Auto-reconnect on connection loss')}</span>
                  </label>
                  <p className="mt-1 text-xs text-muted pl-5">
                    {t('connection.autoReconnectDesc', 'Automatically re-establishes session connection if disconnected unexpectedly.')}
                  </p>
                </div>

                {/* Compatibility Mode Preset (Network drivers) */}
                <div>
                  <label htmlFor="conn-compatibility-preset" className="block text-xs font-medium text-text mb-1">
                    {t('connection.compatibilityModeLabel', 'Compatibility Mode')}
                  </label>
                  <AppSelect
                    id="conn-compatibility-preset"
                    size="sm"
                    aria-label={t('connection.compatibilityModeLabel', 'Compatibility Mode')}
                    value={formData.compatibilityPreset || 'auto'}
                    onChange={(val) => onChange('compatibilityPreset', val)}
                    disabled={disabled}
                    className="w-full text-xs"
                    options={
                      driver === 'mysql' || driver === 'mariadb'
                        ? [
                            { value: 'auto', label: t('connection.compatAuto', 'Auto-detect (Recommended)') },
                            { value: 'mysql_4_1', label: t('connection.compatMysql41', 'MySQL 4.1 (Legacy SHOW)') },
                            { value: 'mysql_5_0', label: t('connection.compatMysql50', 'MySQL 5.0–5.4 (utf8 + partial schema)') },
                            { value: 'mysql_5_5', label: t('connection.compatMysql55', 'MySQL 5.5–5.7 (utf8mb4)') },
                            { value: 'mysql_8_0', label: t('connection.compatMysql80', 'MySQL 8.0+ / MariaDB 10+') },
                          ]
                        : driver === 'postgres'
                        ? [
                            { value: 'auto', label: t('connection.compatAuto', 'Auto-detect (Recommended)') },
                            { value: 'pg_9_10', label: t('connection.compatPg910', 'PostgreSQL 9.x–10') },
                            { value: 'pg_11_plus', label: t('connection.compatPg11', 'PostgreSQL 11+') },
                          ]
                        : [
                            { value: 'auto', label: t('connection.compatAuto', 'Auto-detect (Recommended)') },
                            { value: 'mssql_2008', label: t('connection.compatMssql2008', 'SQL Server 2008 / 2008 R2') },
                            { value: 'mssql_2012_plus', label: t('connection.compatMssql2012', 'SQL Server 2012+') },
                          ]
                    }
                  />
                  <p className="mt-1 text-xs text-muted">
                    {t('connection.compatibilityModeDesc', 'Override auto-detected server capabilities when connecting through proxies or legacy servers.')}
                  </p>
                </div>

                {/* Manual Connection Charset (MySQL / MariaDB only) */}
                {(driver === 'mysql' || driver === 'mariadb') && (
                  <div>
                    <label htmlFor="conn-charset" className="block text-xs font-medium text-text mb-1">
                      {t('connection.charsetLabel', 'Connection Charset')}
                    </label>
                    <AppSelect
                      id="conn-charset"
                      size="sm"
                      aria-label={t('connection.charsetLabel', 'Connection Charset')}
                      value={formData.charset || 'auto'}
                      onChange={(val) => onChange('charset', val)}
                      disabled={disabled}
                      className="w-full text-xs"
                      options={[
                        { value: 'auto', label: t('connection.charsetAuto', 'Auto (utf8mb4 → utf8 → latin1)') },
                        { value: 'utf8mb4', label: 'utf8mb4' },
                        { value: 'utf8', label: 'utf8 (utf8mb3)' },
                        { value: 'latin1', label: 'latin1' },
                        { value: 'tis620', label: 'tis620' },
                      ]}
                    />
                    <p className="mt-1 text-xs text-muted">
                      {t('connection.charsetDesc', 'Handshake charset sent to the server. Auto safely falls back for MySQL < 5.5.3.')}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
