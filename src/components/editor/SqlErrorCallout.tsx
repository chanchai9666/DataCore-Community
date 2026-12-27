import React, { useState } from 'react';
import {
  AlertCircle,
  Copy,
  Check,
  X,
  CornerDownRight,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { type AppTheme, isDarkTheme } from '../../types/theme';
import type { ParsedSqlError } from '../../utils/sqlErrorParser';

export interface SqlErrorCalloutProps {
  error: ParsedSqlError;
  theme: AppTheme;
  onDismiss: () => void;
  onJumpToLine?: (line: number, column?: number) => void;
}

export const SqlErrorCallout: React.FC<SqlErrorCalloutProps> = React.memo(
  function SqlErrorCallout({ error, theme, onDismiss, onJumpToLine }) {
    const [copied, setCopied] = useState(false);
    const [showRaw, setShowRaw] = useState(false);

    const handleCopy = async () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(error.originalMessage);
        }
        setCopied(true);
        toast.success('Error copied to clipboard');
        setTimeout(() => setCopied(false), 2000);
      } catch {
        toast.error('Failed to copy to clipboard');
      }
    };

    const isDark = isDarkTheme(theme);
    const bgColor = isDark ? '#2b1517' : '#fef2f2';
    const borderColor = isDark ? '#7f1d1d' : '#fecaca';
    const textColor = isDark ? '#fecaca' : '#991b1b';
    const badgeBg = isDark ? '#450a0a' : '#fee2e2';
    const badgeBorder = isDark ? '#991b1b' : '#f87171';

    const hasExtraDetails =
      Boolean(error.originalMessage) &&
      error.originalMessage.trim() !== error.cleanMessage.trim() &&
      error.originalMessage.length > error.cleanMessage.length;

    return (
      <div
        data-testid="sql-error-callout"
        role="alert"
        aria-live="assertive"
        style={{
          backgroundColor: bgColor,
          borderBottom: `1px solid ${borderColor}`,
          borderLeft: '4px solid #ef4444',
          padding: '10px 14px',
          color: textColor,
          fontSize: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          flexShrink: 0,
          zIndex: 10,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <AlertCircle size={16} style={{ color: '#ef4444', flexShrink: 0 }} />
            <span
              style={{
                fontWeight: 600,
                fontSize: '13px',
                color: isDark ? '#f87171' : '#b91c1c',
              }}
            >
              {error.errorType}
            </span>

            {error.errorCode && (
              <span
                data-testid="error-code-badge"
                style={{
                  fontSize: '11px',
                  padding: '1px 6px',
                  borderRadius: '4px',
                  backgroundColor: badgeBg,
                  border: `1px solid ${badgeBorder}`,
                  fontWeight: 500,
                }}
              >
                Code: {error.errorCode}
              </span>
            )}

            {error.driver && error.driver !== 'unknown' && (
              <span
                data-testid="error-driver-badge"
                style={{
                  fontSize: '10px',
                  padding: '1px 5px',
                  borderRadius: '4px',
                  backgroundColor: isDark ? '#374151' : '#e5e7eb',
                  color: isDark ? '#d1d5db' : '#374151',
                  fontWeight: 600,
                  textTransform: 'uppercase',
                }}
              >
                {error.driver}
              </span>
            )}

            {error.line !== undefined && (
              <button
                type="button"
                data-testid="error-line-badge"
                onClick={() => onJumpToLine?.(error.line!, error.column)}
                title="Jump to error line in editor"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '11px',
                  padding: '2px 7px',
                  borderRadius: '4px',
                  backgroundColor: isDark ? '#991b1b' : '#dc2626',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span>
                  Line {error.line}
                  {error.column ? `:${error.column}` : ''}
                </span>
                <CornerDownRight size={11} />
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              data-testid="copy-error-btn"
              onClick={handleCopy}
              title="Copy full error message to clipboard"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '3px 8px',
                borderRadius: '4px',
                border: `1px solid ${borderColor}`,
                backgroundColor: isDark ? '#3b1215' : '#ffffff',
                color: isDark ? '#fca5a5' : '#7f1d1d',
                fontSize: '11px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {copied ? <Check size={12} style={{ color: '#16a34a' }} /> : <Copy size={12} />}
              <span>{copied ? 'Copied!' : 'Copy Error'}</span>
            </button>

            <button
              type="button"
              data-testid="dismiss-error-btn"
              onClick={onDismiss}
              aria-label="Dismiss error"
              title="Dismiss error callout"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '22px',
                height: '22px',
                borderRadius: '4px',
                border: 'none',
                backgroundColor: 'transparent',
                color: isDark ? '#9ca3af' : '#6b7280',
                cursor: 'pointer',
              }}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div
          data-testid="error-callout-message"
          style={{
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            fontSize: '12px',
            lineHeight: '1.45',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            marginTop: '2px',
            color: isDark ? '#fecaca' : '#7f1d1d',
          }}
        >
          {error.cleanMessage || error.originalMessage}
        </div>

        {hasExtraDetails && (
          <div style={{ marginTop: '2px' }}>
            <button
              type="button"
              onClick={() => setShowRaw(!showRaw)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                background: 'none',
                border: 'none',
                color: isDark ? '#f87171' : '#dc2626',
                fontSize: '11px',
                cursor: 'pointer',
                padding: 0,
              }}
            >
              {showRaw ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>{showRaw ? 'Hide full details' : 'Show full details'}</span>
            </button>
            {showRaw && (
              <pre
                data-testid="error-callout-raw"
                style={{
                  marginTop: '4px',
                  padding: '6px 8px',
                  backgroundColor: isDark ? '#1a0b0d' : '#fee2e2',
                  borderRadius: '4px',
                  fontSize: '11px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  maxHeight: '120px',
                  overflowY: 'auto',
                }}
              >
                {error.originalMessage}
              </pre>
            )}
          </div>
        )}
      </div>
    );
  }
);
