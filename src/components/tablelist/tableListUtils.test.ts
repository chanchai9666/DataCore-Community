import { describe, it, expect } from 'vitest';
import { formatApproxRows, formatBytes } from './tableListUtils';

describe('tableListUtils defensive formatting', () => {
  it('formatBytes returns "-" for null, undefined, NaN, and Infinity', () => {
    expect(formatBytes(undefined)).toBe('-');
    expect(formatBytes(null)).toBe('-');
    expect(formatBytes(Number.NaN)).toBe('-');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('-');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
  });

  it('formatApproxRows returns "-" for null, undefined, NaN, Infinity, and negative values', () => {
    expect(formatApproxRows(undefined)).toBe('-');
    expect(formatApproxRows(null)).toBe('-');
    expect(formatApproxRows(Number.NaN)).toBe('-');
    expect(formatApproxRows(Number.POSITIVE_INFINITY)).toBe('-');
    expect(formatApproxRows(-1)).toBe('-');
    expect(formatApproxRows(42)).toBe('~42');
    expect(formatApproxRows(1500)).toBe('~1.5K');
  });
});
