export type SupportedDataFileFormat = 'csv' | 'tsv' | 'parquet' | 'json';

const EXTENSION_MAP: Record<string, SupportedDataFileFormat> = {
  csv: 'csv',
  tsv: 'tsv',
  parquet: 'parquet',
  json: 'json',
  ndjson: 'json',
  jsonl: 'json',
};

export function getFileExtension(pathOrName: string): string {
  const clean = pathOrName.trim().split('?')[0].split('#')[0];
  const lastDot = clean.lastIndexOf('.');
  if (lastDot < 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot + 1).toLowerCase();
}

export function getDataFileFormat(pathOrName: string): SupportedDataFileFormat | null {
  const ext = getFileExtension(pathOrName);
  return EXTENSION_MAP[ext] ?? null;
}

export function isSupportedDataFile(pathOrName: string): boolean {
  return getDataFileFormat(pathOrName) !== null;
}

export function getFileBaseName(pathOrName: string): string {
  const normalized = pathOrName.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

import { escapeSqlStringLiteral } from '../api/queryBuilder';
export { escapeSqlStringLiteral };

/**
 * Extracts a usable file path from a browser DragEvent (supporting Tauri/WebView File.path,
 * file:// URI lists, or plain File.name fallback).
 */
export function extractDroppedFilePaths(dataTransfer: DataTransfer | null): string[] {
  if (!dataTransfer) return [];
  const paths: string[] = [];

  if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (let i = 0; i < dataTransfer.files.length; i++) {
      const file = dataTransfer.files[i] as File & { path?: string };
      const resolved = file.path && file.path.trim() ? file.path : file.name;
      if (resolved) {
        paths.push(resolved);
      }
    }
  }

  if (paths.length === 0) {
    const uriList = dataTransfer.getData?.('text/uri-list') || dataTransfer.getData?.('text/plain') || '';
    for (const rawLine of uriList.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('file://')) {
        try {
          paths.push(decodeURIComponent(line.replace(/^file:\/\//, '')));
        } catch {
          paths.push(line.replace(/^file:\/\//, ''));
        }
      }
    }
  }

  return paths;
}

export interface FileToQueryResult {
  sql: string;
  format: SupportedDataFileFormat;
  fileName: string;
  isDuckdbNative: boolean;
}

/**
 * Generates a DuckDB SQL SELECT query for a dropped .csv, .tsv, .parquet, or .json/.ndjson file.
 */
export function buildFileToQuerySql(
  filePath: string,
  driver?: string,
  limit = 100
): FileToQueryResult | null {
  const format = getDataFileFormat(filePath);
  if (!format) return null;

  const escaped = escapeSqlStringLiteral(filePath);
  const fileName = getFileBaseName(filePath);
  const isDuckdbNative = (driver || '').toLowerCase() === 'duckdb';

  let selectExpr = '';
  switch (format) {
    case 'parquet':
      selectExpr = `SELECT *\nFROM read_parquet('${escaped}')\nLIMIT ${limit};`;
      break;
    case 'csv':
      selectExpr = `SELECT *\nFROM read_csv_auto('${escaped}')\nLIMIT ${limit};`;
      break;
    case 'tsv':
      selectExpr = `SELECT *\nFROM read_csv_auto('${escaped}', delim='\\t')\nLIMIT ${limit};`;
      break;
    case 'json':
      selectExpr = `SELECT *\nFROM read_json_auto('${escaped}')\nLIMIT ${limit};`;
      break;
  }

  if (isDuckdbNative) {
    return { sql: selectExpr, format, fileName, isDuckdbNative: true };
  }

  return {
    sql: `-- DuckDB File-to-Query (${fileName})\n-- Connect to a DuckDB database to execute this query directly:\n${selectExpr}`,
    format,
    fileName,
    isDuckdbNative: false,
  };
}
