import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Search,
  X,
  Terminal,
  Table2,
  Database,
  PlusCircle,
  Code2,
  Sliders,
  Sparkles,
  FileDown,
  FileUp,
  Activity,
  History,
  Eye,
  Check,
  Copy,
  LayoutGrid,
  Languages,
  RefreshCw,
  Info,
  Palette,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { changeLanguage } from '../../i18n';
import { useConnectionStore } from '../../stores/connectionStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { useTabStore } from '../../stores/tabStore';
import { useSnippetStore } from '../../stores/snippetStore';
import { useShortcutStore, KEYMAP_PRESET_CONFIGS } from '../../stores/shortcutStore';
import { openTableTab, openQueryTab } from '../sidebar/tabHelpers';
import { dbApi } from '../../api/db';
import type { SchemaNode } from '../../types/db';
import {
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  isDarkTheme,
  type ThemePreference,
} from '../../types/theme';

export type CommandPaletteCategory = 'Actions' | 'Tables & Views' | 'Snippets & Templates' | 'Connections';

export interface TableItem {
  name: string;
  type: 'table' | 'view';
  schemaName?: string;
}

export interface CommandPaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  category: CommandPaletteCategory;
  macKeys?: string[];
  winKeys?: string[];
  icon?: React.ReactNode;
  badge?: string;
  onSelect: () => void;
  keywords?: string[];
}

export interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  // Handlers for commands
  onNewConnection?: () => void;
  onNewQuery?: () => void;
  onOpenTable?: (tableName: string, schemaName?: string) => void;
  onOpenTableList?: () => void;
  onOpenShortcuts?: () => void;
  onToggleTheme?: () => void;
  onSelectTheme?: (theme: ThemePreference) => void;
  onToggleSidebar?: () => void;
  onDuplicateTab?: () => void;
  onExportData?: () => void;
  onImportData?: () => void;
  onExportSql?: () => void;
  onImportSql?: () => void;
  onOpenHistory?: () => void;
  onOpenTransferMonitor?: () => void;
  onCheckUpdates?: () => void;
  onOpenAbout?: () => void;
  onSelectConnection?: (connectionId: string) => void;
  // For testing / overrides
  initialTables?: TableItem[];
  platform?: 'mac' | 'windows';
}

/**
 * Recursively extracts tables and views from SchemaNode tree.
 */
export function extractTablesAndViews(nodes: SchemaNode[], currentSchema?: string): TableItem[] {
  const result: TableItem[] = [];
  if (!nodes || !Array.isArray(nodes)) return result;

  for (const node of nodes) {
    const schema =
      node.schema_name ||
      node.schema ||
      (node.node_type === 'schema' ? node.name : currentSchema);

    if (node.node_type === 'table') {
      result.push({
        name: node.name,
        type: 'table',
        schemaName: schema,
      });
    } else if (node.node_type === 'view') {
      result.push({
        name: node.name,
        type: 'view',
        schemaName: schema,
      });
    }

    if (node.children && node.children.length > 0) {
      result.push(...extractTablesAndViews(node.children, schema));
    }
  }

  return result;
}

export function detectIsMac(platformOverride?: 'mac' | 'windows'): boolean {
  if (platformOverride) return platformOverride === 'mac';
  if (typeof navigator === 'undefined') return true;
  const platform = navigator.platform || '';
  const ua = navigator.userAgent || '';
  return /Mac|iPod|iPhone|iPad/i.test(platform) || /Mac/i.test(ua);
}

export interface FuzzyMatchResult {
  matched: boolean;
  score: number;
  indices: number[];
}

/**
 * Performs case-insensitive fuzzy subsequence matching and returns match indices + ranking score.
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatchResult {
  if (!query) return { matched: true, score: 0, indices: [] };
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  const indices: number[] = [];
  let qi = 0;
  let score = 0;

  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      if (indices.length > 0 && indices[indices.length - 1] === i - 1) {
        score += 5;
      }
      if (i === 0 || /[\s._:/-]/.test(t[i - 1])) {
        score += 4;
      }
      if (target[i] === query[qi]) {
        score += 1;
      }
      indices.push(i);
      qi += 1;
    }
  }

  if (qi < q.length) {
    return { matched: false, score: -Infinity, indices: [] };
  }

  score -= (t.length - q.length) * 0.1;
  return { matched: true, score, indices };
}

function renderHighlightedText(text: string, indices?: number[]): React.ReactNode {
  if (!indices || indices.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let i = 0;

  while (i < indices.length) {
    const start = indices[i];
    let end = start;
    while (i + 1 < indices.length && indices[i + 1] === end + 1) {
      i += 1;
      end = indices[i];
    }
    if (start > cursor) {
      parts.push(text.slice(cursor, start));
    }
    parts.push(
      <mark
        key={`${start}-${end}`}
        className="bg-accent/25 text-accent font-semibold rounded-[2px] px-[1px]"
      >
        {text.slice(start, end + 1)}
      </mark>
    );
    cursor = end + 1;
    i += 1;
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return <>{parts}</>;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  onNewConnection,
  onNewQuery,
  onOpenTable,
  onOpenTableList,
  onOpenShortcuts,
  onToggleTheme,
  onSelectTheme,
  onToggleSidebar,
  onDuplicateTab,
  onExportData,
  onImportData,
  onExportSql,
  onImportSql,
  onOpenHistory,
  onOpenTransferMonitor,
  onCheckUpdates,
  onOpenAbout,
  onSelectConnection,
  initialTables,
  platform,
}) => {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [tables, setTables] = useState<TableItem[]>(initialTables || []);
  const [isLoadingTables, setIsLoadingTables] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const isMac = useMemo(() => detectIsMac(platform), [platform]);

  const connections = useConnectionStore((s) => s.connections);
  const activeConnectionId = useConnectionStore((s) => s.activeConnectionId);
  const setActiveConnection = useConnectionStore((s) => s.setActiveConnection);
  const activeTabConnectionId = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.connectionId
  );
  const snippets = useSnippetStore((s) => s.snippets);
  const preset = useShortcutStore((s) => s.preset);

  const resolvedConnectionId = activeTabConnectionId ?? activeConnectionId;

  const activeConnection = useMemo(() => {
    return connections.find((c) => c.id === resolvedConnectionId);
  }, [connections, resolvedConnectionId]);

  // Fetch tables & views when modal opens and connection is active
  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }

    if (initialTables) {
      setTables(initialTables);
      return;
    }

    if (!resolvedConnectionId) {
      setTables([]);
      return;
    }

    const cachedTree = useSchemaStore.getState().schemaTrees?.[resolvedConnectionId];
    if (cachedTree && cachedTree.length > 0) {
      setTables(extractTablesAndViews(cachedTree));
      setIsLoadingTables(false);
      return;
    }

    let isMounted = true;
    setIsLoadingTables(true);

    dbApi
      .getSchemaTree(resolvedConnectionId)
      .then((tree) => {
        if (isMounted) {
          setTables(extractTablesAndViews(tree));
        }
      })
      .catch(() => {
        if (isMounted) {
          setTables([]);
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingTables(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, resolvedConnectionId, initialTables]);

  // Focus input automatically on open
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    }
  }, [isOpen]);

  // Reset selected index when query changes
  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  // Construct all raw items
  const allItems: CommandPaletteItem[] = useMemo(() => {
    const items: CommandPaletteItem[] = [];

    // 1. Actions / Commands
    items.push({
      id: 'action-new-query',
      title: t('dialogs.cmdNewQueryTitle', 'New SQL Query Tab'),
      subtitle: activeConnection
        ? t('dialogs.cmdNewQueryConnSub', 'Editor for {{name}}', { name: activeConnection.name })
        : t('dialogs.cmdNewQuerySub', 'Open SQL query editor'),
      category: 'Actions',
      macKeys: ['⌘', 'T'],
      winKeys: ['Ctrl', 'T'],
      icon: <Code2 className="w-4 h-4 text-accent" />,
      keywords: ['sql', 'query', 'tab', 'editor', 'script', 'console'],
      onSelect: () => {
        onNewQuery?.();
      },
    });

    items.push({
      id: 'action-new-connection',
      title: t('dialogs.cmdNewConnTitle', 'New Database Connection'),
      subtitle: t('dialogs.cmdNewConnSub', 'Connect to SQLite, PostgreSQL, MySQL, MariaDB, DuckDB, or MSSQL'),
      category: 'Actions',
      macKeys: ['⌘', 'N'],
      winKeys: ['Ctrl', 'N'],
      icon: <PlusCircle className="w-4 h-4 text-emerald-500" />,
      keywords: ['connect', 'add', 'database', 'host', 'new', 'server'],
      onSelect: () => {
        onNewConnection?.();
      },
    });

    items.push({
      id: 'action-shortcuts',
      title: t('dialogs.cmdShortcutsTitle', 'Keyboard Shortcuts Cheat Sheet'),
      subtitle: t('dialogs.cmdShortcutsSub', 'View all shortcut keys and keybindings'),
      category: 'Actions',
      macKeys: ['⌘', '⇧', '/'],
      winKeys: ['Ctrl', 'Shift', '/'],
      icon: <Terminal className="w-4 h-4 text-purple-400" />,
      keywords: ['help', 'keys', 'cheat', 'hotkeys', 'shortcuts', 'bindings'],
      onSelect: () => {
        onOpenShortcuts?.();
      },
    });

    items.push({
      id: 'action-toggle-theme',
      title: t('dialogs.cmdToggleThemeTitle', 'Toggle Color Theme'),
      subtitle: t('dialogs.cmdToggleThemeSub', 'Switch between Dark and Light appearance'),
      category: 'Actions',
      macKeys: ['⌘', '⇧', 'T'],
      winKeys: ['Ctrl', 'Shift', 'T'],
      icon: <Sparkles className="w-4 h-4 text-amber-400" />,
      keywords: ['dark', 'light', 'appearance', 'mode', 'theme', 'color'],
      onSelect: () => {
        onToggleTheme?.();
      },
    });

    for (const themeOpt of THEME_OPTIONS) {
      const themeLabel = t(themeOpt.labelKey, themeOpt.fallbackLabel);
      items.push({
        id: `action-theme-${themeOpt.id}`,
        title: `Theme: ${themeLabel}`,
        subtitle: t(themeOpt.descriptionKey, themeOpt.fallbackDescription),
        category: 'Actions',
        icon: <Palette className="w-4 h-4 text-amber-400" />,
        keywords: ['theme', 'appearance', 'color', themeOpt.id, themeOpt.fallbackLabel.toLowerCase()],
        onSelect: () => {
          if (onSelectTheme) {
            onSelectTheme(themeOpt.id);
          } else {
            if (typeof document !== 'undefined') {
              document.documentElement.classList.toggle('dark', isDarkTheme(themeOpt.id));
              if (
                themeOpt.id === 'warm-paper' ||
                themeOpt.id === 'midnight-cassette' ||
                themeOpt.id === 'terracotta-zine'
              ) {
                document.documentElement.setAttribute('data-theme', themeOpt.id);
                document.body.setAttribute('data-theme', themeOpt.id);
              } else {
                document.documentElement.removeAttribute('data-theme');
                document.body.removeAttribute('data-theme');
              }
            }
            try {
              localStorage.setItem(THEME_STORAGE_KEY, themeOpt.id);
            } catch {
              // ignore storage errors
            }
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('datacore:select-theme', { detail: { theme: themeOpt.id } })
              );
            }
          }
        },
      });
    }

    items.push({
      id: 'action-toggle-language',
      title: t('dialogs.toggleLanguageCommand', 'Toggle Language / สลับภาษา'),
      subtitle: i18n.language?.startsWith('th') ? 'Switch to English' : 'เปลี่ยนเป็นภาษาไทย (Thai)',
      category: 'Actions',
      icon: <Languages className="w-4 h-4 text-emerald-400" />,
      keywords: ['language', 'locale', 'translate', 'thai', 'english', 'ภาษา', 'ไทย'],
      onSelect: () => {
        const nextLang = i18n.language?.startsWith('th') ? 'en' : 'th';
        changeLanguage(nextLang);
        onClose();
      },
    });

    items.push({
      id: 'action-toggle-sidebar',
      title: t('dialogs.cmdToggleSidebarTitle', 'Toggle Sidebar Visibility'),
      subtitle: t('dialogs.cmdToggleSidebarSub', 'Show or hide the database tree sidebar'),
      category: 'Actions',
      macKeys: ['⌘', 'B'],
      winKeys: ['Ctrl', 'B'],
      icon: <Sliders className="w-4 h-4 text-blue-400" />,
      keywords: ['sidebar', 'navigation', 'hide', 'show', 'toggle', 'panel', 'tree'],
      onSelect: () => {
        if (onToggleSidebar) {
          onToggleSidebar();
        } else if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('datacore:toggle-sidebar'));
        }
      },
    });

    items.push({
      id: 'action-duplicate-tab',
      title: t('dialogs.cmdDuplicateTabTitle', 'Duplicate Active Tab'),
      subtitle: t('dialogs.cmdDuplicateTabSub', 'Clone current query editor or table tab'),
      category: 'Actions',
      macKeys: ['⌘', 'D'],
      winKeys: ['Ctrl', 'D'],
      icon: <Copy className="w-4 h-4 text-sky-400" />,
      keywords: ['clone', 'copy', 'duplicate', 'tab'],
      onSelect: () => {
        onDuplicateTab?.();
      },
    });

    items.push({
      id: 'action-table-list',
      title: t('dialogs.cmdTableListTitle', 'Table Management & Summary'),
      subtitle: t('dialogs.cmdTableListSub', 'Inspect table sizes, row counts, and structural metadata'),
      category: 'Actions',
      icon: <LayoutGrid className="w-4 h-4 text-teal-400" />,
      keywords: ['tables', 'views', 'metadata', 'statistics', 'sizes', 'summary'],
      onSelect: () => {
        onOpenTableList?.();
      },
    });

    items.push({
      id: 'action-export-data',
      title: t('dialogs.cmdExportDataTitle', 'Export Data'),
      subtitle: t('dialogs.cmdExportDataSub', 'Export tables or query results to CSV, JSON, or NDJSON'),
      category: 'Actions',
      icon: <FileDown className="w-4 h-4 text-green-500" />,
      keywords: ['export', 'csv', 'json', 'save', 'download', 'dump'],
      onSelect: () => {
        onExportData?.();
      },
    });

    items.push({
      id: 'action-import-data',
      title: t('dialogs.cmdImportDataTitle', 'Import Data'),
      subtitle: t('dialogs.cmdImportDataSub', 'Load CSV or JSON files into database with column mappings'),
      category: 'Actions',
      icon: <FileUp className="w-4 h-4 text-cyan-500" />,
      keywords: ['import', 'csv', 'json', 'upload', 'load'],
      onSelect: () => {
        onImportData?.();
      },
    });

    items.push({
      id: 'action-export-sql',
      title: t('dialogs.cmdExportSqlTitle', 'Export SQL Backup'),
      subtitle: t('dialogs.cmdExportSqlSub', 'Generate SQL DDL and INSERT statements dump'),
      category: 'Actions',
      icon: <Database className="w-4 h-4 text-blue-500" />,
      keywords: ['backup', 'dump', 'sql', 'export', 'archive', 'ddl'],
      onSelect: () => {
        onExportSql?.();
      },
    });

    items.push({
      id: 'action-import-sql',
      title: t('dialogs.cmdImportSqlTitle', 'Import SQL Script'),
      subtitle: t('dialogs.cmdImportSqlSub', 'Execute SQL dump files or migration scripts'),
      category: 'Actions',
      icon: <FileUp className="w-4 h-4 text-indigo-400" />,
      keywords: ['restore', 'import', 'sql', 'script', 'migration', 'run'],
      onSelect: () => {
        onImportSql?.();
      },
    });

    items.push({
      id: 'action-query-history',
      title: t('dialogs.cmdQueryHistoryTitle', 'SQL History & Snippets'),
      subtitle: t('dialogs.cmdQueryHistorySub', 'Search recent SQL executions and reusable snippet templates'),
      category: 'Actions',
      icon: <History className="w-4 h-4 text-cyan-400" />,
      keywords: ['snippets', 'history', 'templates', 'sql', 'queries', 'favorite'],
      onSelect: () => {
        onOpenHistory?.();
      },
    });

    items.push({
      id: 'action-transfer-monitor',
      title: t('dialogs.cmdTransferMonitorTitle', 'Transfer Monitor Dashboard'),
      subtitle: t('dialogs.cmdTransferMonitorSub', 'Monitor real-time export/import throughput, ETA, and cancel transfers'),
      category: 'Actions',
      icon: <Activity className="w-4 h-4 text-blue-400" />,
      keywords: ['transfer', 'export', 'import', 'monitor', 'speed', 'eta', 'cancel'],
      onSelect: () => {
        onOpenTransferMonitor?.();
      },
    });

    items.push({
      id: 'action-switch-keymap-preset',
      title: t('dialogs.cmdSwitchKeymapTitle', 'Switch Keyboard Shortcut Preset'),
      subtitle: t('dialogs.cmdSwitchKeymapSub', {
        name: KEYMAP_PRESET_CONFIGS[useShortcutStore.getState().preset]?.name || 'DataCore',
        defaultValue: `Current: ${KEYMAP_PRESET_CONFIGS[useShortcutStore.getState().preset]?.name || 'DataCore'} (DataCore, TablePlus, DataGrip, VS Code)`,
      }),
      category: 'Actions',
      icon: <Sliders className="w-4 h-4 text-pink-400" />,
      keywords: ['preset', 'keymap', 'shortcuts', 'keyboard', 'tableplus', 'datagrip', 'vscode'],
      onSelect: () => {
        onOpenShortcuts?.();
      },
    });

    if (onCheckUpdates) {
      items.push({
        id: 'action-check-updates',
        title: t('dialogs.cmdCheckUpdatesTitle', 'Check for Updates...'),
        subtitle: t('dialogs.cmdCheckUpdatesSub', 'Check for new releases, changelogs, and update app'),
        category: 'Actions',
        icon: <RefreshCw className="w-4 h-4 text-sky-400" />,
        keywords: ['update', 'check for updates', 'version', 'upgrade', 'release'],
        onSelect: () => {
          onCheckUpdates();
        },
      });
    }

    if (onOpenAbout) {
      items.push({
        id: 'action-about',
        title: t('dialogs.cmdAboutTitle', 'About DataCore Community...'),
        subtitle: t('dialogs.cmdAboutSub', 'Version, supported databases, and project information'),
        category: 'Actions',
        icon: <Info className="w-4 h-4 text-blue-400" />,
        keywords: ['about', 'version', 'info', 'datacore', 'github'],
        onSelect: () => {
          onOpenAbout();
        },
      });
    }

    // 2. Tables & Views
    for (const table of tables) {
      const isView = table.type === 'view';
      const schemaPrefix = table.schemaName ? `${table.schemaName}.` : '';
      const displayTitle = `${schemaPrefix}${table.name}`;

      items.push({
        id: `table-${table.schemaName || 'default'}-${table.name}`,
        title: displayTitle,
        subtitle: isView
          ? table.schemaName
            ? t('dialogs.cmdViewInSchemaSub', 'View in {{schema}} • Press Enter to open', { schema: table.schemaName })
            : t('dialogs.cmdViewSub', 'View • Press Enter to open')
          : table.schemaName
          ? t('dialogs.cmdTableInSchemaSub', 'Table in {{schema}} • Press Enter to view records', { schema: table.schemaName })
          : t('dialogs.cmdTableSub', 'Table • Press Enter to view records'),
        category: 'Tables & Views',
        icon: isView ? (
          <Eye className="w-4 h-4 text-purple-400" />
        ) : (
          <Table2 className="w-4 h-4 text-blue-400" />
        ),
        badge: isView ? 'VIEW' : 'TABLE',
        keywords: [table.name, table.schemaName || '', table.type, 'table', 'grid', 'data'],
        onSelect: () => {
          if (onOpenTable) {
            onOpenTable(table.name, table.schemaName);
          } else if (resolvedConnectionId) {
            openTableTab({
              connectionId: resolvedConnectionId,
              tableName: table.name,
              schemaName: table.schemaName,
            });
          }
        },
      });
    }

    // 3. Snippets & SQL Templates (prioritize context-matching queries)
    const sortedSnippets = [...snippets].sort((a, b) => {
      const aMatch = Number(Boolean(a.connectionId && a.connectionId === resolvedConnectionId));
      const bMatch = Number(Boolean(b.connectionId && b.connectionId === resolvedConnectionId));
      if (bMatch !== aMatch) return bMatch - aMatch;
      return Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
    });
    for (const snip of sortedSnippets) {
      const targetConnId = snip.connectionId || resolvedConnectionId;
      const targetConn = connections.find((c) => c.id === targetConnId);
      items.push({
        id: `snippet-${snip.id}`,
        title: snip.title,
        subtitle: `${snip.description || snip.sql.slice(0, 60)} • ${t('dialogs.cmdPressEnterOpenEditor', 'Press Enter to open in editor')}`,
        category: 'Snippets & Templates',
        icon: <Code2 className="w-4 h-4 text-emerald-400" />,
        badge: snip.scope === 'database' && snip.database ? snip.database : 'SAVED',
        keywords: [snip.title, snip.description || '', snip.sql, snip.database || '', 'snippet', 'sql', 'template', 'query'],
        onSelect: () => {
          if (targetConnId) {
            openQueryTab({
              connectionId: targetConnId,
              connectionName: targetConn?.name,
              driver: targetConn?.driver,
              ...(snip.database ? { databaseName: snip.database } : {}),
              initialQuery: snip.sql,
              savedQueryId: snip.id,
              tabTitle: snip.title,
            });
          }
        },
      });
    }

    // 3. Connections
    for (const conn of connections) {
      const isActive = conn.id === resolvedConnectionId;
      items.push({
        id: `conn-${conn.id}`,
        title: conn.name,
        subtitle: `${conn.driver.toUpperCase()} • ${conn.database || 'database'}${
          conn.host ? ` @ ${conn.host}` : ''
        }`,
        category: 'Connections',
        icon: (
          <Database
            className={`w-4 h-4 ${isActive ? 'text-emerald-400' : 'text-muted'}`}
          />
        ),
        badge: isActive ? 'ACTIVE' : conn.driver.toUpperCase(),
        keywords: [conn.name, conn.driver, conn.database || '', conn.host || '', 'database', 'connection'],
        onSelect: () => {
          if (onSelectConnection) {
            onSelectConnection(conn.id);
          } else {
            setActiveConnection(conn.id);
          }
        },
      });
    }

    return items;
  }, [
    activeConnection,
    connections,
    resolvedConnectionId,
    tables,
    onNewQuery,
    onNewConnection,
    onOpenShortcuts,
    onToggleTheme,
    onSelectTheme,
    onToggleSidebar,
    onDuplicateTab,
    onOpenTableList,
    onExportData,
    onImportData,
    onExportSql,
    onImportSql,
    onOpenHistory,
    onOpenTransferMonitor,
    onOpenTable,
    onSelectConnection,
    setActiveConnection,
    snippets,
    preset,
    t,
    i18n.language,
  ]);

  // Filtering & Search
  const { filteredItems, categoriesWithItems, titleMatchIndices } = useMemo(() => {
    let cleanQuery = query.trim();
    let categoryFilter: CommandPaletteCategory | null = null;

    // Check query prefix commands
    if (cleanQuery.startsWith('>')) {
      categoryFilter = 'Actions';
      cleanQuery = cleanQuery.slice(1).trim();
    } else if (cleanQuery.startsWith('@') || cleanQuery.startsWith('#')) {
      categoryFilter = 'Tables & Views';
      cleanQuery = cleanQuery.slice(1).trim();
    } else if (cleanQuery.startsWith('$') || cleanQuery.startsWith('!')) {
      categoryFilter = 'Snippets & Templates';
      cleanQuery = cleanQuery.slice(1).trim();
    } else if (cleanQuery.startsWith('/') || cleanQuery.startsWith(':')) {
      categoryFilter = 'Connections';
      cleanQuery = cleanQuery.slice(1).trim();
    }

    let results = allItems;
    if (categoryFilter) {
      results = results.filter((item) => item.category === categoryFilter);
    }

    const matchIndicesMap = new Map<string, number[]>();
    const scoreMap = new Map<string, number>();

    if (cleanQuery) {
      const scored: CommandPaletteItem[] = [];
      for (const item of results) {
        const titleRes = fuzzyMatch(cleanQuery, item.title);
        const subRes = item.subtitle ? fuzzyMatch(cleanQuery, item.subtitle) : null;
        const catRes = fuzzyMatch(cleanQuery, item.category);
        let bestKeyScore = -Infinity;
        if (item.keywords) {
          for (const kw of item.keywords) {
            const kr = fuzzyMatch(cleanQuery, kw);
            if (kr.matched && kr.score > bestKeyScore) {
              bestKeyScore = kr.score;
            }
          }
        }

        const bestScore = Math.max(
          titleRes.matched ? titleRes.score + 20 : -Infinity,
          subRes?.matched ? subRes.score : -Infinity,
          catRes.matched ? catRes.score : -Infinity,
          bestKeyScore
        );

        if (bestScore > -Infinity) {
          scored.push(item);
          scoreMap.set(item.id, bestScore);
          if (titleRes.matched) {
            matchIndicesMap.set(item.id, titleRes.indices);
          }
        }
      }
      results = scored;
    }

    // Group by category order
    const categoryOrder: CommandPaletteCategory[] = [
      'Actions',
      'Tables & Views',
      'Snippets & Templates',
      'Connections',
    ];

    const grouped: { category: CommandPaletteCategory; items: CommandPaletteItem[] }[] = [];
    const flat: CommandPaletteItem[] = [];

    for (const cat of categoryOrder) {
      const itemsInCat = results.filter((i) => i.category === cat);
      if (cleanQuery) {
        itemsInCat.sort((a, b) => (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0));
      }
      if (itemsInCat.length > 0) {
        grouped.push({ category: cat, items: itemsInCat });
        flat.push(...itemsInCat);
      }
    }

    return {
      filteredItems: flat,
      categoriesWithItems: grouped,
      titleMatchIndices: matchIndicesMap,
    };
  }, [allItems, query]);

  // Scroll active item into view
  useEffect(() => {
    const activeEl = itemRefs.current[selectedIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({
        block: 'nearest',
      });
    }
  }, [selectedIndex]);

  // Handle keyboard navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          filteredItems.length === 0 ? 0 : (prev + 1) % filteredItems.length
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          filteredItems.length === 0
            ? 0
            : (prev - 1 + filteredItems.length) % filteredItems.length
        );
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const selectedItem = filteredItems[selectedIndex];
        if (selectedItem) {
          selectedItem.onSelect();
          onClose();
        }
      }
    },
    [filteredItems, selectedIndex, onClose]
  );

  const renderKeyBadges = (item: CommandPaletteItem) => {
    const keys = isMac ? item.macKeys : item.winKeys;
    if (!keys || keys.length === 0) return null;

    return (
      <div className="flex items-center gap-1 shrink-0">
        {keys.map((k, i) => (
          <kbd
            key={i}
            className="px-1.5 py-0.5 min-w-[18px] text-center text-[10px] font-mono font-medium rounded bg-panel/80 text-muted border border-line shadow-sm"
          >
            {k}
          </kbd>
        ))}
      </div>
    );
  };

  const activeItem = filteredItems[selectedIndex];
  const activeDescendantId = activeItem ? `command-palette-option-${activeItem.id}` : undefined;

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-testid="command-palette-overlay"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] transition-opacity"
        />
        <Dialog.Content
          data-testid="command-palette-modal"
          role="dialog"
          aria-label={t('dialogs.commandPalette', 'Command Palette')}
          onKeyDown={handleKeyDown}
          className="fixed left-1/2 top-[15%] -translate-x-1/2 z-50 w-full max-w-2xl flex flex-col rounded-lg border border-line bg-panel text-text shadow-[var(--shadow-popover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent overflow-hidden animate-in fade-in duration-100"
        >
          <Dialog.Title className="sr-only">
            {t('dialogs.commandPalette', 'Command Palette')}
          </Dialog.Title>
          <Dialog.Description className="sr-only">
            {t('dialogs.commandPlaceholder', 'Type a command, table name, or database...')}
          </Dialog.Description>
          {/* Header Search Box */}
          <div className="flex items-center px-3.5 py-2.5 border-b border-line gap-2.5 bg-sidebar/40">
            <Search className="w-4 h-4 text-muted shrink-0" />
            <input
              ref={inputRef}
              data-testid="command-palette-input"
              type="text"
              role="combobox"
              aria-expanded={isOpen}
              aria-controls="command-palette-listbox"
              aria-activedescendant={activeDescendantId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('dialogs.commandPlaceholder', 'Type a command, table name, or database...')}
              className="w-full bg-transparent text-sm text-text placeholder:text-muted/60 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              autoComplete="off"
              autoCorrect="off"
              spellCheck="false"
            />
            {query ? (
              <button
                type="button"
                data-testid="command-palette-clear-btn"
                onClick={() => setQuery('')}
                className="p-1 rounded text-muted hover:text-text hover:bg-sel/40 transition-colors"
                title={t('common.clear', 'Clear')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono text-muted rounded bg-panel border border-line shrink-0">
                ESC
              </kbd>
            )}
          </div>

          {/* Quick Filter Filter Pills */}
          <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-line/60 bg-sidebar/20 text-[11px] overflow-x-auto select-none">
            <span className="text-muted/70 text-[10px] font-medium mr-1 uppercase tracking-wider">
              {t('dialogs.filterLabel', 'Filter:')}
            </span>
            <button
              type="button"
              data-testid="filter-pill-all"
              onClick={() => setQuery('')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                !query.startsWith('>') && !query.startsWith('@') && !query.startsWith('/') && !query.startsWith('$')
                  ? 'bg-accent/15 text-accent font-medium'
                  : 'text-muted hover:text-text hover:bg-panel'
              }`}
            >
              {t('dialogs.categoryAll', 'All')}
            </button>
            <button
              type="button"
              data-testid="filter-pill-actions"
              onClick={() => setQuery('> ')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                query.startsWith('>')
                  ? 'bg-accent/15 text-accent font-medium'
                  : 'text-muted hover:text-text hover:bg-panel'
              }`}
            >
              &gt; {t('dialogs.paletteCatActions', 'Actions')}
            </button>
            <button
              type="button"
              data-testid="filter-pill-tables"
              onClick={() => setQuery('@ ')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                query.startsWith('@') || query.startsWith('#')
                  ? 'bg-accent/15 text-accent font-medium'
                  : 'text-muted hover:text-text hover:bg-panel'
              }`}
            >
              @ {t('dialogs.palettePillTables', 'Tables')}
            </button>
            <button
              type="button"
              data-testid="filter-pill-snippets"
              onClick={() => setQuery('$ ')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                query.startsWith('$') || query.startsWith('!')
                  ? 'bg-accent/15 text-accent font-medium'
                  : 'text-muted hover:text-text hover:bg-panel'
              }`}
            >
              $ {t('dialogs.palettePillSnippets', 'Snippets')}
            </button>
            <button
              type="button"
              data-testid="filter-pill-connections"
              onClick={() => setQuery('/ ')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                query.startsWith('/') || query.startsWith(':')
                  ? 'bg-accent/15 text-accent font-medium'
                  : 'text-muted hover:text-text hover:bg-panel'
              }`}
            >
              / {t('dialogs.paletteCatConnections', 'Connections')}
            </button>
          </div>

          {/* Results List Area */}
          <div
            ref={listRef}
            id="command-palette-listbox"
            role="listbox"
            aria-label={t('dialogs.commandPalette', 'Command Palette')}
            data-testid="command-palette-results"
            className="max-h-[55vh] overflow-y-auto p-1.5 space-y-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {isLoadingTables && (
              <div className="px-3 py-1.5 text-xs text-muted/70 animate-pulse flex items-center gap-1.5">
                <Table2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t('dialogs.loadingTables', 'Loading tables from active database...')}</span>
              </div>
            )}

            {filteredItems.length === 0 ? (
              <div
                data-testid="command-palette-empty"
                className="py-10 px-4 text-center select-none"
              >
                <Search className="w-8 h-8 mx-auto mb-2 text-muted/30 stroke-1" />
                <p className="text-sm font-medium text-text">
                  {t('dialogs.noMatchingCommands', 'No matching commands or tables found')}
                </p>
                <p className="text-xs text-muted mt-1">
                  {t('dialogs.noMatchingCommandsDesc', 'Try searching for another keyword or check active connection')}
                </p>
              </div>
            ) : (
              categoriesWithItems.map((group) => {
                const categoryLabel =
                  group.category === 'Actions'
                    ? t('dialogs.paletteCatActions', 'Actions')
                    : group.category === 'Tables & Views'
                    ? t('dialogs.paletteCatTablesViews', 'Tables & Views')
                    : group.category === 'Snippets & Templates'
                    ? t('dialogs.paletteCatSnippetsTemplates', 'Snippets & Templates')
                    : t('dialogs.paletteCatConnections', 'Connections');
                return (
                  <div key={group.category} data-testid={`palette-category-${group.category}`}>
                    <div className="px-2.5 py-1 text-[10px] font-semibold text-muted/80 uppercase tracking-wider flex items-center justify-between">
                      <span>{categoryLabel}</span>
                      <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-sidebar border border-line text-muted">
                        {group.items.length}
                      </span>
                    </div>

                    <div className="space-y-0.5 mt-0.5">
                      {group.items.map((item) => {
                        const globalIndex = filteredItems.findIndex((fi) => fi.id === item.id);
                        const isSelected = globalIndex === selectedIndex;

                        return (
                          <button
                            key={item.id}
                            id={`command-palette-option-${item.id}`}
                            role="option"
                            ref={(el) => {
                              itemRefs.current[globalIndex] = el;
                            }}
                            type="button"
                            data-testid={`palette-item-${item.id}`}
                            aria-selected={isSelected}
                            onClick={() => {
                              item.onSelect();
                              onClose();
                            }}
                            onMouseEnter={() => setSelectedIndex(globalIndex)}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-left transition-colors cursor-pointer group ${
                              isSelected
                                ? 'bg-sel text-text font-medium shadow-sm'
                                : 'hover:bg-sel/40 text-text'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 pr-2">
                              <span className="shrink-0">{item.icon}</span>
                              <div className="flex flex-col min-w-0">
                                <span className="text-sm truncate leading-snug">
                                  {titleMatchIndices.get(item.id)?.length ? (
                                    <>
                                      <span className="sr-only">{item.title}</span>
                                      <span aria-hidden="true">
                                        {renderHighlightedText(item.title, titleMatchIndices.get(item.id))}
                                      </span>
                                    </>
                                  ) : (
                                    item.title
                                  )}
                                </span>
                                {item.subtitle && (
                                  <span className="text-xs text-muted truncate leading-tight">
                                    {item.subtitle}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {item.badge && (
                                <span
                                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                                    item.badge === 'ACTIVE'
                                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500 font-semibold flex items-center gap-1'
                                      : 'border-line bg-sidebar/80 text-muted'
                                  }`}
                                >
                                  {item.badge === 'ACTIVE' && <Check className="w-2.5 h-2.5" />}
                                  {item.badge}
                                </span>
                              )}
                              {renderKeyBadges(item)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer Bar with Keyboard Navigation Hints */}
          <div className="flex items-center justify-between px-3.5 py-2 border-t border-line bg-sidebar/50 text-[11px] text-muted select-none">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <kbd className="px-1 py-0.5 rounded bg-panel border border-line font-mono text-[10px]">
                  ↑
                </kbd>
                <kbd className="px-1 py-0.5 rounded bg-panel border border-line font-mono text-[10px]">
                  ↓
                </kbd>
                <span>{t('dialogs.hintToNavigate', 'to navigate')}</span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1 py-0.5 rounded bg-panel border border-line font-mono text-[10px]">
                  ↵
                </kbd>
                <span>{t('dialogs.hintToSelect', 'to select')}</span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1 py-0.5 rounded bg-panel border border-line font-mono text-[10px]">
                  esc
                </kbd>
                <span>{t('dialogs.hintToClose', 'to close')}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-muted/80">
                {activeConnection
                  ? t('dialogs.activeConnectionLabel', 'Active: {{name}}', { name: activeConnection.name })
                  : t('dialogs.noConnectionActive', 'No connection active')}
              </span>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default CommandPaletteModal;
