import { describe, it, expect } from 'vitest';
import {
  buildFileToQuerySql,
  escapeSqlStringLiteral,
  extractDroppedFilePaths,
  getDataFileFormat,
  isSupportedDataFile,
} from './fileToQuery';

describe('fileToQuery utilities', () => {
  it('detects supported file extensions case-insensitively', () => {
    expect(isSupportedDataFile('/tmp/sales.csv')).toBe(true);
    expect(isSupportedDataFile('/tmp/EVENTS.PARQUET')).toBe(true);
    expect(isSupportedDataFile('/tmp/logs.ndjson')).toBe(true);
    expect(isSupportedDataFile('/tmp/items.jsonl')).toBe(true);
    expect(isSupportedDataFile('/tmp/data.tsv')).toBe(true);
    expect(isSupportedDataFile('/tmp/notes.txt')).toBe(false);
    expect(getDataFileFormat('archive.parquet')).toBe('parquet');
  });

  it('escapes single quotes in file paths', () => {
    expect(escapeSqlStringLiteral("/Users/o'malley/data.csv")).toBe(
      "/Users/o''malley/data.csv"
    );
  });

  it('generates native DuckDB queries for parquet, csv, tsv, and json', () => {
    const pq = buildFileToQuerySql('/data/events.parquet', 'duckdb');
    expect(pq?.isDuckdbNative).toBe(true);
    expect(pq?.sql).toContain("read_parquet('/data/events.parquet')");

    const csv = buildFileToQuerySql('/data/sales.csv', 'duckdb');
    expect(csv?.sql).toContain("read_csv_auto('/data/sales.csv')");

    const tsv = buildFileToQuerySql('/data/tab.tsv', 'duckdb');
    expect(tsv?.sql).toContain("read_csv_auto('/data/tab.tsv', delim='\\t')");

    const js = buildFileToQuerySql('/data/users.json', 'duckdb');
    expect(js?.sql).toContain("read_json_auto('/data/users.json')");
  });

  it('includes helpful DuckDB hint comment when active driver is not duckdb', () => {
    const res = buildFileToQuerySql('/data/sales.csv', 'postgres');
    expect(res?.isDuckdbNative).toBe(false);
    expect(res?.sql).toContain('-- DuckDB File-to-Query (sales.csv)');
    expect(res?.sql).toContain("read_csv_auto('/data/sales.csv')");
  });

  it('extracts paths from FileList or file:// URI list', () => {
    const mockFile = { name: 'orders.parquet', path: '/Users/dev/orders.parquet' };
    expect(
      extractDroppedFilePaths({
        files: [mockFile] as unknown as FileList,
        getData: () => '',
      } as unknown as DataTransfer)
    ).toEqual(['/Users/dev/orders.parquet']);

    expect(
      extractDroppedFilePaths({
        files: [] as unknown as FileList,
        getData: (type: string) =>
          type === 'text/uri-list' ? 'file:///Users/dev/my%20data.csv' : '',
      } as unknown as DataTransfer)
    ).toEqual(['/Users/dev/my data.csv']);
  });
});
