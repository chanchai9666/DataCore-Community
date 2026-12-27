import React, { Suspense, lazy } from 'react';
import { SaveQueryModal } from './SaveQueryModal';
import { ExecutionPlanDrawer } from './ExecutionPlanDrawer';
import { useTabStore } from '../../stores/tabStore';
import type { QueryResult } from '../../types/db';

const HistorySnippetsDrawer = lazy(() =>
  import('./HistorySnippetsDrawer').then((m) => ({ default: m.HistorySnippetsDrawer }))
);

export interface SqlEditorModalsProps {
  targetTabId?: string | null;
  connectionId: string;
  connectionName?: string;
  connectionDatabase?: string;
  driver?: string;
  tabDatabaseName?: string;
  activeDbName?: string;
  queryContent: string;
  isHistorySnippetsOpen: boolean;
  onCloseHistorySnippets: () => void;
  historySnippetsTab: 'history' | 'snippets';
  onSelectSql: (sql: string, mode: 'replace' | 'insert' | 'run') => void;
  isSaveQueryOpen: boolean;
  onCloseSaveQuery: () => void;
  existingSavedQuery?: React.ComponentProps<typeof SaveQueryModal>['existingQuery'];
  isPlanOpen: boolean;
  onClosePlan: () => void;
  explainTargetSql: string;
  planResult: QueryResult | null;
  isAnalyzing: boolean;
}

export const SqlEditorModals: React.FC<SqlEditorModalsProps> = ({
  targetTabId,
  connectionId,
  connectionName,
  connectionDatabase,
  driver,
  tabDatabaseName,
  activeDbName,
  queryContent,
  isHistorySnippetsOpen,
  onCloseHistorySnippets,
  historySnippetsTab,
  onSelectSql,
  isSaveQueryOpen,
  onCloseSaveQuery,
  existingSavedQuery,
  isPlanOpen,
  onClosePlan,
  explainTargetSql,
  planResult,
  isAnalyzing,
}) => (
  <>
    <Suspense fallback={null}>
      {isHistorySnippetsOpen && (
        <HistorySnippetsDrawer
          isOpen={isHistorySnippetsOpen}
          onClose={onCloseHistorySnippets}
          initialTab={historySnippetsTab}
          currentConnectionId={connectionId}
          currentConnectionName={connectionName}
          currentDatabase={connectionDatabase}
          onSelectSql={(sql, mode) => {
            onSelectSql(sql, mode);
            if (mode === 'replace' || mode === 'run') {
              onCloseHistorySnippets();
            }
          }}
        />
      )}
    </Suspense>

    <SaveQueryModal
      isOpen={isSaveQueryOpen}
      onClose={onCloseSaveQuery}
      sql={queryContent}
      connectionId={connectionId}
      connectionName={connectionName}
      database={tabDatabaseName || activeDbName || connectionDatabase}
      driver={driver}
      existingQuery={existingSavedQuery}
      onSaved={(saved) => {
        if (targetTabId) {
          useTabStore.getState().updateTab(targetTabId, {
            savedQueryId: saved.id,
            title: saved.title,
            ...(!tabDatabaseName && saved.database ? { databaseName: saved.database } : {}),
          });
        }
      }}
    />

    <ExecutionPlanDrawer
      isOpen={isPlanOpen}
      onClose={onClosePlan}
      sql={explainTargetSql}
      planResult={planResult}
      isAnalyzing={isAnalyzing}
      driver={driver}
    />
  </>
);
