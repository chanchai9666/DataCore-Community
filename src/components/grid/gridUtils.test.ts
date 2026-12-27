import { describe, it, expect } from 'vitest';
import { computeInitialColumnWidth, createCellContent, extractCellValue } from './gridUtils';

describe('gridUtils createCellContent', () => {
  it('collapses newlines and tabs into spaces for single-line displayData preview', () => {
    const multilineJson = '[\n  {\n    "id": 1,\n\t"name": "Alice"\n  }\n]';
    const cell = createCellContent(
      { Text: multilineJson },
      { name: 'Data', data_type: 'TEXT', nullable: false }
    );

    expect(cell.kind).toBe('text');
    if (cell.kind === 'text') {
      expect(cell.displayData).toBe('[   {     "id": 1, "name": "Alice"   } ]');
      expect(cell.data).toBe('[   {     "id": 1, "name": "Alice"   } ]');
      expect(cell.allowOverlay).toBe(false);
    }
  });

  it('disables inline overlay for large text', () => {
    const huge = 'a'.repeat(40_000);
    const cell = createCellContent(
      { Text: huge },
      { name: 'Data', data_type: 'TEXT', nullable: false }
    );
    if (cell.kind === 'text') {
      expect(cell.allowOverlay).toBe(false);
      expect(cell.readonly).toBe(true);
      expect(cell.displayData.length).toBe(513);
    }
  });

  it('forces readonly and disables inline overlay for backend-truncated cells', () => {
    const truncated = 'abc… [truncated 500000 bytes]';
    const cell = createCellContent(
      { Text: truncated },
      { name: 'Data', data_type: 'TEXT', nullable: false }
    );
    if (cell.kind === 'text') {
      expect(cell.allowOverlay).toBe(false);
      expect(cell.readonly).toBe(true);
    }
  });

  it('preserves 64-bit BIGINT precision when Integer is serialized as a string', () => {
    const bigIntVal = { Integer: '9007199254740993' } as any;
    const extracted = extractCellValue(bigIntVal);
    expect(extracted.type).toBe('number');
    expect(extracted.rawValue).toBe('9007199254740993');
    expect(extracted.displayString).toBe('9007199254740993');

    const cell = createCellContent(
      bigIntVal,
      { name: 'big_id', data_type: 'BIGINT', nullable: false }
    );
    expect(cell.kind).toBe('text');
    if (cell.kind === 'text') {
      expect(cell.displayData).toBe('9007199254740993');
      expect(cell.data).toBe('9007199254740993');
      expect(cell.contentAlign).toBe('right');
    }
  });

  it('right-aligns numeric cells in createCellContent', () => {
    const intCell = createCellContent(
      { Integer: 42 },
      { name: 'age', data_type: 'INTEGER', nullable: false }
    );
    expect(intCell.kind).toBe('number');
    expect(intCell.contentAlign).toBe('right');

    const textCell = createCellContent(
      { Text: 'hello' },
      { name: 'name', data_type: 'TEXT', nullable: false }
    );
    expect(textCell.kind).toBe('text');
    expect(textCell.contentAlign).toBeUndefined();
  });
});

describe('computeInitialColumnWidth', () => {
  it('clamps short columns to 90px minimum', () => {
    expect(computeInitialColumnWidth('id', [1, 2, 3])).toBe(90);
    expect(computeInitialColumnWidth('a', [])).toBe(90);
  });

  it('sizes columns based on content length between 90px and 300px', () => {
    const width = computeInitialColumnWidth('email', [
      { Text: 'alice@example.com' },
      { Text: 'bob.smith@company.org' },
      null,
    ]);
    expect(width).toBeGreaterThan(90);
    expect(width).toBeLessThan(300);
  });

  it('clamps very long values to 300px maximum', () => {
    expect(computeInitialColumnWidth('bio', [{ Text: 'x'.repeat(200) }])).toBe(300);
  });
});
