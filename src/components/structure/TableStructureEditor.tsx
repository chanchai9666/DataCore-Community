import React, { useState, useCallback, useEffect } from 'react';
import { TableModeSwitcher } from '../table/TableModeSwitcher';
import {
  Table as TableIcon,
  Plus,
  RefreshCw,
  Code,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  X,
  Layers,
  ShieldAlert,
  Pencil,
  Wrench,
  Link2,
  Trash2,
  Search,
  FileQuestion,
  Zap,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DropTableModal } from './DropTableModal';
import { RenameTableModal } from './RenameTableModal';
import { TableMaintenanceModal } from './TableMaintenanceModal';
import { useConnectionStore } from '../../stores/connectionStore';
import { isDarkTheme } from '../../types/theme';
import { useModalA11y } from '../common/AppModal';
import { useTabStore } from '../../stores/tabStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { detectErrorType } from '../../utils/sqlErrorParser';
import { ColumnsTab } from './tabs/ColumnsTab';
import { IndexesTab } from './tabs/IndexesTab';
import { ForeignKeysTab } from './tabs/ForeignKeysTab';
import { ConstraintsTab } from './tabs/ConstraintsTab';
import { TriggersTab } from './tabs/TriggersTab';
import { SqlPreviewTab } from './tabs/SqlPreviewTab';
import { useTableStructureData } from './useTableStructureData';

export interface TableStructureEditorProps {
  tabId: string;
  connectionId: string;
  tableName: string;
  schemaName?: string;
  databaseName?: string;
  driver?: string;
  theme?: import('../../types/theme').AppTheme;
  onStructureChanged?: () => void;
  currentMode?: 'data' | 'structure';
  onModeChange?: (mode: 'data' | 'structure') => void;
  onCloseTab?: () => void;
}

export const TableStructureEditor: React.FC<TableStructureEditorProps> = ({
  tabId,
  connectionId,
  tableName,
  schemaName,
  databaseName,
  driver = 'postgres',
  theme: propTheme,
  onStructureChanged,
  currentMode = 'structure',
  onModeChange,
  onCloseTab,
}) => {
  const { t } = useTranslation();
  const conn = useConnectionStore((s) => s.connections.find((c) => c.id === connectionId));
  const isReadOnly = Boolean(
    conn?.readOnly || (conn as { read_only?: boolean } | undefined)?.read_only
  );
  const isDark = propTheme
    ? isDarkTheme(propTheme)
    : typeof document !== 'undefined'
    ? document.documentElement.classList.contains('dark')
    : true;

  // Filter state
  const [filterText, setFilterText] = useState('');

  // Tab & UI state
  const [activeTab, setActiveTab] = useState<'columns' | 'indexes' | 'foreign-keys' | 'constraints' | 'triggers' | 'ddl'>('columns');
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [ddlModalCopied, setDdlModalCopied] = useState(false);

  // Sub-tabs add modal controllers
  const [isAddColumnModalOpen, setIsAddColumnModalOpen] = useState(false);
  const [isAddIndexModalOpen, setIsAddIndexModalOpen] = useState(false);
  const [isAddFkModalOpen, setIsAddFkModalOpen] = useState(false);
  const [isAddConstraintModalOpen, setIsAddConstraintModalOpen] = useState(false);
  const [isAddTriggerModalOpen, setIsAddTriggerModalOpen] = useState(false);

  // Table-level modal states
  const [isDdlModalOpen, setIsDdlModalOpen] = useState(false);
  const { containerRef: ddlModalRef, dialogProps: ddlModalDialogProps } = useModalA11y({
    isOpen: isDdlModalOpen,
    onClose: () => setIsDdlModalOpen(false),
  });
  const [isDropTableModalOpen, setIsDropTableModalOpen] = useState(false);
  const [isRenameTableModalOpen, setIsRenameTableModalOpen] = useState(false);
  const [isMaintenanceModalOpen, setIsMaintenanceModalOpen] = useState(false);

  const showStatus = useCallback((type: 'success' | 'error', text: string) => {
    setStatusMessage({ type, text });
    if (type === 'success') {
      setTimeout(() => {
        setStatusMessage(null);
      }, 4000);
    }
  }, []);

  const {
    columns,
    indexes,
    triggers,
    foreignKeys,
    constraints,
    tableDdl,
    loading,
    error,
    loadStructure,
    fullDdl,
  } = useTableStructureData({
    tabId,
    connectionId,
    tableName,
    schemaName,
    driver,
    showStatus,
  });

  useEffect(() => {
    const handleGlobalRefresh = () => {
      if (useTabStore.getState().activeTabId === tabId) {
        void loadStructure();
      }
    };
    window.addEventListener('datacore:refresh-active-tab', handleGlobalRefresh);
    return () => window.removeEventListener('datacore:refresh-active-tab', handleGlobalRefresh);
  }, [tabId, loadStructure]);

  const handleCopyDdl = () => {
    navigator.clipboard.writeText(fullDdl);
    setDdlModalCopied(true);
    setTimeout(() => setDdlModalCopied(false), 2000);
  };

  return (
    <div
      data-testid="table-structure-editor"
      className="flex flex-col h-full bg-grid text-text"
    >
      {/* Tier 1: Table Master Bar (Table Identity & Global Operations) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-line bg-panel select-none flex-shrink-0 min-w-0">
        {/* Left: Mode Switcher + Table Identity */}
        <div className="flex items-center space-x-3 min-w-0">
          {/* Mode Switcher (Data / Structure) */}
          <TableModeSwitcher
            currentMode={currentMode}
            onModeChange={(mode) => onModeChange?.(mode)}
          />

          <div className="h-4 w-px bg-line shrink-0" />

          {/* Table Identity */}
          <div className="flex items-center space-x-2 min-w-0">
            <div className="p-1 rounded-md bg-blue-500/10 border border-blue-500/30 shrink-0">
              <TableIcon className="w-3.5 h-3.5 text-blue-500" />
            </div>
            <div className="flex items-baseline space-x-1 font-mono text-xs min-w-0">
              {schemaName && (
                <span className="text-muted font-normal shrink-0">
                  {schemaName}.
                </span>
              )}
              <span className="font-semibold text-text text-sm tracking-tight truncate">
                {tableName}
              </span>
            </div>
            <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded-md font-semibold border border-line bg-sidebar text-muted shrink-0">
              {driver}
            </span>
          </div>

          {statusMessage && (
            <div
              data-testid="structure-status-badge"
              className={`inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-md text-xs font-medium border ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-red-500/10 text-red-600 dark:text-red-300 border-red-500/30'
              }`}
            >
              {statusMessage.type === 'success' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-red-500" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}
        </div>

        {/* Right: Table Operations Toolbar */}
        <div className="flex items-center space-x-1.5 overflow-x-auto max-w-full shrink-0">
          <button
            type="button"
            data-testid="refresh-structure-btn"
            onClick={loadStructure}
            disabled={loading}
            title="Refresh Structure"
            aria-label="Refresh Structure"
            className="p-1.5 rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/10 text-muted hover:text-text"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-500' : ''}`} />
          </button>

          <button
            type="button"
            data-testid="view-ddl-btn"
            onClick={() => setIsDdlModalOpen(true)}
            title="View DDL / CREATE TABLE"
            className="inline-flex items-center space-x-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 text-text transition-colors shadow-sm"
          >
            <Code className="w-3.5 h-3.5 text-blue-500" />
            <span>{t('structure.ddlBtn', 'DDL')}</span>
          </button>

          <button
            type="button"
            data-testid="maintenance-table-toolbar-btn"
            onClick={() => setIsMaintenanceModalOpen(true)}
            disabled={isReadOnly}
            title="Table Maintenance & Diagnostics"
            className="inline-flex items-center space-x-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 text-text transition-colors shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Wrench className="w-3.5 h-3.5 text-emerald-500" />
            <span>{t('structure.maintenanceBtn', 'Maintain')}</span>
          </button>

          <button
            type="button"
            data-testid="rename-table-toolbar-btn"
            onClick={() => setIsRenameTableModalOpen(true)}
            disabled={isReadOnly}
            title="Rename Table"
            className="inline-flex items-center space-x-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 text-text transition-colors shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Pencil className="w-3.5 h-3.5 text-blue-500" />
            <span>{t('tableList.renameTable', 'Rename')}</span>
          </button>

          <div className="h-4 w-px bg-line mx-0.5" />

          <button
            type="button"
            data-testid="drop-table-toolbar-btn"
            onClick={() => setIsDropTableModalOpen(true)}
            disabled={isReadOnly}
            title="Drop Table"
            className="inline-flex items-center space-x-1 px-2 py-1 text-xs font-medium rounded-md transition-colors border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-500 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t('tableList.dropTable', 'Drop')}</span>
          </button>
        </div>
      </div>

      {/* Tier 2: Sub-navigation Tabs & Contextual Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 border-b border-line bg-sidebar select-none flex-shrink-0 min-w-0">
        {/* Left: Section Sub-navigation Tabs */}
        <div className="flex items-center p-0.5 rounded-lg border border-line bg-panel overflow-x-auto max-w-full min-w-0">
          {(
            [
              { id: 'columns', label: t('structure.columnsTab', 'Columns'), count: columns.length, icon: <TableIcon className="w-3 h-3 text-blue-500" /> },
              { id: 'indexes', label: t('structure.indexesTab', 'Indexes'), count: indexes.length, icon: <Layers className="w-3 h-3 text-emerald-500" /> },
              { id: 'foreign-keys', label: t('structure.foreignKeysTab', 'Foreign Keys'), count: foreignKeys.length, icon: <Link2 className="w-3 h-3 text-indigo-500" /> },
              { id: 'constraints', label: t('structure.constraintsTab', 'Constraints'), count: constraints.length, icon: <ShieldAlert className="w-3 h-3 text-purple-500" /> },
              { id: 'triggers', label: t('structure.triggersTab', 'Triggers'), count: triggers.length, icon: <Zap className="w-3 h-3 text-amber-500" /> },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`tab-${tab.id}-btn`}
              aria-label={`${tab.label} (${tab.count})`}
              onClick={() => setActiveTab(tab.id)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center space-x-1.5 whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-grid text-text shadow-sm'
                  : 'text-muted hover:text-text'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              <span
                className={`ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                  activeTab === tab.id
                    ? 'bg-sidebar text-text'
                    : 'bg-grid text-muted'
                }`}
              >
                ({tab.count})
              </span>
            </button>
          ))}

          <button
            type="button"
            data-testid="tab-ddl-btn"
            onClick={() => setActiveTab('ddl')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center space-x-1.5 whitespace-nowrap shrink-0 ${
              activeTab === 'ddl'
                ? 'bg-grid text-text shadow-sm'
                : 'text-muted hover:text-text'
            }`}
          >
            <Code className="w-3 h-3 text-blue-500" />
            <span>{t('structure.sqlPreviewTab', 'SQL Preview')}</span>
          </button>
        </div>

        {/* Right: Quick Filter & Contextual Actions */}
        <div className="flex items-center space-x-2 shrink-0">
          {/* Quick Search / Filter Box */}
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 absolute left-2.5 text-muted pointer-events-none" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={t('structure.filterTab', 'Filter {{tab}}...', { tab: activeTab })}
              className="pl-8 pr-6 py-1 text-xs rounded-md border border-line bg-grid text-text placeholder:text-muted transition-all w-36 lg:w-40 focus:w-48 lg:focus:w-52 focus:outline-none focus:border-blue-500"
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                className="absolute right-1.5 p-0.5 text-muted hover:text-text"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Primary Action Button - Unified Consistent Accent */}
          {activeTab === 'columns' ? (
            <button
              type="button"
              data-testid="add-column-btn"
              onClick={() => setIsAddColumnModalOpen(true)}
              disabled={isReadOnly}
              className="inline-flex items-center space-x-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>{t('structure.addColumn', 'Add Column')}</span>
            </button>
          ) : activeTab === 'indexes' ? (
            <button
              type="button"
              data-testid="add-index-btn"
              onClick={() => setIsAddIndexModalOpen(true)}
              disabled={isReadOnly}
              className="inline-flex items-center space-x-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>{t('structure.addIndex', 'Add Index')}</span>
            </button>
          ) : activeTab === 'foreign-keys' ? (
            <button
              type="button"
              data-testid="add-foreign-key-btn"
              onClick={() => setIsAddFkModalOpen(true)}
              disabled={isReadOnly}
              className="inline-flex items-center space-x-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>{t('structure.addForeignKey', 'Add Foreign Key')}</span>
            </button>
          ) : activeTab === 'constraints' ? (
            <button
              type="button"
              data-testid="add-constraint-btn"
              onClick={() => setIsAddConstraintModalOpen(true)}
              disabled={isReadOnly}
              className="inline-flex items-center space-x-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>{t('structure.addConstraint', 'Add Constraint')}</span>
            </button>
          ) : activeTab === 'triggers' ? (
            <button
              type="button"
              data-testid="add-trigger-btn"
              onClick={() => setIsAddTriggerModalOpen(true)}
              disabled={isReadOnly}
              className="inline-flex items-center space-x-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>{t('structure.addTrigger', 'Add Trigger')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {isReadOnly && (
        <div
          data-testid="structure-editor-readonly-warning"
          className="px-4 py-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 flex items-center space-x-2 flex-shrink-0"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>
            {t(
              'transfer.targetReadOnlyError',
              'Target connection is in Read-Only mode. Write operations are disabled.'
            )}
          </span>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-h-0 overflow-auto p-4">
        {loading && columns.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 space-y-2 text-gray-400">
            <RefreshCw className="w-6 h-6 animate-spin text-blue-500" />
            <span className="text-xs">Loading structure...</span>
          </div>
        ) : error ? (
          (() => {
            const isTableNotFound = Boolean(
              error && (
                detectErrorType(error) === 'Undefined Table' ||
                error.toLowerCase().includes('no such table') ||
                error.toLowerCase().includes('does not exist') ||
                error.toLowerCase().includes("doesn't exist")
              )
            );

            if (isTableNotFound) {
              return (
                <div
                  data-testid="table-not-found-screen"
                  className="max-w-xl mx-auto my-8 p-6 rounded-xl border border-amber-500/30 bg-panel shadow-lg text-center flex flex-col items-center transition-colors text-text"
                >
                  <div className="w-14 h-14 rounded-xl flex items-center justify-center mb-4 bg-amber-500/10 text-amber-500">
                    <FileQuestion className="w-7 h-7" />
                  </div>

                  <h3 className="text-lg font-semibold tracking-tight mb-2 text-text">
                    Table Not Found in Database
                  </h3>

                  <p className="text-xs max-w-md mb-4 leading-relaxed text-muted">
                    The table{' '}
                    <span className="font-mono font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300">
                      &quot;{tableName}&quot;
                    </span>{' '}
                    does not exist in schema{' '}
                    <span className="font-mono font-medium">{schemaName || 'default'}</span>.
                    It may have been dropped or renamed by an external migration.
                  </p>

                  {/* Technical Database Error Details */}
                  <div className="w-full max-w-md p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300 font-mono text-[11px] text-left mb-6 break-all select-text">
                    <span className="font-semibold block mb-1 text-[10px] uppercase tracking-wider text-red-500">
                      Database error:
                    </span>
                    {error}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (onCloseTab) {
                          onCloseTab();
                        } else {
                          useTabStore.getState().closeTab(tabId);
                        }
                      }}
                      className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold shadow-sm transition-colors flex items-center space-x-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Close Tab</span>
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await useSchemaStore.getState().fetchSchema(connectionId, driver, schemaName);
                          showStatus('success', 'Schema refreshed');
                        } catch (e) {
                          console.warn('Failed to refresh schema:', e);
                        }
                      }}
                      className="px-3.5 py-2 rounded-lg text-xs font-medium border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 text-text shadow-sm transition-colors flex items-center space-x-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-blue-500" />
                      <span>Refresh Schema</span>
                    </button>

                    <button
                      type="button"
                      onClick={loadStructure}
                      className="px-3.5 py-2 rounded-lg text-xs font-medium border border-line bg-sidebar hover:bg-black/5 dark:hover:bg-white/10 text-text shadow-sm transition-colors"
                    >
                      Retry
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                data-testid="structure-error-alert"
                className={`p-4 rounded-xl border text-xs flex items-start space-x-3 transition-colors ${
                  !isDark
                    ? 'bg-red-50 border-red-200 text-red-900 shadow-sm'
                    : 'bg-red-950/40 border-red-900/50 text-red-200'
                }`}
              >
                <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                <div className="flex-1">
                  <div className="font-semibold text-sm mb-1 text-red-900 dark:text-red-100">
                    Failed to load structure
                  </div>
                  <div
                    className={`p-2.5 rounded-lg border font-mono text-xs my-2 select-text break-all ${
                      !isDark
                        ? 'bg-red-100/60 border-red-200 text-red-800'
                        : 'bg-red-950/60 border-red-900/60 text-red-300'
                    }`}
                  >
                    {error}
                  </div>
                  <button
                    type="button"
                    onClick={loadStructure}
                    className="mt-1 px-3.5 py-1.5 bg-red-600 hover:bg-red-500 rounded-lg text-white font-medium text-xs shadow-sm transition-colors"
                  >
                    Retry
                  </button>
                </div>
              </div>
            );
          })()
        ) : activeTab === 'columns' ? (
          <ColumnsTab
            tabId={tabId}
            connectionId={connectionId}
            tableName={tableName}
            schemaName={schemaName}
            driver={driver}
            isDark={isDark}
            columns={columns}
            constraints={constraints}
            indexes={indexes}
            triggers={triggers}
            filterText={filterText}
            loadStructure={loadStructure}
            showStatus={showStatus}
            onStructureChanged={onStructureChanged}
            isAddModalOpen={isAddColumnModalOpen}
            onCloseAddModal={() => setIsAddColumnModalOpen(false)}
            onOpenAddModal={() => setIsAddColumnModalOpen(true)}
          />
        ) : activeTab === 'indexes' ? (
          <IndexesTab
            tabId={tabId}
            tableName={tableName}
            schemaName={schemaName}
            driver={driver}
            isDark={isDark}
            indexes={indexes}
            columns={columns}
            filterText={filterText}
            loadStructure={loadStructure}
            showStatus={showStatus}
            onStructureChanged={onStructureChanged}
            isAddModalOpen={isAddIndexModalOpen}
            onCloseAddModal={() => setIsAddIndexModalOpen(false)}
            onOpenAddModal={() => setIsAddIndexModalOpen(true)}
          />
        ) : activeTab === 'foreign-keys' ? (
          <ForeignKeysTab
            tabId={tabId}
            tableName={tableName}
            schemaName={schemaName}
            driver={driver}
            isDark={isDark}
            foreignKeys={foreignKeys}
            columns={columns}
            indexes={indexes}
            triggers={triggers}
            tableDdl={tableDdl}
            filterText={filterText}
            loadStructure={loadStructure}
            showStatus={showStatus}
            onStructureChanged={onStructureChanged}
            isAddModalOpen={isAddFkModalOpen}
            onCloseAddModal={() => setIsAddFkModalOpen(false)}
            onOpenAddModal={() => setIsAddFkModalOpen(true)}
          />
        ) : activeTab === 'constraints' ? (
          <ConstraintsTab
            tabId={tabId}
            tableName={tableName}
            schemaName={schemaName}
            driver={driver}
            isDark={isDark}
            constraints={constraints}
            columns={columns}
            indexes={indexes}
            triggers={triggers}
            filterText={filterText}
            loadStructure={loadStructure}
            showStatus={showStatus}
            onStructureChanged={onStructureChanged}
            isAddModalOpen={isAddConstraintModalOpen}
            onCloseAddModal={() => setIsAddConstraintModalOpen(false)}
            onOpenAddModal={() => setIsAddConstraintModalOpen(true)}
          />
        ) : activeTab === 'triggers' ? (
          <TriggersTab
            tabId={tabId}
            tableName={tableName}
            schemaName={schemaName}
            driver={driver}
            isDark={isDark}
            triggers={triggers}
            filterText={filterText}
            loadStructure={loadStructure}
            showStatus={showStatus}
            onStructureChanged={onStructureChanged}
            isAddModalOpen={isAddTriggerModalOpen}
            onCloseAddModal={() => setIsAddTriggerModalOpen(false)}
            onOpenAddModal={() => setIsAddTriggerModalOpen(true)}
          />
        ) : activeTab === 'ddl' ? (
          <SqlPreviewTab
            sql={fullDdl}
            connectionId={connectionId}
            tableName={tableName}
          />
        ) : null}
      </div>

      {/* DDL Standalone Modal */}
      {isDdlModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div
            ref={ddlModalRef}
            {...ddlModalDialogProps}
            aria-label={t('structure.tableDdlTitle', 'Table DDL — {{tableName}}', { tableName })}
            className="w-full max-w-2xl rounded-xl border border-line bg-panel text-text shadow-2xl flex flex-col max-h-[85vh] animate-in fade-in duration-150"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-line bg-sidebar">
              <div className="flex items-center space-x-2">
                <Code className="w-4 h-4 text-blue-500" />
                <h3 className="text-sm font-semibold">{t('structure.tableDdlTitle', 'Table DDL — {{tableName}}', { tableName })}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsDdlModalOpen(false)}
                aria-label={t('common.close', 'Close')}
                className="p-1 rounded transition-colors hover:bg-black/5 dark:hover:bg-white/10 text-muted hover:text-text"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 p-4 overflow-auto">
              <pre className="p-4 rounded font-mono text-xs overflow-auto select-text border border-line bg-grid text-blue-600 dark:text-blue-300 leading-relaxed">
                {fullDdl}
              </pre>
            </div>

            <div className="flex items-center justify-end space-x-2 px-4 py-3 border-t border-line bg-sidebar">
              <button
                type="button"
                onClick={() => handleCopyDdl()}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded text-xs font-medium border border-line bg-panel hover:bg-black/5 dark:hover:bg-white/10 text-text transition-colors"
              >
                {ddlModalCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span>{t('common.copied', 'Copied!')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-muted" />
                    <span>{t('structure.copySql', 'Copy SQL')}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setIsDdlModalOpen(false)}
                className="px-3 py-1.5 rounded text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Table-level Modals */}
      <DropTableModal
        isOpen={isDropTableModalOpen}
        onClose={() => setIsDropTableModalOpen(false)}
        connectionId={connectionId}
        tableName={tableName}
        schemaName={schemaName}
        databaseName={databaseName}
        driver={driver}
        onSuccess={() => {
          void useSchemaStore.getState().fetchSchema(connectionId, driver, schemaName);
          void useSchemaStore.getState().fetchSchemaTree(connectionId);
          onStructureChanged?.();
        }}
      />

      <RenameTableModal
        isOpen={isRenameTableModalOpen}
        onClose={() => setIsRenameTableModalOpen(false)}
        connectionId={connectionId}
        tableName={tableName}
        schemaName={schemaName}
        databaseName={databaseName}
        driver={driver}
        onSuccess={() => {
          void useSchemaStore.getState().fetchSchema(connectionId, driver, schemaName);
          void useSchemaStore.getState().fetchSchemaTree(connectionId);
          onStructureChanged?.();
        }}
      />

      <TableMaintenanceModal
        isOpen={isMaintenanceModalOpen}
        onClose={() => setIsMaintenanceModalOpen(false)}
        connectionId={connectionId}
        tableName={tableName}
        schemaName={schemaName}
        databaseName={databaseName}
        driver={driver}
      />
    </div>
  );
};
