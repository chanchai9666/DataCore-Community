import { describe, it, expect } from 'vitest';
import {
  parseMultiValues,
  formatCollectedValues,
  formatCollectedAsCsv,
} from './multiValueParser';

describe('multiValueParser', () => {
  it('parses comma-separated, newline-separated, and quoted values with deduplication', () => {
    expect(parseMultiValues('101, 102, 101, 103')).toEqual(['101', '102', '103']);
    expect(parseMultiValues("EMP001\nEMP002\r\nEMP001\n'EMP003'")).toEqual([
      'EMP001',
      'EMP002',
      'EMP003',
    ]);
  });

  it('preserves company names with commas when pasted from Excel lines', () => {
    const pasted = 'Acme, Ltd.\nบริษัท ทดสอบ จำกัด\nGlobal Corp, Inc.';
    expect(parseMultiValues(pasted)).toEqual([
      'Acme, Ltd.',
      'บริษัท ทดสอบ จำกัด',
      'Global Corp, Inc.',
    ]);
  });

  it('formats collected values for SQL IN, CTE, Excel, LINE, and JSON', () => {
    const values = ['101', '007', "O'Reilly"];

    expect(formatCollectedValues(values, 'sql-in')).toBe("IN (101, '007', 'O''Reilly')");
    expect(formatCollectedValues(values, 'excel-lines')).toBe("101\n007\nO'Reilly");
    expect(formatCollectedValues(values, 'line-comma')).toBe("101, 007, O'Reilly");
    expect(formatCollectedValues(values, 'sql-cte')).toContain('WITH target_values (val) AS');
    expect(JSON.parse(formatCollectedValues(values, 'json'))).toEqual(values);
  });

  it('splits large SQL IN lists into chunks when chunkSize is set', () => {
    const values = ['1', '2', '3', '4', '5'];
    expect(formatCollectedValues(values, 'sql-in', { chunkSize: 2 })).toBe(
      'IN (1, 2)\n-- OR\nIN (3, 4)\n-- OR\nIN (5)'
    );
  });

  it('formats CSV with UTF-8 BOM for Excel compatibility', () => {
    const csv = formatCollectedAsCsv(['บริษัท เอ', 'EMP01'], 'company');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"company"');
    expect(csv).toContain('"บริษัท เอ"');
  });

  it('neutralizes CSV formula injection in headers and values', () => {
    const csv = formatCollectedAsCsv(
      ['=CMD|" /C calc"!A0', '+1+1', '-2+3', '@SUM(A1)', '  =1+1', '\t=1', '\r=1'],
      '=header'
    );
    expect(csv).toContain(`"'=header"`);
    expect(csv).toContain(`"'=CMD|"" /C calc""!A0"`);
    expect(csv).toContain(`"'+1+1"`);
    expect(csv).toContain(`"'-2+3"`);
    expect(csv).toContain(`"'@SUM(A1)"`);
    expect(csv).toContain(`"'  =1+1"`);
    expect(csv).toContain(`"'\t=1"`);
    expect(csv).toContain(`"'\r=1"`);
  });
});
