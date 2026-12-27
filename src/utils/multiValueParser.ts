import { isSafeUnquotedNumber } from '../components/grid/filterUtils';
import { escapeCsvCell } from './csvFormula';

/**
 * Splits raw pasted or typed multi-value text (newlines, tabs, commas, semicolons)
 * into clean, deduplicated string values while preserving order.
 * Handles quoted values (e.g. `'EMP001'`, `"Company, Co."`) and Excel column pastes.
 */
export function parseMultiValues(raw: string): string[] {
  if (!raw || !raw.trim()) return [];

  // Normalize CRLF -> LF
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // If input contains newlines or tabs, prefer splitting by line/tab first so
  // company names with commas (e.g. "Acme, Ltd.") stay intact when pasted from Excel.
  const hasNewlinesOrTabs = /[\n\t]/.test(normalized);
  const rawTokens: string[] = [];

  if (hasNewlinesOrTabs) {
    const lines = normalized.split(/[\n\t]+/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // If a single line has no spaces around quotes and has multiple comma-separated tokens
      // like "101, 102, 103", split by comma only if it doesn't look like a single company/person name
      // with a trailing ", Ltd." / ", Inc." / ", Co."
      if (trimmed.includes(',') && !/,\s*(Ltd|Inc|Co|Corp|LLC|LP|PCL|จำกัด)\.?$/i.test(trimmed)) {
        for (const part of splitCsvRespectingQuotes(trimmed)) {
          if (part) rawTokens.push(part);
        }
      } else {
        rawTokens.push(stripOuterQuotes(trimmed));
      }
    }
  } else {
    for (const part of splitCsvRespectingQuotes(normalized)) {
      if (part) rawTokens.push(part);
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of rawTokens) {
    const cleaned = token.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function splitCsvRespectingQuotes(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoteChar: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoteChar) {
      if (ch === quoteChar) {
        if (input[i + 1] === quoteChar) {
          current += ch;
          i++;
        } else {
          quoteChar = null;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quoteChar = ch;
    } else if (ch === ',' || ch === ';') {
      const trimmed = stripOuterQuotes(current.trim());
      if (trimmed) parts.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }

  const tail = stripOuterQuotes(current.trim());
  if (tail) parts.push(tail);
  return parts;
}

function stripOuterQuotes(s: string): string {
  if (
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2) ||
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2)
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export type CollectorExportFormat = 'sql-in' | 'sql-cte' | 'excel-lines' | 'line-comma' | 'json';

export function formatSqlLiteralList(values: string[], driver?: string): string[] {
  const isMysql = driver === 'mysql' || driver === 'mariadb';
  return values.map((raw) => {
    const v = raw.trim();
    if (isSafeUnquotedNumber(v)) return v;
    const escaped = v.replace(/'/g, "''");
    return `'${isMysql ? escaped.replace(/\\/g, '\\\\') : escaped}'`;
  });
}

/**
 * Formats collected values for internal SQL usage or external apps (Excel, LINE).
 */
export function formatCollectedValues(
  values: string[],
  format: CollectorExportFormat,
  options?: { driver?: string; chunkSize?: number }
): string {
  if (values.length === 0) return '';
  const chunkSize = options?.chunkSize && options.chunkSize > 0 ? options.chunkSize : 0;

  if (format === 'excel-lines') {
    return values.join('\n');
  }

  if (format === 'line-comma') {
    return values.join(', ');
  }

  if (format === 'json') {
    return JSON.stringify(values, null, 2);
  }

  const literals = formatSqlLiteralList(values, options?.driver);

  if (format === 'sql-cte') {
    const rows = literals.map((lit) => `  (${lit})`).join(',\n');
    return `WITH target_values (val) AS (\n  VALUES\n${rows}\n)`;
  }

  // 'sql-in'
  if (chunkSize > 0 && literals.length > chunkSize) {
    const chunks: string[] = [];
    for (let i = 0; i < literals.length; i += chunkSize) {
      chunks.push(`IN (${literals.slice(i, i + chunkSize).join(', ')})`);
    }
    return chunks.join('\n-- OR\n');
  }

  return `IN (${literals.join(', ')})`;
}

/**
 * Generates CSV content with UTF-8 BOM for clean Thai display in Excel.
 */
export function formatCollectedAsCsv(values: string[], header = 'value'): string {
  const lines = [escapeCsvCell(header), ...values.map((v) => escapeCsvCell(v))];
  return `\uFEFF${lines.join('\n')}`;
}
