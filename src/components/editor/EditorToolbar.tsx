import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppSelect } from '../common/AppSelect';
import {
  Play,
  Square,
  Check,
  RotateCcw,
  Loader2,
  History,
  Bookmark,
  BookmarkPlus,
  Activity,
  Zap,
  ShieldCheck,
  AlignLeft,
  Columns2,
  Rows2,
  Layers,
  AlertTriangle,
  Database,
  ChevronDown,
  Wrench,
  Clock,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SafeLimitOption } from '../../utils/sqlLimitHelper';

export interface EditorToolbarProps {
  isRunning: boolean;
  autoCommit: boolean;
  isConnected?: boolean;
  isConnecting?: boolean;
  safeLimit?: SafeLimitOption;
  onChangeSafeLimit?: (limit: SafeLimitOption) => void;
  isLimitedActive?: boolean;
  executionTimeMs?: number | null;
  rowCount?: number | null;
  rowsAffected?: number | null;
  errorMessage?: string | null;
  onRun: () => void;
  onRunAll?: () => void;
  hasSelection?: boolean;
  onCancel: () => void;
  onToggleAutoCommit: (enabled: boolean) => void;
  onCommit: () => void;
  onRollback: () => void;
  onOpenHistory?: () => void;
  onOpenSnippets?: () => void;
  onSaveQuery?: () => void;
  isSavedQuery?: boolean;
  onExplain?: (analyze: boolean) => void;
  onFormat?: () => void;
  splitDirection?: 'vertical' | 'horizontal';
  onToggleSplit?: () => void;
  databaseName?: string;
  availableDatabases?: string[];
  onChangeDatabase?: (db: string) => void;
}

interface ToolbarDropdownProps {
  testId: string;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  minWidth?: number;
  triggerClassName?: string;
  triggerStyle?: React.CSSProperties;
  triggerContent: React.ReactNode;
  children: (close: () => void) => React.ReactNode;
}

const ToolbarDropdown: React.FC<ToolbarDropdownProps> = ({
  testId,
  ariaLabel,
  title,
  disabled = false,
  minWidth = 200,
  triggerClassName,
  triggerStyle,
  triggerContent,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePos = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const left = Math.max(8, Math.min(rect.left, vw - minWidth - 8));
    setPos({ top: rect.bottom + 4, left });
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleViewportChange = () => setOpen(false);

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [open, minWidth]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  const close = () => setOpen(false);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        disabled={disabled}
        onClick={() => {
          if (!disabled) {
            if (!open) updatePos();
            setOpen((prev) => !prev);
          }
        }}
        className={triggerClassName}
        style={triggerStyle}
      >
        {triggerContent}
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{
              position: 'fixed',
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              minWidth: `${minWidth}px`,
              backgroundColor: 'var(--bg-panel, #ffffff)',
              color: 'var(--text-primary, #1c1c1e)',
              border: '1px solid var(--border-color, #d6d6da)',
              borderRadius: '8px',
              boxShadow: '0 10px 25px rgba(0, 0, 0, 0.16)',
              padding: '4px',
              zIndex: 9999,
              fontSize: '12px',
            }}
          >
            {children(close)}
          </div>,
          document.body
        )}
    </>
  );
};

const menuItemClass = 'hover:bg-accent/10 transition-colors';

const menuItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  width: '100%',
  padding: '6px 8px',
  borderRadius: '5px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--text-primary, #1c1c1e)',
  fontSize: '12px',
  textAlign: 'left',
  cursor: 'pointer',
};

const menuGroupLabelStyle: React.CSSProperties = {
  padding: '4px 8px 2px',
  fontSize: '11px',
  fontWeight: 600,
  color: 'var(--text-secondary, #6e6e73)',
  userSelect: 'none',
};

export const EditorToolbar: React.FC<EditorToolbarProps> = ({
  isRunning,
  autoCommit,
  isConnected = true,
  isConnecting = false,
  safeLimit = 1000,
  onChangeSafeLimit,
  isLimitedActive = false,
  executionTimeMs,
  rowCount,
  rowsAffected,
  errorMessage,
  onRun,
  onRunAll,
  hasSelection = false,
  onCancel,
  onToggleAutoCommit,
  onCommit,
  onRollback,
  onOpenHistory,
  onOpenSnippets,
  onSaveQuery,
  isSavedQuery = false,
  onExplain,
  onFormat,
  splitDirection = 'vertical',
  onToggleSplit,
  databaseName,
  availableDatabases = [],
  onChangeDatabase,
}) => {
  const { t } = useTranslation();
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!isRunning) {
      setElapsedMs(0);
      return;
    }
    const start = Date.now();
    setElapsedMs(0);
    const id = setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 100);
    return () => clearInterval(id);
  }, [isRunning]);

  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
  const shortcutHint = isMac ? '⌘Enter' : 'Ctrl+Enter';
  const isExecutionDisabled = isRunning || isConnecting || !isConnected;
  const hasDatabaseSelector = Boolean(onChangeDatabase && (availableDatabases.length > 0 || Boolean(databaseName)));
  const hasLibraryGroup = Boolean(onOpenHistory || onOpenSnippets);
  const hasToolsMenu = hasLibraryGroup;
  const hasStatusStrip = Boolean(
    isRunning ||
      (isLimitedActive && rowCount != null) ||
      executionTimeMs != null ||
      rowCount != null ||
      rowsAffected != null ||
      errorMessage
  );

  const neutralBtnStyle = (disabled = false): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    height: '28px',
    minHeight: '28px',
    boxSizing: 'border-box',
    gap: '4px',
    backgroundColor: disabled ? 'var(--bg-sidebar, #f4f4f6)' : 'var(--bg-input, #ffffff)',
    color: disabled ? 'var(--text-disabled, #a1a1aa)' : 'var(--text-primary, #1c1c1e)',
    border: '1px solid var(--border-color, #d6d6da)',
    borderRadius: '4px',
    padding: '0 8px',
    fontWeight: 500,
    whiteSpace: 'nowrap',
    flexShrink: 0,
    cursor: disabled ? 'not-allowed' : 'pointer',
  });

  const runBtnBg = isExecutionDisabled
    ? isRunning
      ? 'color-mix(in srgb, var(--accent, #2563eb) 65%, transparent)'
      : 'var(--btn-bg, #9ca3af)'
    : hasSelection
    ? 'var(--accent-hover, #0284c7)'
    : 'var(--accent, #2563eb)';
  const runBtnColor = isExecutionDisabled && !isRunning ? 'var(--text-muted, #ffffff)' : 'var(--accent-fg, #ffffff)';
  const runBtnBorder = isExecutionDisabled && !isRunning ? '1px solid var(--border-color, #d6d6da)' : 'none';

  return (
    <div
      className="editor-toolbar"
      style={{
        display: 'flex',
        flexDirection: 'column',
        borderBottom: '1px solid var(--border-color, #d6d6da)',
        backgroundColor: 'var(--bg-panel, #fafafb)',
        fontSize: '12px',
      }}
    >
      {/* Single Compact Action Row */}
      <div
        data-testid="editor-toolbar-row"
        className="flex items-center flex-nowrap gap-1 xl:gap-1.5 px-2 xl:px-3 py-1.5 overflow-x-auto min-w-0 w-full"
        style={{ flexWrap: 'nowrap' }}
      >
        <div className="inline-flex items-center gap-1 xl:gap-1.5 flex-nowrap shrink-0 min-w-0">
          {/* Run Split Button */}
          <div style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
            <button
              type="button"
              data-testid="run-query-btn"
              onClick={onRun}
              disabled={isExecutionDisabled}
              aria-label="Run Query"
              title={
                !isConnected
                  ? 'Connect to database first'
                  : hasSelection
                  ? `${t('editorToolbar.runSelected', 'Run Selected')} (${shortcutHint})`
                  : `Run Query (${shortcutHint})`
              }
              className={!isExecutionDisabled ? 'bg-accent hover:bg-accent-hover text-accent-fg border-0 transition-colors' : undefined}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: '28px',
                minHeight: '28px',
                boxSizing: 'border-box',
                gap: '5px',
                ...(isExecutionDisabled
                  ? {
                      backgroundColor: runBtnBg,
                      color: runBtnColor,
                      border: runBtnBorder,
                    }
                  : {}),
                borderRadius: hasSelection && onRunAll ? '4px 0 0 4px' : '4px',
                padding: '0 10px',
                fontWeight: 500,
                whiteSpace: 'nowrap',
                flexShrink: 0,
                cursor: isExecutionDisabled ? 'not-allowed' : 'pointer',
              }}
            >
              <Play size={13} fill="currentColor" />
              <span>
                {hasSelection
                  ? t('editorToolbar.runSelected', 'Run Selected')
                  : t('editorToolbar.run', 'Run')}
              </span>
              <span className="hidden xl:inline" style={{ fontSize: '11px', opacity: 0.85 }}>({shortcutHint})</span>
            </button>

            {hasSelection && onRunAll && (
              <ToolbarDropdown
                testId="run-options-btn"
                ariaLabel={t('editorToolbar.runOptions', 'Run Options')}
                title={t('editorToolbar.runOptions', 'Run Options')}
                disabled={isExecutionDisabled}
                minWidth={175}
                triggerClassName={!isExecutionDisabled ? 'bg-accent hover:bg-accent-hover text-accent-fg border-0 transition-colors' : undefined}
                triggerStyle={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: '28px',
                  minHeight: '28px',
                  boxSizing: 'border-box',
                  padding: '0 5px',
                  ...(isExecutionDisabled
                    ? {
                        backgroundColor: runBtnBg,
                        color: runBtnColor,
                        border: runBtnBorder,
                        borderLeft: '1px solid rgba(255, 255, 255, 0.28)',
                      }
                    : {
                        borderLeft: '1px solid color-mix(in srgb, currentColor 22%, transparent)',
                      }),
                  borderRadius: '0 4px 4px 0',
                  flexShrink: 0,
                  cursor: isExecutionDisabled ? 'not-allowed' : 'pointer',
                }}
                triggerContent={<ChevronDown size={13} />}
              >
                {(close) => (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className={menuItemClass}
                      onClick={() => {
                        close();
                        onRun();
                      }}
                      style={menuItemStyle}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <Play size={12} fill="currentColor" />
                        <span>{t('editorToolbar.runSelected', 'Run Selected')}</span>
                      </span>
                      <span style={{ fontSize: '11px', color: 'var(--text-secondary, #6e6e73)' }}>{shortcutHint}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className={menuItemClass}
                      data-testid="run-all-btn"
                      aria-label="Execute All"
                      onClick={() => {
                        close();
                        onRunAll();
                      }}
                      style={menuItemStyle}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <Play size={12} />
                        <span>{t('editorToolbar.runAll', 'Run All')}</span>
                      </span>
                    </button>
                  </>
                )}
              </ToolbarDropdown>
            )}
          </div>

          {/* Compact Cancel Button (icon-only when idle, prominent red label when running) */}
          <button
            type="button"
            onClick={onCancel}
            disabled={!isRunning}
            aria-label="Cancel Query"
            title="Cancel Query"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '28px',
              minHeight: '28px',
              width: isRunning ? 'auto' : '28px',
              boxSizing: 'border-box',
              gap: '5px',
              backgroundColor: !isRunning ? 'var(--bg-sidebar, #f4f4f6)' : '#ef4444',
              color: !isRunning ? 'var(--text-disabled, #a1a1aa)' : '#ffffff',
              border: '1px solid var(--border-color, #d6d6da)',
              borderRadius: '4px',
              padding: isRunning ? '0 10px' : '0',
              fontWeight: 500,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              cursor: !isRunning ? 'not-allowed' : 'pointer',
            }}
          >
            <Square size={12} fill={isRunning ? 'currentColor' : 'none'} />
            {isRunning && <span>{t('editorToolbar.cancel', 'Cancel')}</span>}
          </button>

          {/* Grouped Analyze Dropdown (Explain, Explain Analyze, Impact Preview) */}
          <ToolbarDropdown
            testId="analyze-menu-btn"
            ariaLabel="Analyze Menu"
            title={!isConnected ? 'Connect to database first' : t('editorToolbar.analyzeMenu', 'Analyze')}
            disabled={isExecutionDisabled}
            minWidth={210}
            triggerStyle={neutralBtnStyle(isExecutionDisabled)}
            triggerContent={
              <>
                <Zap size={13} className={isExecutionDisabled ? 'text-gray-400' : 'text-amber-500'} />
                <span className="hidden xl:inline">{t('editorToolbar.analyzeMenu', 'Analyze')}</span>
                <ChevronDown size={12} style={{ opacity: 0.7 }} />
              </>
            }
          >
            {(close) => (
              <>
                {onExplain && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className={menuItemClass}
                      aria-label="Explain"
                      onClick={() => {
                        close();
                        onExplain(false);
                      }}
                      style={menuItemStyle}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <Activity size={13} className="text-accent" />
                        <span>{t('editorToolbar.explain', 'Explain')}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className={menuItemClass}
                      aria-label="Explain Analyze"
                      onClick={() => {
                        close();
                        onExplain(true);
                      }}
                      style={menuItemStyle}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <Zap size={13} className="text-amber-500" />
                        <span>{t('editorToolbar.analyze', 'Analyze')}</span>
                      </span>
                    </button>
                  </>
                )}
              </>
            )}
          </ToolbarDropdown>

          {/* Format SQL Button */}
          {onFormat && (
            <button
              type="button"
              data-testid="format-sql-btn"
              onClick={onFormat}
              disabled={isRunning}
              aria-label="Format SQL"
              title={isMac ? 'Format SQL (⌘⇧F)' : 'Format SQL (Ctrl+Shift+F)'}
              className="bg-[var(--btn-bg)] text-text border-line"
              style={{
                ...neutralBtnStyle(isRunning),
                backgroundColor: isRunning ? 'var(--bg-sidebar, #f4f4f6)' : 'var(--btn-bg, #e4e4e7)',
                color: isRunning ? 'var(--text-disabled, #a1a1aa)' : 'var(--text-primary, #1c1c1e)',
              }}
            >
              <AlignLeft size={13} />
              <span className="hidden xl:inline">{t('editorToolbar.format', 'Format')}</span>
            </button>
          )}

          {/* Separator */}
          <div style={{ width: '1px', height: '18px', backgroundColor: 'var(--border-color, #d6d6da)', margin: '0 2px', flexShrink: 0 }} />

          {/* Smart Auto-Commit Switch */}
          <div style={{ display: 'inline-flex', alignItems: 'center', height: '28px', gap: '6px', flexShrink: 0 }}>
            <button
              type="button"
              role="switch"
              aria-checked={autoCommit}
              aria-label="Auto-Commit"
              onClick={() => onToggleAutoCommit(!autoCommit)}
              disabled={isRunning || !isConnected}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                width: '34px',
                height: '18px',
                borderRadius: '9px',
                backgroundColor: autoCommit && isConnected ? '#10b981' : 'var(--text-disabled, #a1a1aa)',
                border: 'none',
                padding: '2px',
                cursor: isRunning || !isConnected ? 'not-allowed' : 'pointer',
                position: 'relative',
                transition: 'background-color 0.2s',
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  display: 'block',
                  width: '14px',
                  height: '14px',
                  borderRadius: '50%',
                  backgroundColor: '#ffffff',
                  transform: autoCommit ? 'translateX(16px)' : 'translateX(0)',
                  transition: 'transform 0.2s',
                }}
              />
            </button>
            <span style={{ fontSize: '12px', userSelect: 'none', whiteSpace: 'nowrap', color: 'var(--text-primary, #1c1c1e)' }}>
              {autoCommit
                ? t('editorToolbar.autoCommitShort', 'Auto-Commit')
                : t('editorToolbar.manualTxShort', 'Manual TX')}
            </span>
          </div>

          {/* Conditional Commit & Rollback (only shown in Manual TX mode) */}
          {!autoCommit && (
            <>
              <button
                type="button"
                onClick={onCommit}
                disabled={isRunning || !isConnected}
                aria-label="Commit"
                title={!isConnected ? 'Connect to database first' : 'Commit Transaction'}
                style={{
                  ...neutralBtnStyle(isRunning || !isConnected),
                  color: isRunning || !isConnected ? 'var(--text-disabled, #a1a1aa)' : '#15803d',
                }}
              >
                <Check size={14} />
                <span>{t('editorToolbar.commit', 'Commit')}</span>
              </button>

              <button
                type="button"
                onClick={onRollback}
                disabled={isRunning || !isConnected}
                aria-label="Rollback"
                title={!isConnected ? 'Connect to database first' : 'Rollback Transaction'}
                style={{
                  ...neutralBtnStyle(isRunning || !isConnected),
                  color: isRunning || !isConnected ? 'var(--text-disabled, #a1a1aa)' : '#b91c1c',
                }}
              >
                <RotateCcw size={14} />
                <span>{t('editorToolbar.rollback', 'Rollback')}</span>
              </button>
            </>
          )}

          {/* Separator */}
          {(onSaveQuery || hasToolsMenu) && (
            <div style={{ width: '1px', height: '18px', backgroundColor: 'var(--border-color, #d6d6da)', margin: '0 2px', flexShrink: 0 }} />
          )}

          {/* Save Query Button */}
          {onSaveQuery && (
            <button
              type="button"
              data-testid="save-query-btn"
              onClick={onSaveQuery}
              aria-label="Save Query"
              title={isMac ? 'Save Query (⌘S)' : 'Save Query (Ctrl+S)'}
              style={{
                ...neutralBtnStyle(false),
                backgroundColor: isSavedQuery ? 'var(--badge-bg, #dbeafe)' : 'var(--bg-input, #ffffff)',
                color: isSavedQuery ? 'var(--badge-text, #1d4ed8)' : 'var(--text-primary, #1c1c1e)',
                border: `1px solid ${isSavedQuery ? 'var(--accent, #2d6cdf)' : 'var(--border-color, #d6d6da)'}`,
              }}
            >
              <BookmarkPlus
                size={13}
                style={{ color: isSavedQuery ? 'var(--badge-text, var(--accent))' : 'var(--accent, #2563eb)' }}
              />
              <span className="hidden xl:inline">
                {isSavedQuery
                  ? t('editorToolbar.updateSavedQuery', 'Update Saved')
                  : t('editorToolbar.saveShort', 'Save')}
              </span>
            </button>
          )}

          {/* Grouped Tools Dropdown (Locks, Metrics, Audit Log, History, Snippets) */}
          {hasToolsMenu && (
            <ToolbarDropdown
              testId="tools-menu-btn"
              ariaLabel="Tools Menu"
              title={t('editorToolbar.toolsMenu', 'Tools')}
              minWidth={210}
              triggerStyle={neutralBtnStyle(false)}
              triggerContent={
                <>
                  <Wrench size={13} />
                  <span className="hidden xl:inline">{t('editorToolbar.toolsMenu', 'Tools')}</span>
                  <ChevronDown size={12} style={{ opacity: 0.7 }} />
                </>
              }
            >
              {(close) => (
                <>
                  {hasLibraryGroup && (
                    <>
                      <div style={menuGroupLabelStyle}>
                        {t('editorToolbar.libraryGroup', 'Query Library')}
                      </div>
                      {onOpenHistory && (
                        <button
                          type="button"
                          role="menuitem"
                          className={menuItemClass}
                          aria-label="History"
                          onClick={() => {
                            close();
                            onOpenHistory();
                          }}
                          style={menuItemStyle}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <History size={13} />
                            <span>{t('editorToolbar.history', 'History')}</span>
                          </span>
                        </button>
                      )}
                      {onOpenSnippets && (
                        <button
                          type="button"
                          role="menuitem"
                          className={menuItemClass}
                          aria-label="Snippets"
                          onClick={() => {
                            close();
                            onOpenSnippets();
                          }}
                          style={menuItemStyle}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <Bookmark size={13} />
                            <span>{t('editorToolbar.snippets', 'Snippets')}</span>
                          </span>
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </ToolbarDropdown>
          )}
        </div>

        {/* Right Context Controls (DB selector, Safe Limit, Split toggle) */}
        <div className="ml-auto inline-flex items-center gap-1 xl:gap-1.5 flex-nowrap shrink-0 min-w-0">
          {hasDatabaseSelector && onChangeDatabase && (
            <div
              data-testid="editor-database-selector"
              className="min-w-0 truncate max-w-[110px] xl:max-w-[220px]"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: '28px',
                gap: '4px',
                padding: '0 6px',
                borderRadius: '4px',
                border: databaseName
                  ? '1px solid var(--border-color, #d6d6da)'
                  : '1px solid rgba(245, 158, 11, 0.5)',
                backgroundColor: databaseName
                  ? 'var(--bg-input, #ffffff)'
                  : 'rgba(245, 158, 11, 0.08)',
                flexShrink: 0,
              }}
            >
              <Database size={12} style={{ color: 'var(--text-secondary, #6e6e73)', flexShrink: 0 }} />
              <span
                className="hidden xl:inline"
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  color: 'var(--text-secondary, #6e6e73)',
                  userSelect: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                {t('editorToolbar.databaseLabel', 'DB:')}
              </span>
              <AppSelect
                size="xs"
                aria-label={t('editorToolbar.selectDatabase', 'Select Database')}
                value={databaseName || ''}
                onChange={(val) => {
                  if (val) onChangeDatabase(val);
                }}
                popoverMinWidth={160}
                className="!border-0 !bg-transparent hover:!border-0 min-w-0 truncate"
                placeholder={t('editorToolbar.selectDatabase', 'Select Database')}
                options={Array.from(
                  new Set([
                    ...(databaseName ? [databaseName] : []),
                    ...availableDatabases,
                  ])
                ).map((db) => ({ value: db, label: db }))}
              />
            </div>
          )}

          {onChangeSafeLimit && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: '28px',
                gap: '4px',
                padding: '0 6px',
                borderRadius: '4px',
                border:
                  safeLimit === 'lazy'
                    ? '1px solid color-mix(in srgb, var(--accent, #3b82f6) 50%, transparent)'
                    : safeLimit === 'none'
                    ? '1px solid rgba(245, 158, 11, 0.5)'
                    : '1px solid var(--border-color, #d6d6da)',
                backgroundColor:
                  safeLimit === 'lazy'
                    ? 'color-mix(in srgb, var(--accent, #3b82f6) 14%, transparent)'
                    : safeLimit === 'none'
                    ? 'rgba(245, 158, 11, 0.12)'
                    : 'var(--bg-input, #ffffff)',
                flexShrink: 0,
              }}
            >
              {safeLimit === 'lazy' ? (
                <Layers size={12} style={{ color: 'var(--accent, #2563eb)', flexShrink: 0 }} />
              ) : safeLimit === 'none' ? (
                <AlertTriangle size={12} style={{ color: '#d97706', flexShrink: 0 }} />
              ) : (
                <ShieldCheck size={12} style={{ color: 'var(--text-secondary, #6e6e73)', flexShrink: 0 }} />
              )}
              <AppSelect
                size="xs"
                aria-label="Safe Limit"
                value={String(safeLimit)}
                onChange={(val) => {
                  onChangeSafeLimit(
                    val === 'none' || val === 'lazy' ? val : (Number(val) as SafeLimitOption)
                  );
                }}
                popoverMinWidth={185}
                className="!border-0 !bg-transparent hover:!border-0 max-w-[110px] xl:max-w-none"
                style={{
                  fontWeight: safeLimit === 'lazy' || safeLimit === 'none' ? 600 : 500,
                  color:
                    safeLimit === 'lazy'
                      ? 'var(--accent, #1d4ed8)'
                      : safeLimit === 'none'
                      ? 'var(--warn, #b45309)'
                      : 'var(--text-primary, #1c1c1e)',
                }}
                options={[
                  { value: 'lazy', label: t('editorToolbar.lazyLoadOption', 'Lazy Load (500/chunk)') },
                  { value: '1000', label: '1,000 (Safe Default)' },
                  { value: '5000', label: '5,000' },
                  { value: '10000', label: '10,000' },
                  { value: 'none', label: 'No Limit' },
                ]}
              />
            </div>
          )}

          {/* Compact Split Layout Toggle Icon Button */}
          {onToggleSplit && (
            <button
              type="button"
              data-testid="toggle-split-btn"
              onClick={onToggleSplit}
              aria-label="Toggle Split Direction"
              title={`Switch to ${splitDirection === 'vertical' ? 'Horizontal (Left/Right)' : 'Vertical (Top/Bottom)'} Split`}
              style={{
                ...neutralBtnStyle(false),
                width: '28px',
                padding: '0',
                justifyContent: 'center',
              }}
            >
              {splitDirection === 'vertical' ? (
                <Columns2 size={14} className="text-accent" />
              ) : (
                <Rows2 size={14} className="text-accent" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Slim Status Strip (shown only when running, timed, capped, or error) */}
      {hasStatusStrip && (
        <div
          data-testid="editor-toolbar-status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '3px 12px',
            borderTop: '1px solid color-mix(in srgb, var(--border-color, #d6d6da) 55%, transparent)',
            color: 'var(--text-secondary, #6e6e73)',
            fontSize: '11px',
            whiteSpace: 'nowrap',
            overflowX: 'auto',
          }}
        >
          {isLimitedActive && rowCount != null && (
            <div
              data-testid="safe-limit-badge"
              title="Query results were automatically capped by Safe Limit Guard"
              style={{
                padding: '1px 6px',
                borderRadius: '4px',
                backgroundColor: 'rgba(245, 158, 11, 0.16)',
                color: 'var(--warn, #b45309)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                fontSize: '11px',
                fontWeight: 500,
              }}
            >
              Safe Limit ({typeof safeLimit === 'number' ? safeLimit.toLocaleString() : '1,000'}) Active
            </div>
          )}
          {isRunning && (
            <div
              data-testid="running-spinner"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--accent, #2563eb)' }}
            >
              <Loader2
                size={12}
                style={{
                  animation: 'spin 1s linear infinite',
                }}
              />
              <span data-testid="elapsed-timer" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {(elapsedMs / 1000).toFixed(1)}s
              </span>
            </div>
          )}

          {executionTimeMs != null && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <Clock size={12} />
              <span>{executionTimeMs} ms</span>
            </div>
          )}

          {rowCount != null && (
            <div>
              <span>{rowCount} rows</span>
            </div>
          )}

          {rowsAffected != null && (
            <div>
              <span>({rowsAffected} affected)</span>
            </div>
          )}

          {errorMessage && (
            <div
              data-testid="toolbar-error-message"
              style={{
                color: '#ef4444',
                fontWeight: 500,
                maxWidth: '500px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={errorMessage}
            >
              Error: {errorMessage}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
