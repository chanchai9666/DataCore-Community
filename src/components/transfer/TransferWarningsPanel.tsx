import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ChevronDown, ChevronRight, Copy, Link2, ListTree, Info } from 'lucide-react';
import { toast } from 'sonner';

type TransferWarningCategory = 'foreign_key' | 'index' | 'other';
import {
  formatWarningsForClipboard,
  type NormalizedTransferWarning,
} from '../../utils/transferWarnings';

export interface TransferWarningsPanelProps {
  warnings: NormalizedTransferWarning[];
  testId?: string;
  maxHeightClass?: string;
}

export const TransferWarningsPanel: React.FC<TransferWarningsPanelProps> = ({
  warnings,
  testId = 'transfer-warnings-panel',
  maxHeightClass = 'max-h-[42vh]',
}) => {
  const { t } = useTranslation();
  const [categoryFilter, setCategoryFilter] = useState<'all' | TransferWarningCategory>('all');
  const [expandedRawIds, setExpandedRawIds] = useState<Record<string, boolean>>({});

  const counts = useMemo(() => {
    let fk = 0;
    let idx = 0;
    let other = 0;
    for (const w of warnings) {
      if (w.category === 'foreign_key') fk += 1;
      else if (w.category === 'index') idx += 1;
      else other += 1;
    }
    return { all: warnings.length, foreign_key: fk, index: idx, other };
  }, [warnings]);

  const filteredWarnings = useMemo(() => {
    if (categoryFilter === 'all') return warnings;
    return warnings.filter((w) => w.category === categoryFilter);
  }, [warnings, categoryFilter]);

  if (warnings.length === 0) return null;

  const toggleRaw = (id: string) => {
    setExpandedRawIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopy = () => {
    const text = formatWarningsForClipboard(filteredWarnings);
    void navigator.clipboard.writeText(text);
    toast.success(t('transfer.warningsCopied', 'Warnings copied to clipboard'));
  };

  const showCategoryPills =
    (counts.foreign_key > 0 ? 1 : 0) + (counts.index > 0 ? 1 : 0) + (counts.other > 0 ? 1 : 0) > 1;

  return (
    <div
      data-testid={testId}
      className="rounded-md border border-amber-200 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/25 text-amber-900 dark:text-amber-200 overflow-hidden"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-amber-200/80 dark:border-amber-800/40 bg-amber-100/60 dark:bg-amber-950/50">
        <div className="flex items-center space-x-2 text-xs font-semibold">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span>{t('transfer.copyWarningsTitle', 'Non-fatal Warnings')}</span>
          <span className="px-1.5 py-0.5 rounded-full text-[11px] font-mono bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
            {warnings.length}
          </span>
        </div>

        <button
          type="button"
          data-testid="copy-transfer-warnings-btn"
          onClick={handleCopy}
          className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-white/90 dark:bg-zinc-900/80 hover:bg-white dark:hover:bg-zinc-800 border border-amber-300/80 dark:border-amber-700/60 text-[11px] font-medium text-amber-900 dark:text-amber-200 transition-colors"
        >
          <Copy className="w-3 h-3" />
          <span>{t('transfer.copyWarnings', 'Copy Warnings')}</span>
        </button>
      </div>

      {/* Category Filter Pills */}
      {showCategoryPills && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-amber-200/60 dark:border-amber-800/30 bg-amber-50/40 dark:bg-amber-950/20 text-[11px]">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`px-2 py-0.5 rounded font-medium transition-colors ${
              categoryFilter === 'all'
                ? 'bg-amber-600 text-white'
                : 'bg-white/70 dark:bg-zinc-900/60 text-amber-800 dark:text-amber-300 hover:bg-white dark:hover:bg-zinc-800'
            }`}
          >
            {t('transfer.warningsFilterAll', 'All ({{count}})', { count: counts.all })}
          </button>
          {counts.foreign_key > 0 && (
            <button
              type="button"
              onClick={() => setCategoryFilter('foreign_key')}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                categoryFilter === 'foreign_key'
                  ? 'bg-amber-600 text-white'
                  : 'bg-white/70 dark:bg-zinc-900/60 text-amber-800 dark:text-amber-300 hover:bg-white dark:hover:bg-zinc-800'
              }`}
            >
              {t('transfer.warningsCategoryForeignKey', 'Foreign Keys ({{count}})', {
                count: counts.foreign_key,
              })}
            </button>
          )}
          {counts.index > 0 && (
            <button
              type="button"
              onClick={() => setCategoryFilter('index')}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                categoryFilter === 'index'
                  ? 'bg-amber-600 text-white'
                  : 'bg-white/70 dark:bg-zinc-900/60 text-amber-800 dark:text-amber-300 hover:bg-white dark:hover:bg-zinc-800'
              }`}
            >
              {t('transfer.warningsCategoryIndex', 'Indexes ({{count}})', {
                count: counts.index,
              })}
            </button>
          )}
          {counts.other > 0 && (
            <button
              type="button"
              onClick={() => setCategoryFilter('other')}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                categoryFilter === 'other'
                  ? 'bg-amber-600 text-white'
                  : 'bg-white/70 dark:bg-zinc-900/60 text-amber-800 dark:text-amber-300 hover:bg-white dark:hover:bg-zinc-800'
              }`}
            >
              {t('transfer.warningsCategoryOther', 'Other ({{count}})', {
                count: counts.other,
              })}
            </button>
          )}
        </div>
      )}

      {/* Warning Cards */}
      <div className={`${maxHeightClass} overflow-y-auto divide-y divide-amber-200/70 dark:divide-amber-800/40`}>
        {filteredWarnings.map((w) => {
          const isExpanded = Boolean(expandedRawIds[w.id]);
          const hasDistinctRaw = Boolean(w.rawError && w.rawError !== w.summary);
          return (
            <div key={w.id} className="p-3 space-y-1.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                  <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-amber-200/70 dark:bg-amber-900/70 text-amber-900 dark:text-amber-200 shrink-0">
                    {w.category === 'foreign_key' ? (
                      <Link2 className="w-3 h-3" />
                    ) : w.category === 'index' ? (
                      <ListTree className="w-3 h-3" />
                    ) : (
                      <Info className="w-3 h-3" />
                    )}
                    <span>
                      {w.category === 'foreign_key'
                        ? 'FK'
                        : w.category === 'index'
                        ? 'Index'
                        : 'Note'}
                    </span>
                  </span>
                  <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 break-all">
                    {w.title}
                  </span>
                </div>
              </div>

              <div className="text-zinc-800 dark:text-zinc-200 leading-relaxed">
                {w.summary}
              </div>

              {w.hint && (
                <div className="text-[11px] text-amber-800 dark:text-amber-300/90 leading-relaxed">
                  {w.hint}
                </div>
              )}

              {hasDistinctRaw && (
                <div>
                  <button
                    type="button"
                    data-testid={`toggle-raw-warning-${w.id}`}
                    onClick={() => toggleRaw(w.id)}
                    className="inline-flex items-center space-x-1 text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-3 h-3" />
                    ) : (
                      <ChevronRight className="w-3 h-3" />
                    )}
                    <span>
                      {isExpanded
                        ? t('transfer.hideRawError', 'Hide technical details')
                        : t('transfer.showRawError', 'Technical details (Raw error)')}
                    </span>
                  </button>
                  {isExpanded && (
                    <pre className="mt-1.5 p-2 rounded bg-white/80 dark:bg-zinc-950/70 border border-amber-200 dark:border-amber-800/50 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words">
                      {w.rawError}
                    </pre>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
