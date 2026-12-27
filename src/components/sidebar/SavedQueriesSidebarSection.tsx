import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Bookmark, ChevronDown, ChevronRight, Pin, Play } from 'lucide-react';
import { useSnippetStore } from '../../stores/snippetStore';
import type { ConnectionConfig } from '../../types/db';
import { openQueryTab, openSavedQueriesTab } from './tabHelpers';

export interface SavedQueriesSidebarSectionProps {
  connections: ConnectionConfig[];
  connectedConnectionIds: string[];
  currentActiveConnId?: string | null;
  currentActiveConn?: ConnectionConfig;
}

export const SavedQueriesSidebarSection: React.FC<SavedQueriesSidebarSectionProps> = React.memo(
  function SavedQueriesSidebarSection({
    connections,
    connectedConnectionIds,
    currentActiveConnId,
    currentActiveConn,
  }) {
    const { t } = useTranslation();
    const [savedQueriesExpanded, setSavedQueriesExpanded] = useState(true);
    const allSnippets = useSnippetStore((s) => s.snippets);
    const recordSnippetRun = useSnippetStore((s) => s.recordRun);

    const contextQueries = useMemo(() => {
      return [...allSnippets]
        .filter((s) => {
          if (s.id.startsWith('preset-')) return false;
          const scope = s.scope || 'global';
          if (scope === 'global') return true;
          if (!currentActiveConnId) return false;
          if (s.connectionId !== currentActiveConnId) return false;
          if (scope === 'database' && s.database && currentActiveConn?.database) {
            return s.database === currentActiveConn.database;
          }
          return true;
        })
        .sort((a, b) => {
          const pinDiff = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
          if (pinDiff !== 0) return pinDiff;
          const runDiff = (b.runCount ?? 0) - (a.runCount ?? 0);
          if (runDiff !== 0) return runDiff;
          return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
        });
    }, [allSnippets, currentActiveConnId, currentActiveConn?.database]);

    return (
      <div
        data-testid="sidebar-saved-queries-section"
        className="border-t border-line bg-sidebar shrink-0 flex flex-col min-h-0"
      >
        <div className="flex items-center justify-between px-3 py-1.5 shrink-0">
          <button
            type="button"
            data-testid="sidebar-saved-queries-toggle"
            onClick={() => setSavedQueriesExpanded((prev) => !prev)}
            className="flex items-center gap-1.5 text-xs font-semibold text-text hover:text-blue-500 transition-colors min-w-0"
          >
            {savedQueriesExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-muted" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 shrink-0 text-muted" />
            )}
            <Bookmark className="w-3.5 h-3.5 shrink-0 text-blue-500" />
            <span className="truncate">{t('savedQueries.sidebarTitle', 'Saved Queries')}</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-muted font-medium">
              {contextQueries.length}
            </span>
          </button>
          <button
            type="button"
            data-testid="sidebar-saved-queries-hub-btn"
            disabled={connectedConnectionIds.length === 0}
            onClick={() => openSavedQueriesTab({ connectionId: currentActiveConnId || undefined })}
            title={
              connectedConnectionIds.length === 0
                ? t('savedQueries.connectFirstTooltip', 'Connect to the database first')
                : undefined
            }
            className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline shrink-0 disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
          >
            {t('savedQueries.viewAll', 'View All')}
          </button>
        </div>

        {savedQueriesExpanded && (
          <div
            data-testid="sidebar-saved-queries-list"
            className="max-h-[min(220px,35vh)] min-h-0 overflow-y-auto overscroll-contain px-2 pb-2 space-y-0.5"
          >
            {contextQueries.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-muted">
                {t('savedQueries.sidebarEmpty', 'No saved queries for this database yet.')}
              </div>
            ) : (
              contextQueries.map((q) => {
                const targetConn =
                  (q.connectionId && (connections || []).find((c) => c.id === q.connectionId)) ||
                  currentActiveConn ||
                  (connections || [])[0];
                const isTargetConnected = Boolean(
                  targetConn && connectedConnectionIds.includes(targetConn.id)
                );
                return (
                  <div
                    key={q.id}
                    data-testid={`sidebar-saved-query-${q.id}`}
                    className="group flex items-center justify-between gap-1 px-1.5 py-1 rounded hover:bg-black/5 dark:hover:bg-white/5 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (!targetConn) {
                          toast.error(t('toolbar.selectConnectionFirst', 'Select a connection first'));
                          return;
                        }
                        if (!connectedConnectionIds.includes(targetConn.id)) {
                          toast.error(
                            t('savedQueries.connectFirstTooltip', 'Connect to the database first')
                          );
                          return;
                        }
                        openQueryTab({
                          connectionId: targetConn.id,
                          connectionName: targetConn.name,
                          driver: targetConn.driver,
                          ...(q.database ? { databaseName: q.database } : {}),
                          initialQuery: q.sql,
                          savedQueryId: q.id,
                          tabTitle: q.title,
                          autoRun: false,
                        });
                      }}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left text-text hover:text-blue-500"
                      title={q.description || q.sql}
                    >
                      {q.isPinned && <Pin className="w-3 h-3 text-amber-500 shrink-0" fill="currentColor" />}
                      <span className="truncate">{q.title}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`sidebar-saved-query-run-${q.id}`}
                      disabled={!isTargetConnected}
                      onClick={() => {
                        if (!targetConn) {
                          toast.error(t('toolbar.selectConnectionFirst', 'Select a connection first'));
                          return;
                        }
                        if (!connectedConnectionIds.includes(targetConn.id)) {
                          toast.error(
                            t('savedQueries.connectFirstTooltip', 'Connect to the database first')
                          );
                          return;
                        }
                        recordSnippetRun(q.id);
                        openQueryTab({
                          connectionId: targetConn.id,
                          connectionName: targetConn.name,
                          driver: targetConn.driver,
                          ...(q.database ? { databaseName: q.database } : {}),
                          initialQuery: q.sql,
                          savedQueryId: q.id,
                          tabTitle: q.title,
                          autoRun: true,
                        });
                      }}
                      title={
                        isTargetConnected
                          ? t('savedQueries.executeShortcutTooltip', 'Execute saved query')
                          : t('savedQueries.connectFirstTooltip', 'Connect to the database first')
                      }
                      className="opacity-70 group-hover:opacity-100 p-1 rounded hover:bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0 disabled:opacity-35 disabled:cursor-not-allowed"
                    >
                      <Play className="w-3 h-3" fill="currentColor" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  }
);
