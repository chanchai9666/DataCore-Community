import React from 'react';
import {
  Plus,
  FolderPlus,
  ChevronsDownUp,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AppTheme } from '../../types/theme';

export type ObjectTypeFilter = 'all' | 'table' | 'view' | 'routine';

export interface ObjectBrowserToolbarProps {
  theme?: AppTheme;
  onNewConnection?: () => void;
  onNewFolder: () => void;
  onCollapseAll: () => void;
  onRefreshAll: () => void;
  searchTerm: string;
  onSearchTermChange: (value: string) => void;
  trimmedSearch: string;
  matchCount: number | null;
  connectedConnectionCount: number;
  objectTypeFilter: ObjectTypeFilter;
  onObjectTypeFilterChange: (filter: ObjectTypeFilter) => void;
}

export const ObjectBrowserToolbar: React.FC<ObjectBrowserToolbarProps> = ({
  theme,
  onNewConnection,
  onNewFolder,
  onCollapseAll,
  onRefreshAll,
  searchTerm,
  onSearchTermChange,
  trimmedSearch,
  matchCount,
  connectedConnectionCount,
  objectTypeFilter,
  onObjectTypeFilterChange,
}) => {
  const { t } = useTranslation();

  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-1 border-b border-line">
        <span className="text-xs font-semibold text-text">Connections</span>
        <div className="flex items-center space-x-1">
          {onNewConnection && (
            <button
              type="button"
              title="Add New Connection"
              aria-label="Add Connection"
              className="p-1 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              onClick={onNewConnection}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            title="New Folder"
            aria-label="New Folder"
            data-testid="sidebar-new-folder-btn"
            className="p-1 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            onClick={onNewFolder}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={t('sidebar.collapseAll', 'Collapse All')}
            aria-label={t('sidebar.collapseAll', 'Collapse All')}
            data-testid="sidebar-collapse-all-btn"
            className="p-1 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            onClick={onCollapseAll}
          >
            <ChevronsDownUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Refresh All"
            aria-label="Refresh All"
            data-testid="sidebar-refresh-all-btn"
            className="p-1 rounded text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            onClick={onRefreshAll}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Search Input & Object Type Quick Filter */}
      <div className="p-2 border-b border-line space-y-1.5">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 absolute left-2 text-muted pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => onSearchTermChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchTerm) {
                e.stopPropagation();
                onSearchTermChange('');
              }
            }}
            placeholder={t('sidebar.filterPlaceholder', 'Filter objects...')}
            className={`w-full pl-7 ${searchTerm ? 'pr-12' : 'pr-2'} py-1 text-xs text-text placeholder-muted border focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus:border-accent ${
              theme === 'warm-paper'
                ? 'bg-[#faf6ef] border-[#b8ae9c] rounded focus:border-[#2c2a26]'
                : 'bg-panel border-line rounded'
            }`}
          />
          {trimmedSearch && matchCount !== null && (
            <span
              data-testid="sidebar-filter-match-count"
              className="absolute right-6 px-1 text-[10px] font-medium text-muted tabular-nums pointer-events-none"
            >
              {matchCount}
            </span>
          )}
          {searchTerm && (
            <button
              type="button"
              data-testid="sidebar-filter-clear-btn"
              onClick={() => onSearchTermChange('')}
              aria-label={t('common.clear', 'Clear')}
              title={t('common.clear', 'Clear')}
              className="absolute right-1.5 p-0.5 rounded text-muted hover:text-text transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        {(connectedConnectionCount > 0 || objectTypeFilter !== 'all') && (
          <div className="flex items-center gap-1" role="group" aria-label="Object type filter">
            {(
              [
                { key: 'all', label: t('sidebar.filterAll', 'All') },
                { key: 'table', label: t('sidebar.filterTables', 'Tables') },
                { key: 'view', label: t('sidebar.filterViews', 'Views') },
                { key: 'routine', label: t('sidebar.filterRoutines', 'Routines') },
              ] as const
            ).map((opt) => {
              const active = objectTypeFilter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  data-testid={`sidebar-type-filter-${opt.key}`}
                  aria-pressed={active}
                  onClick={() => onObjectTypeFilterChange(opt.key)}
                  className={`px-1.5 py-0.5 text-[10px] rounded font-medium transition-colors ${
                    active
                      ? 'bg-accent/15 text-accent border border-accent/40'
                      : 'text-muted hover:text-text hover:bg-black/5 dark:hover:bg-white/10 border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
};
