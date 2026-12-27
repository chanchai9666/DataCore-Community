import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { X, Copy, Check, Code, Edit2, Save, Eye, Clock, Calendar, Image as ImageIcon, Network, Download, Upload, FileCode, AlertTriangle, Loader2, Search, ChevronUp, ChevronDown } from 'lucide-react';
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import { open, save } from '@tauri-apps/plugin-dialog';
import { toast } from 'sonner';
import { CellValue } from '../../types/db';
import { extractCellValue } from './gridUtils';
import { parseNumericPreservingPrecision } from './tableEditHelpers';
import { detectBinaryInfo, detectDateTime, detectImage, pickAndReadTextFile, formatFileSizeLimitError, isTruncatedCellValue } from './cellDetailHelpers';
import { JsonTreeView } from './JsonTreeView';
import { readFileAsBase64, saveBase64BinaryFile, saveTextFile } from '../../api/dataTransferApi';
import {
  MIN_CELL_FILE_SIZE_MB,
  MAX_CELL_FILE_SIZE_MB,
  useCellFileLimitStore,
} from '../../stores/cellFileLimitStore';

const MAX_AUTO_FORMAT_CHARS = 512 * 1024;
const MAX_PREVIEW_CHARS = 100_000;
const LARGE_TEXTAREA_THRESHOLD = 32_768;
const MAX_SEARCH_MATCHES = 1_000;

const LazyCodeMirror = lazy(() => import('@uiw/react-codemirror'));

export interface CellDetailDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  cellInfo: {
    columnName: string;
    dataType: string;
    value: CellValue;
    originalValue?: CellValue;
    isStaged?: boolean;
    rowIndex?: number;
    colIndex?: number;
    foreignKeyInfo?: {
      foreignTable: string;
      foreignColumn: string;
    };
  } | null;
  onSaveValue?: (newValue: unknown) => void;
  onLoadFullCell?: () => Promise<CellValue | null>;
  onNavigateToForeignKey?: (foreignTable: string, foreignColumn: string, value: unknown) => void;
}

export const CellDetailDrawer: React.FC<CellDetailDrawerProps> = ({
  isOpen,
  onClose,
  cellInfo,
  onSaveValue,
  onLoadFullCell,
  onNavigateToForeignKey,
}) => {
  const { t } = useTranslation();
  const maxCellFileSizeMb = useCellFileLimitStore((s) => s.maxCellFileSizeMb);
  const setMaxCellFileSizeMb = useCellFileLimitStore((s) => s.setMaxCellFileSizeMb);
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<'formatted' | 'raw' | 'tree'>(() => {
    if (!cellInfo) return 'formatted';
    return extractCellValue(cellInfo.value).displayString.length > LARGE_TEXTAREA_THRESHOLD
      ? 'raw'
      : 'formatted';
  });
  const [isEditing, setIsEditing] = useState(Boolean(onSaveValue));
  const [editValue, setEditValue] = useState('');
  const [isNull, setIsNull] = useState(false);
  const [forceParseLarge, setForceParseLarge] = useState(false);
  const [showFullLarge, setShowFullLarge] = useState(false);
  const [pendingBlobBase64, setPendingBlobBase64] = useState<string | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [loadedFullValue, setLoadedFullValue] = useState<CellValue | null>(null);
  const [isLoadingFullCell, setIsLoadingFullCell] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0);
  const codeMirrorRef = useRef<ReactCodeMirrorRef>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isOpen || !cellInfo) return;

    setForceParseLarge(false);
    setShowFullLarge(false);
    setPendingBlobBase64(null);
    setLoadedFullValue(null);
    setSearchQuery('');
    setCurrentMatchIdx(0);
    const extracted = extractCellValue(cellInfo.value);
    const isTruncated = isTruncatedCellValue(extracted.rawValue);
    const isLarge = extracted.displayString.length > MAX_AUTO_FORMAT_CHARS;
    // Default large text/JSON to plain 'raw' mode so opening doesn't pay JSON.parse/format cost upfront
    setViewMode(extracted.displayString.length > LARGE_TEXTAREA_THRESHOLD ? 'raw' : 'formatted');
    setIsEditing(Boolean(onSaveValue) && !isTruncated && !isLarge);
    if (extracted.type === 'null') {
      setIsNull(true);
      setEditValue('');
    } else {
      setIsNull(false);
      setEditValue(
        typeof extracted.rawValue === 'object' && extracted.rawValue !== null
          ? JSON.stringify(extracted.rawValue, null, 2)
          : String(extracted.rawValue ?? '')
      );
    }
  }, [isOpen, cellInfo, onSaveValue]);

  const handleSave = useCallback(() => {
    if (!onSaveValue || !cellInfo) return;
    const { dataType } = cellInfo;
    const lowerType = dataType.toLowerCase();
    const isIntCol = lowerType.includes('int') || lowerType.includes('serial');
    const isDecimalCol =
      lowerType.includes('float') ||
      lowerType.includes('numeric') ||
      lowerType.includes('double') ||
      lowerType.includes('decimal') ||
      lowerType.includes('real');

    if (isNull) {
      onSaveValue(null);
    } else if (pendingBlobBase64 !== null) {
      onSaveValue({ Bytes: pendingBlobBase64 });
    } else if (isIntCol || isDecimalCol) {
      const parsed = parseNumericPreservingPrecision(editValue.trim(), isIntCol);
      if (parsed === null) {
        toast.error(
          t('grid.invalidNumericValue', {
            defaultValue: 'Invalid numeric value: "{{value}}"',
            value: editValue,
          })
        );
        return;
      }
      onSaveValue(parsed);
    } else if (lowerType.includes('bool')) {
      onSaveValue(editValue.toLowerCase() === 'true' || editValue === '1');
    } else {
      onSaveValue(editValue);
    }
    onClose();
  }, [onSaveValue, cellInfo, isNull, pendingBlobBase64, editValue, onClose, t]);

  const handleCancel = () => {
    if (!cellInfo) return;
    const extracted = extractCellValue(cellInfo.value);
    if (extracted.type === 'null') {
      setIsNull(true);
      setEditValue('');
    } else {
      setIsNull(false);
      setEditValue(
        typeof extracted.rawValue === 'object' && extracted.rawValue !== null
          ? JSON.stringify(extracted.rawValue, null, 2)
          : String(extracted.rawValue ?? '')
      );
    }
    setIsEditing(false);
  };

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        if (isEditing && onSaveValue) {
          e.preventDefault();
          handleSave();
        }
      } else if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, isEditing, onSaveValue, handleSave]);

  const effectiveCellValue = loadedFullValue ?? cellInfo?.value;
  const extracted = useMemo(
    () => (effectiveCellValue !== undefined ? extractCellValue(effectiveCellValue) : null),
    [effectiveCellValue]
  );
  const isTruncatedCell = Boolean(extracted && isTruncatedCellValue(extracted.rawValue));

  const isLargeString = Boolean(
    extracted && typeof extracted.rawValue === 'string' && extracted.rawValue.length > MAX_AUTO_FORMAT_CHARS
  );

  const looksLikeJsonString = useMemo(() => {
    if (!extracted || typeof extracted.rawValue !== 'string') return false;
    const head = extracted.rawValue.slice(0, 64).trimStart();
    const tail = extracted.rawValue.slice(-64).trimEnd();
    return (head.startsWith('{') && tail.endsWith('}')) || (head.startsWith('[') && tail.endsWith(']'));
  }, [extracted]);

  const { formattedText, isJson, parsedJsonObject } = useMemo(() => {
    if (!extracted) {
      return { formattedText: '', isJson: false, parsedJsonObject: null as unknown };
    }
    const baseIsJson =
      (extracted.type === 'json' && extracted.rawValue !== null) ||
      (typeof extracted.rawValue === 'string' && looksLikeJsonString);

    // Skip expensive JSON.parse / JSON.stringify when in plain 'raw' view mode
    if (viewMode === 'raw') {
      return {
        formattedText: extracted.displayString,
        isJson: baseIsJson,
        parsedJsonObject: null as unknown,
      };
    }

    let nextFormatted = extracted.displayString;
    let nextIsJson = false;
    let nextParsed: unknown = null;

    if (extracted.type === 'json' && extracted.rawValue !== null) {
      nextIsJson = true;
      try {
        if (typeof extracted.rawValue === 'string') {
          if (!isLargeString || forceParseLarge) {
            nextParsed = JSON.parse(extracted.rawValue);
            nextFormatted = JSON.stringify(nextParsed, null, 2);
          }
        } else {
          nextParsed = extracted.rawValue;
          nextFormatted = JSON.stringify(nextParsed, null, 2);
        }
      } catch {
        nextFormatted = extracted.displayString;
      }
    } else if (typeof extracted.rawValue === 'string' && looksLikeJsonString) {
      if (!isLargeString || forceParseLarge) {
        try {
          nextParsed = JSON.parse(extracted.rawValue.trim());
          nextIsJson = true;
          nextFormatted = JSON.stringify(nextParsed, null, 2);
        } catch {
          // Not valid JSON
        }
      } else {
        nextIsJson = true;
      }
    }

    return {
      formattedText: nextFormatted,
      isJson: nextIsJson,
      parsedJsonObject: nextParsed,
    };
  }, [extracted, viewMode, looksLikeJsonString, isLargeString, forceParseLarge]);

  const rawText = useMemo(() => {
    if (!extracted) return 'NULL';
    return typeof extracted.rawValue === 'object' && extracted.rawValue !== null
      ? JSON.stringify(extracted.rawValue)
      : String(extracted.rawValue ?? 'NULL');
  }, [extracted]);

  const searchTarget = isEditing ? editValue : viewMode === 'formatted' ? formattedText : rawText;
  const isViewVirtualized = !isEditing && showFullLarge && searchTarget.length > LARGE_TEXTAREA_THRESHOLD;

  const { matchOffsets, hasMoreMatches } = useMemo(() => {
    const q = searchQuery.trim();
    if (!q || isNull || (!isEditing && !isViewVirtualized)) {
      return { matchOffsets: [] as number[], hasMoreMatches: false };
    }
    const lowerTarget = searchTarget.toLowerCase();
    const lowerQ = q.toLowerCase();
    const offsets: number[] = [];
    let pos = 0;
    let more = false;
    while (pos <= lowerTarget.length - lowerQ.length) {
      const idx = lowerTarget.indexOf(lowerQ, pos);
      if (idx === -1) break;
      if (offsets.length >= MAX_SEARCH_MATCHES) {
        more = true;
        break;
      }
      offsets.push(idx);
      pos = idx + Math.max(1, lowerQ.length);
    }
    return { matchOffsets: offsets, hasMoreMatches: more };
  }, [searchQuery, searchTarget, isNull, isEditing, isViewVirtualized]);

  useEffect(() => {
    setCurrentMatchIdx(0);
  }, [searchQuery]);

  const jumpToMatch = useCallback(
    (nextIdx: number) => {
      if (matchOffsets.length === 0) return;
      const wrapped = ((nextIdx % matchOffsets.length) + matchOffsets.length) % matchOffsets.length;
      setCurrentMatchIdx(wrapped);
      const offset = matchOffsets[wrapped];
      const len = searchQuery.trim().length;
      if (codeMirrorRef.current?.view) {
        const view = codeMirrorRef.current.view;
        view.dispatch({
          selection: { anchor: offset, head: offset + len },
          effects: EditorView.scrollIntoView(offset, { y: 'center' }),
        });
      } else if (textareaRef.current) {
        const ta = textareaRef.current;
        ta.focus();
        ta.setSelectionRange(offset, offset + len);
      }
    },
    [matchOffsets, searchQuery]
  );

  if (!isOpen || !cellInfo || !extracted) {
    return null;
  }

  const { columnName, dataType, rowIndex } = cellInfo;

  const dateTimeInfo = detectDateTime(extracted.rawValue);
  const binaryInfo =
    extracted.type === 'bytes' && typeof extracted.rawValue === 'string'
      ? detectBinaryInfo(extracted.rawValue)
      : null;
  const imageInfo = detectImage(extracted.rawValue, extracted.type);
  const isBlobColumn =
    extracted.type === 'bytes' ||
    /blob|bytea|binary|varbinary/i.test(dataType);

  const textToCopy = isEditing
    ? isNull
      ? 'NULL'
      : editValue
    : viewMode === 'formatted' || viewMode === 'tree'
    ? formattedText
    : rawText;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy to clipboard', err);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cell-detail-title"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && ['c', 'a'].includes(e.key.toLowerCase())) {
          e.stopPropagation();
        }
      }}
      className="animate-in fade-in slide-in-from-right duration-200"
      style={{
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        width: '440px',
        maxWidth: '100vw',
        backgroundColor: 'var(--bg-panel)',
        boxShadow: 'var(--drawer-shadow)',
        borderLeft: '1px solid var(--border-color)',
        zIndex: 1000,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 16px',
          borderBottom: '1px solid var(--border-color)',
          backgroundColor: 'var(--bg-toolbar)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <h3
            id="cell-detail-title"
            style={{
              margin: 0,
              fontSize: '15px',
              fontWeight: 600,
              color: 'var(--text-primary)',
            }}
          >
            {t('grid.cellDetails', 'Cell Details')}
          </h3>
          {isEditing && (
            <span
              style={{
                fontSize: '11px',
                padding: '2px 6px',
                borderRadius: '4px',
                backgroundColor: 'var(--badge-bg)',
                color: 'var(--badge-text)',
                fontWeight: 500,
              }}
            >
              {t('grid.editing', 'Editing')}
            </span>
          )}
          {rowIndex !== undefined && (
            <span
              style={{
                fontSize: '12px',
                color: 'var(--text-secondary)',
              }}
            >
              {t('grid.rowNumber', { row: rowIndex + 1, defaultValue: `(Row ${rowIndex + 1})` })}
            </span>
          )}
        </div>

        <button
          aria-label="Close"
          onClick={onClose}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            padding: '4px',
            borderRadius: '4px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <X size={18} />
        </button>
      </div>

      {/* Column Meta Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 16px',
          backgroundColor: 'var(--bg-sidebar)',
          borderBottom: '1px solid var(--border-color)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1, overflow: 'hidden' }}>
          <span
            title={columnName}
            style={{
              fontWeight: 600,
              color: 'var(--text-primary)',
              fontSize: '13px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {columnName}
          </span>
          <span
            style={{
              fontSize: '11px',
              textTransform: 'uppercase',
              padding: '2px 6px',
              borderRadius: '4px',
              backgroundColor: 'var(--badge-bg)',
              color: 'var(--badge-text)',
              fontWeight: 500,
              flexShrink: 0,
            }}
          >
            {dataType}
          </span>
          {cellInfo.isStaged && (
            <span
              data-testid="staged-badge"
              style={{
                fontSize: '11px',
                padding: '2px 6px',
                borderRadius: '4px',
                backgroundColor: 'rgba(245, 158, 11, 0.16)',
                color: 'var(--warn)',
                border: '1px solid rgba(245, 158, 11, 0.4)',
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {t('grid.staged', 'Staged')}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
          {onSaveValue && (
            <>
              <button
                type="button"
                disabled={isTruncatedCell}
                onClick={() => setIsEditing(true)}
                title={
                  isTruncatedCell
                    ? t('grid.cannotSaveTruncatedCell', 'Cannot save a truncated cell value. Load the full cell first.')
                    : 'Edit mode'
                }
                className={isEditing ? 'bg-accent hover:bg-accent-hover text-accent-fg transition-colors' : undefined}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '3px 8px',
                  fontSize: '11px',
                  ...(!isEditing
                    ? {
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-color)',
                      }
                    : {}),
                  borderRadius: '4px',
                  cursor: isTruncatedCell ? 'not-allowed' : 'pointer',
                  opacity: isTruncatedCell ? 0.45 : 1,
                  fontWeight: isEditing ? 600 : 400,
                }}
              >
                <Edit2 size={12} />
                {t('grid.edit', 'Edit')}
              </button>
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                title="View mode"
                className={!isEditing ? 'bg-accent hover:bg-accent-hover text-accent-fg transition-colors' : undefined}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '3px 8px',
                  fontSize: '11px',
                  ...(isEditing
                    ? {
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-color)',
                      }
                    : {}),
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontWeight: !isEditing ? 600 : 400,
                }}
              >
                <Eye size={12} />
                {t('grid.view', 'View')}
              </button>
            </>
          )}

          {isJson && !isEditing && (
            <div style={{ display: 'inline-flex', borderRadius: '4px', border: '1px solid var(--border-color)', overflow: 'hidden' }}>
              <button
                type="button"
                onClick={() => setViewMode('formatted')}
                data-testid="view-formatted-btn"
                title="Formatted JSON"
                className={viewMode === 'formatted' ? 'bg-accent hover:bg-accent-hover text-accent-fg transition-colors' : undefined}
                style={{
                  padding: '3px 8px',
                  fontSize: '11px',
                  ...(viewMode !== 'formatted'
                    ? {
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                      }
                    : {}),
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: viewMode === 'formatted' ? 600 : 400,
                }}
              >
                {t('grid.formatted', 'Formatted')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('tree')}
                data-testid="view-tree-btn"
                title="Interactive Tree View"
                className={viewMode === 'tree' ? 'bg-accent hover:bg-accent-hover text-accent-fg transition-colors' : undefined}
                style={{
                  padding: '3px 8px',
                  fontSize: '11px',
                  ...(viewMode !== 'tree'
                    ? {
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                      }
                    : {}),
                  borderLeft: '1px solid var(--border-color)',
                  borderRight: '1px solid var(--border-color)',
                  borderTop: 'none',
                  borderBottom: 'none',
                  cursor: 'pointer',
                  fontWeight: viewMode === 'tree' ? 600 : 400,
                }}
              >
                {t('grid.tree', 'Tree')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                data-testid="view-raw-btn"
                title="Raw JSON"
                className={viewMode === 'raw' ? 'bg-accent hover:bg-accent-hover text-accent-fg transition-colors' : undefined}
                style={{
                  padding: '3px 8px',
                  fontSize: '11px',
                  ...(viewMode !== 'raw'
                    ? {
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                      }
                    : {}),
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: viewMode === 'raw' ? 600 : 400,
                }}
              >
                Raw
              </button>
            </div>
          )}

          {isJson && isEditing && (
            <button
              type="button"
              onClick={() => {
                try {
                  const parsed = JSON.parse(editValue);
                  setEditValue(JSON.stringify(parsed, null, 2));
                } catch {
                  // Ignore parse error
                }
              }}
              title="Format JSON"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '3px 8px',
                fontSize: '11px',
                backgroundColor: 'var(--btn-bg)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-color)',
                borderRadius: '4px',
                cursor: 'pointer',
              }}
            >
              <Code size={12} />
              Format JSON
            </button>
          )}

          <button
            type="button"
            aria-label="Copy"
            onClick={handleCopy}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              fontSize: '11px',
              backgroundColor: copied ? 'var(--success)' : 'var(--btn-bg)',
              color: copied ? '#ffffff' : 'var(--text-primary)',
              border: '1px solid var(--border-color)',
              borderRadius: '4px',
              cursor: 'pointer',
              transition: 'background-color 0.15s ease',
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      {/* Staged diff banner when cell has uncommitted changes */}
      {cellInfo.isStaged && cellInfo.originalValue !== undefined && (
        <div
          data-testid="staged-diff-banner"
          style={{
            padding: '8px 16px',
            backgroundColor: 'rgba(245, 158, 11, 0.1)',
            borderBottom: '1px solid rgba(245, 158, 11, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            fontSize: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600, color: 'var(--warn)' }}>
              Pending Staged Edit (Uncommitted)
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
            <span>Original:</span>
            <code
              style={{
                backgroundColor: 'var(--code-bg)',
                padding: '2px 6px',
                borderRadius: '3px',
                color: 'var(--text-primary)',
                fontFamily: 'monospace',
                fontSize: '11px',
              }}
            >
              {extractCellValue(cellInfo.originalValue).displayString.slice(0, 512)}
            </code>
            <span>→</span>
            <span style={{ color: 'var(--accent)', fontWeight: 500 }}>Staged:</span>
            <code
              style={{
                backgroundColor: 'var(--badge-bg)',
                padding: '2px 6px',
                borderRadius: '3px',
                color: 'var(--badge-text)',
                fontFamily: 'monospace',
                fontSize: '11px',
              }}
            >
              {extracted.displayString.slice(0, 512)}
            </code>
          </div>
        </div>
      )}

      {/* Content Area */}
      <div
        style={{
          flex: 1,
          overflow: 'auto',
          padding: '16px',
          backgroundColor: 'var(--bg-grid)',
          display: 'flex',
          flexDirection: 'column',
          userSelect: 'text',
          WebkitUserSelect: 'text',
        }}
      >
        {/* Foreign Key Banner if present */}
        {cellInfo.foreignKeyInfo && (
          <div
            data-testid="fk-info-banner"
            style={{
              padding: '8px 12px',
              marginBottom: '12px',
              backgroundColor: 'rgba(59, 130, 246, 0.1)',
              border: '1px solid rgba(59, 130, 246, 0.3)',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--fk-text)' }}>
              <Network size={14} />
              <span>
                Foreign Key → <strong>{cellInfo.foreignKeyInfo.foreignTable}</strong>(
                {cellInfo.foreignKeyInfo.foreignColumn})
              </span>
            </div>
            {onNavigateToForeignKey && (
              <button
                type="button"
                data-testid="fk-navigate-btn"
                onClick={() =>
                  onNavigateToForeignKey(
                    cellInfo.foreignKeyInfo!.foreignTable,
                    cellInfo.foreignKeyInfo!.foreignColumn,
                    extracted.rawValue
                  )
                }
                className="bg-accent hover:bg-accent-hover text-accent-fg transition-colors"
                style={{
                  padding: '2px 8px',
                  fontSize: '11px',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontWeight: 500,
                }}
              >
                Jump to Record
              </button>
            )}
          </div>
        )}

        {/* Truncated Cell Guard Banner */}
        {isTruncatedCell && (
          <div
            data-testid="truncated-cell-warning-banner"
            style={{
              padding: '10px 12px',
              marginBottom: '12px',
              backgroundColor: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.4)',
              borderRadius: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              fontSize: '12px',
              color: 'var(--text-primary)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
              <AlertTriangle size={14} style={{ color: 'var(--warn)', flexShrink: 0, marginTop: '2px' }} />
              <span>
                {t(
                  'grid.truncatedCellWarning',
                  'This cell was truncated in the grid preview to save memory. Load the full value before copying or editing.'
                )}
              </span>
            </div>
            {onLoadFullCell && (
              <div>
                <button
                  type="button"
                  disabled={isLoadingFullCell}
                  data-testid="load-full-cell-btn"
                  onClick={async () => {
                    setIsLoadingFullCell(true);
                    try {
                      const fullVal = await onLoadFullCell();
                      if (fullVal !== null) {
                        setLoadedFullValue(fullVal);
                        const fullExtracted = extractCellValue(fullVal);
                        setIsNull(fullExtracted.type === 'null');
                        setEditValue(
                          typeof fullExtracted.rawValue === 'object' && fullExtracted.rawValue !== null
                            ? JSON.stringify(fullExtracted.rawValue, null, 2)
                            : String(fullExtracted.rawValue ?? '')
                        );
                        setViewMode(
                          fullExtracted.displayString.length > LARGE_TEXTAREA_THRESHOLD ? 'raw' : 'formatted'
                        );
                      }
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : String(err));
                    } finally {
                      setIsLoadingFullCell(false);
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '4px 10px',
                    fontSize: '11px',
                    fontWeight: 500,
                    borderRadius: '4px',
                    border: '1px solid rgba(245, 158, 11, 0.5)',
                    backgroundColor: 'var(--btn-bg)',
                    color: 'var(--text-primary)',
                    cursor: isLoadingFullCell ? 'wait' : 'pointer',
                    opacity: isLoadingFullCell ? 0.7 : 1,
                  }}
                >
                  {isLoadingFullCell && <Loader2 size={12} className="animate-spin" />}
                  {isLoadingFullCell
                    ? t('grid.loadingFullCell', 'Loading full value...')
                    : t('grid.loadFullCell', 'Load Full Cell')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Date & Time Intelligence Banner */}
        {dateTimeInfo && !isEditing && (
          <div
            data-testid="datetime-intelligence"
            style={{
              padding: '10px 12px',
              marginBottom: '12px',
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--accent)', fontWeight: 600 }}>
              <Calendar size={13} />
              <span>Date & Time Info</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', color: 'var(--text-primary)', fontSize: '11px' }}>
              <div>
                <span style={{ color: 'var(--text-secondary)' }}>Local: </span>
                <span style={{ fontFamily: 'monospace' }}>{dateTimeInfo.localFormatted}</span>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)' }}>UTC: </span>
                <span style={{ fontFamily: 'monospace' }}>{dateTimeInfo.utcFormatted}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--success)' }}>
                <Clock size={11} />
                <span>{dateTimeInfo.relativeFormatted}</span>
              </div>
            </div>
          </div>
        )}

        {/* Binary BLOB Info & Download Bar */}
        {extracted.type === 'bytes' && !isEditing && typeof extracted.rawValue === 'string' && (
          <div
            data-testid="blob-info-bar"
            style={{
              padding: '8px 12px',
              marginBottom: '12px',
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-primary)' }}>
              <FileCode size={14} style={{ color: 'var(--accent)' }} />
              <span>
                {binaryInfo ? `${binaryInfo.mime} · ${binaryInfo.byteLength.toLocaleString()} bytes` : 'Binary BLOB'}
              </span>
            </div>
            <button
              type="button"
              data-testid="blob-download-btn"
              onClick={async () => {
                try {
                  const ext = binaryInfo?.extension || 'bin';
                  const path = await save({
                    defaultPath: `${columnName}_row${rowIndex ?? 0}.${ext}`,
                    filters: [{ name: `${ext.toUpperCase()} File`, extensions: [ext, 'bin'] }],
                  });
                  if (path) {
                    await saveBase64BinaryFile(path, String(extracted.rawValue));
                    toast.success(`Saved binary file to ${path}`);
                  }
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '3px 8px',
                fontSize: '11px',
                borderRadius: '4px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--btn-bg)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
            >
              <Download size={12} />
              Download File
            </button>
          </div>
        )}

        {/* Image Preview Box */}
        {imageInfo && !isEditing && (
          <div
            data-testid="image-preview"
            style={{
              padding: '10px',
              marginBottom: '12px',
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              alignItems: 'center',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px', width: '100%', color: 'var(--accent)', fontSize: '11px', fontWeight: 600 }}>
              <ImageIcon size={13} />
              <span>Image Preview</span>
            </div>
            <img
              src={imageInfo.src}
              alt="Cell thumbnail preview"
              style={{
                maxWidth: '100%',
                maxHeight: '180px',
                objectFit: 'contain',
                borderRadius: '4px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-grid)',
              }}
            />
          </div>
        )}

        {isEditing ? (
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '12px' }}>
            {cellInfo.isStaged && cellInfo.originalValue !== undefined && (
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                Original database value:{' '}
                <span style={{ fontFamily: 'monospace', color: 'var(--text-primary)' }}>
                  {extractCellValue(cellInfo.originalValue).displayString}
                </span>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--text-primary)' }}>
                <input
                  type="checkbox"
                  checked={isNull}
                  onChange={(e) => setIsNull(e.target.checked)}
                />
                Set as NULL
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <input
                    type="number"
                    min={MIN_CELL_FILE_SIZE_MB}
                    max={MAX_CELL_FILE_SIZE_MB}
                    aria-label={t('grid.maxFileSizeLimit', 'Max file size')}
                    title={t('grid.maxFileSizeLimit', 'Max file size')}
                    data-testid="cell-file-limit-input"
                    value={maxCellFileSizeMb}
                    onChange={(e) => setMaxCellFileSizeMb(Number(e.target.value))}
                    style={{
                      width: '52px',
                      padding: '3px 6px',
                      fontSize: '11px',
                      borderRadius: '4px',
                      border: '1px solid var(--border-color)',
                      backgroundColor: 'var(--btn-bg)',
                      color: 'var(--text-primary)',
                      textAlign: 'right',
                    }}
                  />
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>MB</span>
                </div>
                {isBlobColumn ? (
                <button
                  type="button"
                  disabled={isLoadingFile}
                  data-testid="blob-upload-btn"
                  onClick={async () => {
                    setIsLoadingFile(true);
                    try {
                      const selected = await open({
                        multiple: false,
                        directory: false,
                      });
                      const filePath = Array.isArray(selected) ? selected[0] : selected;
                      if (filePath) {
                        const b64 = await readFileAsBase64(
                          filePath,
                          maxCellFileSizeMb * 1024 * 1024
                        );
                        setPendingBlobBase64(b64);
                        setIsNull(false);
                        setEditValue(b64);
                        toast.success('Loaded file ready to save');
                      }
                    } catch (err) {
                      toast.error(formatFileSizeLimitError(err, t));
                    } finally {
                      setIsLoadingFile(false);
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 8px',
                    fontSize: '11px',
                    borderRadius: '4px',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--btn-bg)',
                    color: 'var(--text-primary)',
                    cursor: isLoadingFile ? 'wait' : 'pointer',
                    opacity: isLoadingFile ? 0.7 : 1,
                  }}
                >
                  {isLoadingFile ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                  {isLoadingFile ? t('grid.loadingFile', 'Reading file...') : 'Upload / Replace File'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isLoadingFile}
                  data-testid="cell-load-file-btn"
                  onClick={async () => {
                    setIsLoadingFile(true);
                    try {
                      const result = await pickAndReadTextFile();
                      if (result) {
                        setIsNull(false);
                        setEditValue(result.text);
                        toast.success(
                          t('grid.loadedFileChars', {
                            count: result.text.length,
                            defaultValue: `Loaded ${result.text.length} characters from file`,
                          })
                        );
                      }
                    } catch (err) {
                      toast.error(formatFileSizeLimitError(err, t));
                    } finally {
                      setIsLoadingFile(false);
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 8px',
                    fontSize: '11px',
                    borderRadius: '4px',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--btn-bg)',
                    color: 'var(--text-primary)',
                    cursor: isLoadingFile ? 'wait' : 'pointer',
                    opacity: isLoadingFile ? 0.7 : 1,
                  }}
                >
                  {isLoadingFile ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                  {isLoadingFile ? t('grid.loadingFile', 'Reading file...') : t('grid.loadFile', 'Load File')}
                </button>
              )}
              </div>
            </div>

            {pendingBlobBase64 !== null && !isNull && (
              <div
                data-testid="blob-upload-ready-banner"
                style={{
                  padding: '6px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-card)',
                  fontSize: '11px',
                  color: 'var(--success)',
                }}
              >
                New binary file loaded ({detectBinaryInfo(pendingBlobBase64)?.byteLength.toLocaleString() ?? pendingBlobBase64.length} bytes) — click Save Changes to apply.
              </div>
            )}

            {!isNull && !isBlobColumn && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '4px 8px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-sidebar)',
                }}
              >
                <Search size={13} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                <input
                  type="search"
                  data-testid="cell-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      jumpToMatch(e.shiftKey ? currentMatchIdx - 1 : currentMatchIdx + 1);
                    }
                  }}
                  placeholder={t('grid.searchInContent', 'Find in content...')}
                  style={{
                    flex: 1,
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    fontSize: '12px',
                    color: 'var(--text-primary)',
                  }}
                />
                {searchQuery.trim() && (
                  <span
                    data-testid="cell-search-count"
                    style={{ fontSize: '11px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}
                  >
                    {matchOffsets.length === 0
                      ? t('grid.noMatches', '0 matches')
                      : `${currentMatchIdx + 1} / ${matchOffsets.length}${hasMoreMatches ? '+' : ''}`}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="cell-search-prev"
                  disabled={matchOffsets.length === 0}
                  onClick={() => jumpToMatch(currentMatchIdx - 1)}
                  title="Previous match (Shift+Enter)"
                  style={{
                    padding: '2px',
                    borderRadius: '4px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    cursor: matchOffsets.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: matchOffsets.length === 0 ? 0.4 : 1,
                  }}
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  type="button"
                  data-testid="cell-search-next"
                  disabled={matchOffsets.length === 0}
                  onClick={() => jumpToMatch(currentMatchIdx + 1)}
                  title="Next match (Enter)"
                  style={{
                    padding: '2px',
                    borderRadius: '4px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    cursor: matchOffsets.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: matchOffsets.length === 0 ? 0.4 : 1,
                  }}
                >
                  <ChevronDown size={14} />
                </button>
              </div>
            )}

            {!isNull &&
              (editValue.length > LARGE_TEXTAREA_THRESHOLD ? (
                <div
                  data-testid="large-cell-codemirror-wrapper"
                  style={{
                    flex: 1,
                    minHeight: '220px',
                    display: 'flex',
                    flexDirection: 'column',
                    border: '1px solid var(--border-color)',
                    borderRadius: '6px',
                    overflow: 'hidden',
                    backgroundColor: 'var(--bg-input)',
                  }}
                >
                  <div style={{ flex: 1, overflow: 'auto' }}>
                    <Suspense
                      fallback={
                        <div style={{ padding: '12px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                          Loading editor...
                        </div>
                      }
                    >
                      <LazyCodeMirror
                        ref={codeMirrorRef}
                        value={editValue}
                        onChange={(val) => setEditValue(val)}
                        height="100%"
                        basicSetup={{
                          lineNumbers: true,
                          foldGutter: false,
                          highlightActiveLine: false,
                        }}
                        style={{ height: '100%', fontSize: '12px' }}
                      />
                    </Suspense>
                  </div>
                </div>
              ) : (
                <textarea
                  ref={textareaRef}
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleSave();
                    }
                  }}
                  placeholder="Enter value..."
                  style={{
                    flex: 1,
                    width: '100%',
                    padding: '10px',
                    backgroundColor: 'var(--bg-input)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '6px',
                    fontFamily: 'monospace',
                    fontSize: '12px',
                    lineHeight: '1.5',
                    resize: 'none',
                    outline: 'none',
                  }}
                />
              ))}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: '8px' }}>
              <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                {t('grid.tipSaveShortcut', 'Tip: Press ⌘+Enter to save')}
              </span>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={handleCancel}
                  style={{
                    padding: '6px 12px',
                    fontSize: '12px',
                    backgroundColor: 'var(--btn-bg)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '4px',
                    cursor: 'pointer',
                  }}
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 14px',
                    fontSize: '12px',
                    backgroundColor: 'var(--success)',
                    color: '#ffffff',
                    fontWeight: 500,
                    border: 'none',
                    borderRadius: '4px',
                    cursor: 'pointer',
                  }}
                >
                  <Save size={13} />
                  {t('grid.saveChanges', 'Save Changes')}
                </button>
              </div>
            </div>
          </div>
        ) : extracted.type === 'null' ? (
          <div
            style={{
              display: 'inline-block',
              padding: '4px 8px',
              backgroundColor: 'var(--code-bg)',
              color: 'var(--text-secondary)',
              borderRadius: '4px',
              fontStyle: 'italic',
              fontSize: '13px',
            }}
          >
            NULL
          </div>
        ) : viewMode === 'tree' && parsedJsonObject ? (
          <JsonTreeView data={parsedJsonObject} />
        ) : extracted.type === 'bytes' && binaryInfo ? (
          <pre
            data-testid="blob-hex-preview"
            style={{
              margin: 0,
              fontFamily: 'var(--font-mono, "JetBrains Mono", Consolas, monospace)',
              fontSize: '11px',
              lineHeight: 1.5,
              color: 'var(--text-secondary)',
              whiteSpace: 'pre',
              overflowX: 'auto',
            }}
          >
            {binaryInfo.hexPreview}
          </pre>
        ) : (
          <>
            {rawText.length > MAX_AUTO_FORMAT_CHARS && (
              <div
                data-testid="large-cell-guard-banner"
                style={{
                  marginBottom: '10px',
                  padding: '8px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-card)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  fontSize: '11px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)' }}>
                  <AlertTriangle size={13} style={{ color: '#f59e0b', flexShrink: 0 }} />
                  <span>
                    Large content ({(rawText.length / (1024 * 1024)).toFixed(2)} MB · {rawText.length.toLocaleString()} chars)
                    {!showFullLarge && rawText.length > MAX_PREVIEW_CHARS
                      ? ` — showing first ${MAX_PREVIEW_CHARS.toLocaleString()} chars`
                      : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {looksLikeJsonString && !forceParseLarge && (
                    <button
                      type="button"
                      data-testid="parse-large-json-btn"
                      onClick={() => {
                        setForceParseLarge(true);
                        setViewMode('formatted');
                      }}
                      style={{
                        padding: '3px 8px',
                        fontSize: '11px',
                        borderRadius: '4px',
                        border: '1px solid var(--border-color)',
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                      }}
                    >
                      Parse JSON
                    </button>
                  )}
                  {!showFullLarge && (viewMode === 'formatted' ? formattedText : rawText).length > MAX_PREVIEW_CHARS && (
                    <button
                      type="button"
                      data-testid="show-full-large-cell-btn"
                      onClick={() => setShowFullLarge(true)}
                      style={{
                        padding: '3px 8px',
                        fontSize: '11px',
                        borderRadius: '4px',
                        border: '1px solid var(--border-color)',
                        backgroundColor: 'var(--btn-bg)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                      }}
                    >
                      Show Full
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="save-large-cell-btn"
                    onClick={async () => {
                      try {
                        const ext = looksLikeJsonString || isJson ? 'json' : 'txt';
                        const path = await save({
                          defaultPath: `${columnName}_row${rowIndex ?? 0}.${ext}`,
                          filters: [{ name: ext.toUpperCase(), extensions: [ext, 'txt'] }],
                        });
                        if (path) {
                          await saveTextFile(path, viewMode === 'formatted' && forceParseLarge ? formattedText : rawText);
                          toast.success(`Saved to ${path}`);
                        }
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : String(err));
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '3px 8px',
                      fontSize: '11px',
                      borderRadius: '4px',
                      border: '1px solid var(--border-color)',
                      backgroundColor: 'var(--btn-bg)',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                    }}
                  >
                    <Download size={11} />
                    Save to File
                  </button>
                </div>
              </div>
            )}
            {(() => {
              const displayContent = viewMode === 'formatted' ? formattedText : rawText;
              if (showFullLarge && displayContent.length > LARGE_TEXTAREA_THRESHOLD) {
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minHeight: '260px' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '4px 8px',
                        borderRadius: '6px',
                        border: '1px solid var(--border-color)',
                        backgroundColor: 'var(--bg-sidebar)',
                      }}
                    >
                      <Search size={13} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                      <input
                        type="text"
                        data-testid="cell-search-input"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            jumpToMatch(e.shiftKey ? currentMatchIdx - 1 : currentMatchIdx + 1);
                          }
                        }}
                        placeholder={t('grid.searchInContent', 'Find in content...')}
                        style={{
                          flex: 1,
                          background: 'transparent',
                          border: 'none',
                          outline: 'none',
                          fontSize: '12px',
                          color: 'var(--text-primary)',
                        }}
                      />
                      {searchQuery.trim() && (
                        <span
                          data-testid="cell-search-count"
                          style={{ fontSize: '11px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}
                        >
                          {matchOffsets.length === 0
                            ? t('grid.noMatches', '0 matches')
                            : `${currentMatchIdx + 1} / ${matchOffsets.length}${hasMoreMatches ? '+' : ''}`}
                        </span>
                      )}
                      <button
                        type="button"
                        data-testid="cell-search-prev"
                        disabled={matchOffsets.length === 0}
                        onClick={() => jumpToMatch(currentMatchIdx - 1)}
                        title="Previous match (Shift+Enter)"
                        style={{
                          padding: '2px',
                          borderRadius: '4px',
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--text-secondary)',
                          cursor: matchOffsets.length === 0 ? 'not-allowed' : 'pointer',
                          opacity: matchOffsets.length === 0 ? 0.4 : 1,
                        }}
                      >
                        <ChevronUp size={14} />
                      </button>
                      <button
                        type="button"
                        data-testid="cell-search-next"
                        disabled={matchOffsets.length === 0}
                        onClick={() => jumpToMatch(currentMatchIdx + 1)}
                        title="Next match (Enter)"
                        style={{
                          padding: '2px',
                          borderRadius: '4px',
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--text-secondary)',
                          cursor: matchOffsets.length === 0 ? 'not-allowed' : 'pointer',
                          opacity: matchOffsets.length === 0 ? 0.4 : 1,
                        }}
                      >
                        <ChevronDown size={14} />
                      </button>
                    </div>
                    <div
                      data-testid="large-cell-readonly-codemirror"
                      style={{
                        flex: 1,
                        minHeight: '220px',
                        border: '1px solid var(--border-color)',
                        borderRadius: '6px',
                        overflow: 'hidden',
                        backgroundColor: 'var(--bg-input)',
                      }}
                    >
                      <Suspense
                        fallback={
                          <div style={{ padding: '12px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                            Loading viewer...
                          </div>
                        }
                      >
                        <LazyCodeMirror
                          ref={codeMirrorRef}
                          value={displayContent}
                          editable={false}
                          readOnly={true}
                          height="100%"
                          basicSetup={{
                            lineNumbers: true,
                            foldGutter: false,
                            highlightActiveLine: false,
                          }}
                          style={{ height: '100%', fontSize: '12px' }}
                        />
                      </Suspense>
                    </div>
                  </div>
                );
              }
              return (
                <pre
                  data-testid="cell-detail-preview-pre"
                  style={{
                    margin: 0,
                    fontFamily: 'var(--font-mono, "JetBrains Mono", Consolas, monospace)',
                    fontSize: '12px',
                    lineHeight: 1.6,
                    color: 'var(--text-primary)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                  }}
                >
                  {!showFullLarge && displayContent.length > MAX_PREVIEW_CHARS
                    ? `${displayContent.slice(0, MAX_PREVIEW_CHARS)}\n\n... (truncated preview at ${MAX_PREVIEW_CHARS.toLocaleString()} chars)`
                    : displayContent}
                </pre>
              );
            })()}
          </>
        )}
      </div>
    </div>
  );
};
