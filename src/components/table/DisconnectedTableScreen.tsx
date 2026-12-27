import React from 'react';
import { Unplug, Database, Server, FileCode, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type AppTheme, isDarkTheme } from '../../types/theme';

export interface DisconnectedTableScreenProps {
  tableName: string;
  connectionId?: string;
  connectionName?: string;
  schemaName?: string;
  driver?: string;
  environment?: string;
  host?: string;
  port?: number;
  filepath?: string;
  database?: string;
  theme?: AppTheme;
  isConnecting?: boolean;
  isConnectionActive?: boolean;
  onConnect: () => void;
  onClose: () => void;
}

export const DisconnectedTableScreen: React.FC<DisconnectedTableScreenProps> = ({
  tableName,
  connectionId: _connectionId,
  connectionName = 'Database Server',
  schemaName,
  driver = 'postgres',
  environment,
  host,
  port,
  filepath,
  database,
  theme = 'dark',
  isConnecting = false,
  isConnectionActive = false,
  onConnect,
  onClose,
}) => {
  const { t } = useTranslation();
  const isDark = isDarkTheme(theme);
  const isLight = !isDark;
  const isWarmPaper = theme === 'warm-paper';
  const isMidnightCassette = theme === 'midnight-cassette';
  const isTerracottaZine = theme === 'terracotta-zine';

  // Environment badge colors
  const envKey = (environment || '').toLowerCase();
  const envBadgeStyle =
    envKey === 'production'
      ? 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30'
      : envKey === 'staging'
      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30'
      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30';

  const targetHostOrPath = filepath || (host ? `${host}${port ? `:${port}` : ''}` : '-');
  const targetDb = database || schemaName || '-';

  return (
    <div
      data-testid="disconnected-table-screen"
      className={`flex-1 flex flex-col items-center justify-center p-6 h-full select-none transition-colors ${
        isWarmPaper
          ? 'bg-[#f3ede2] text-[#1f1e1b]'
          : isMidnightCassette
          ? 'bg-grid text-text'
          : isTerracottaZine
          ? 'bg-panel text-text'
          : isLight
          ? 'bg-slate-50 text-slate-800'
          : 'bg-[#18181b] text-slate-200'
      }`}
    >
      <div
        className={`max-w-md w-full rounded-lg border p-6 shadow-sm flex flex-col items-center text-center transition-colors ${
          isWarmPaper
            ? 'bg-[#faf6ef] border-[#2c2a26] shadow-stone-300/40'
            : isMidnightCassette
            ? 'bg-card border-line shadow-black/50'
            : isTerracottaZine
            ? 'bg-grid border-[#24201c] shadow-stone-400/30'
            : isLight
            ? 'bg-white border-slate-200 shadow-slate-200/50'
            : 'bg-[#202023] border-[#2e2e32] shadow-black/40'
        }`}
      >
        {/* Visual Icon Badge */}
        <div
          className={`w-12 h-12 rounded-lg flex items-center justify-center mb-4 ${
            isWarmPaper
              ? isConnectionActive
                ? 'bg-[#dcebd2] text-[#3c7043] border border-[#2c2a26]'
                : 'bg-[#f5e3c1] text-[#8c5a18] border border-[#2c2a26]'
              : isMidnightCassette
              ? isConnectionActive
                ? 'bg-[#ff6b8b]/15 text-[#ff8fa7] border border-[#ff6b8b]/30'
                : 'bg-[#fbbf24]/15 text-[#fbbf24] border border-[#fbbf24]/30'
              : isTerracottaZine
              ? isConnectionActive
                ? 'bg-[#f4d9cf] text-[#bd4a28] border border-[#24201c]'
                : 'bg-[#f5e3c1] text-[#8c5a18] border border-[#24201c]'
              : isConnectionActive
              ? isLight
                ? 'bg-blue-50 text-blue-600 border border-blue-200'
                : 'bg-blue-500/10 text-blue-400 border border-blue-500/25'
              : isLight
              ? 'bg-amber-50 text-amber-600 border border-amber-200'
              : 'bg-amber-500/10 text-amber-400 border border-amber-500/25'
          }`}
        >
          {isConnectionActive ? <Database className="w-7 h-7" /> : <Unplug className="w-7 h-7" />}
        </div>

        {/* Title & Description */}
        <h2
          className={`text-lg font-semibold tracking-tight mb-1.5 ${
            isMidnightCassette || isTerracottaZine
              ? 'text-text'
              : isLight
              ? 'text-slate-900'
              : 'text-white'
          }`}
        >
          {isConnectionActive ? t('grid.tableNotLoaded', 'Table Data Not Loaded') : t('grid.connDisconnected', 'Connection is Disconnected')}
        </h2>
        <p
          className={`text-xs mb-5 max-w-sm leading-relaxed ${
            isMidnightCassette || isTerracottaZine
              ? 'text-muted'
              : isLight
              ? 'text-slate-500'
              : 'text-slate-400'
          }`}
        >
          {isConnectionActive
            ? t('grid.tableNotLoadedDesc', 'This table tab was restored from a previous session. To protect database performance and avoid unexpected locks, data is loaded on demand.')
            : t('grid.connDisconnectedDesc', 'This table tab was restored from a previous session. To protect system resources and avoid unintended locks, data is not fetched automatically until connected.')}
        </p>

        {/* Target Context Summary Card */}
        <div
          className={`w-full rounded-xl border p-3.5 mb-6 text-left text-xs space-y-2 ${
            isWarmPaper
              ? 'bg-[#f6f1e7] border-[#c8beab]'
              : isMidnightCassette
              ? 'bg-sidebar border-line'
              : isTerracottaZine
              ? 'bg-card border-[#d6cbb8]'
              : isLight
              ? 'bg-slate-50/80 border-slate-200/80'
              : 'bg-[#18181a] border-[#2a2a2e]'
          }`}
        >
          {/* Table */}
          <div className="flex items-center justify-between">
            <span className={`text-[11px] font-medium ${isMidnightCassette || isTerracottaZine ? 'text-muted' : isLight ? 'text-slate-500' : 'text-slate-400'}`}>{t('grid.tableLabel', 'Table:')}</span>
            <span className={`font-mono font-semibold flex items-center gap-1.5 ${isMidnightCassette || isTerracottaZine ? 'text-text' : isLight ? 'text-slate-900' : 'text-slate-100'}`}>
              <FileCode className={`w-3.5 h-3.5 ${isMidnightCassette || isTerracottaZine ? 'text-accent' : 'text-blue-500'}`} />
              {tableName}
            </span>
          </div>

          {/* Server / Connection */}
          <div className="flex items-center justify-between">
            <span className={`text-[11px] font-medium ${isMidnightCassette || isTerracottaZine ? 'text-muted' : isLight ? 'text-slate-500' : 'text-slate-400'}`}>{t('grid.connectionLabel', 'Connection:')}</span>
            <div className="flex items-center gap-1.5">
              <Server className={`w-3.5 h-3.5 ${isMidnightCassette ? 'text-[#5ce1b8]' : isTerracottaZine ? 'text-accent' : 'text-purple-400'}`} />
              <span className={`font-semibold ${isMidnightCassette || isTerracottaZine ? 'text-text' : isLight ? 'text-slate-900' : 'text-slate-200'}`}>
                {connectionName}
              </span>
              {environment && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-bold border ${envBadgeStyle}`}
                >
                  {environment}
                </span>
              )}
              <span className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-mono font-medium ${
                isMidnightCassette
                  ? 'bg-[#2e2544] text-[#ff8fa7]'
                  : isTerracottaZine
                  ? 'bg-[#eae1d2] text-[#24201c] border border-[#24201c]/20'
                  : isLight
                  ? 'bg-slate-200 text-slate-700'
                  : 'bg-[#2a2a2e] text-slate-300'
              }`}>
                {driver}
              </span>
            </div>
          </div>

          {/* Database / Schema */}
          <div className="flex items-center justify-between">
            <span className={`text-[11px] font-medium ${isMidnightCassette || isTerracottaZine ? 'text-muted' : isLight ? 'text-slate-500' : 'text-slate-400'}`}>{t('grid.dbSchemaLabel', 'Database / Schema:')}</span>
            <span className={`font-mono text-[11px] ${isMidnightCassette || isTerracottaZine ? 'text-text' : isLight ? 'text-slate-700' : 'text-slate-300'}`}>
              {targetDb} {schemaName && schemaName !== targetDb ? `(${schemaName})` : ''}
            </span>
          </div>

          {/* Host / Endpoint */}
          <div className={`flex items-center justify-between border-t pt-1.5 mt-1.5 border-dashed ${isMidnightCassette || isTerracottaZine ? 'border-line' : 'border-gray-200 dark:border-gray-800'}`}>
            <span className={`text-[11px] font-medium ${isMidnightCassette || isTerracottaZine ? 'text-muted' : isLight ? 'text-slate-500' : 'text-slate-400'}`}>{t('grid.targetLabel', 'Target:')}</span>
            <span className={`font-mono text-[11px] truncate max-w-[200px] ${isMidnightCassette || isTerracottaZine ? 'text-muted' : isLight ? 'text-slate-600' : 'text-slate-400'}`} title={targetHostOrPath}>
              {targetHostOrPath}
            </span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="w-full flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isConnecting}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium border transition-colors ${
              isWarmPaper
                ? 'rounded-md border-[#2c2a26] bg-[#faf6ef] hover:bg-[#ede6d8] text-[#1f1e1b] disabled:opacity-50'
                : isMidnightCassette
                ? 'rounded-lg border-line bg-panel hover:bg-[#2e2544] text-text disabled:opacity-50'
                : isTerracottaZine
                ? 'rounded-md border-[#24201c] bg-grid hover:bg-[#eae1d2] text-[#24201c] disabled:opacity-50'
                : isLight
                ? 'rounded-lg border-slate-200 hover:bg-slate-100 text-slate-700 disabled:opacity-50'
                : 'rounded-lg border-[#333338] hover:bg-[#2c2c31] text-slate-300 disabled:opacity-50'
            }`}
          >
            <X className="w-3.5 h-3.5" />
            {t('grid.closeTab', 'Close Tab')}
          </button>

          <button
            type="button"
            data-testid="btn-connect-and-load"
            onClick={onConnect}
            disabled={isConnecting}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold disabled:opacity-70 transition-all cursor-pointer ${
              isWarmPaper
                ? 'rounded-md bg-[#c8e4b8] hover:bg-[#b8dcb8] text-[#1f1e1b] border border-[#2c2a26]'
                : isMidnightCassette
                ? 'rounded-lg text-white bg-accent hover:bg-accent-hover shadow-md shadow-[#ff6b8b]/20'
                : isTerracottaZine
                ? 'rounded-md text-white bg-accent hover:bg-accent-hover border border-[#24201c] shadow-[2px_2px_0_#24201c]'
                : 'rounded-lg text-white bg-blue-600 hover:bg-blue-500 active:bg-blue-700 shadow-md shadow-blue-500/20'
            }`}
          >
            {isConnecting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {t('grid.connecting', 'Connecting...')}
              </>
            ) : (
              <>
                <Database className="w-3.5 h-3.5" />
                {isConnectionActive ? t('grid.loadTableData', 'Load Table Data') : t('grid.connectAndLoad', 'Connect & Load')}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
