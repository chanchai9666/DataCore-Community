import { describe, it, expect } from 'vitest';
import {
  formatBytes,
  formatDurationClock,
  formatDurationCompact,
  formatDurationElapsed,
} from './format';

describe('formatBytes', () => {
  it('handles nullish, NaN, Infinity, negative, and zero values', () => {
    expect(formatBytes(null)).toBe('-');
    expect(formatBytes(undefined)).toBe('-');
    expect(formatBytes(Number.NaN)).toBe('-');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('-');
    expect(formatBytes(Number.NaN, { nullFallback: '0 B' })).toBe('0 B');
    expect(formatBytes(-10)).toBe('0 B');
    expect(formatBytes(0)).toBe('0 B');
  });

  it('formats KB, MB, GB, and TB with configurable precision', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(5 * 1024 * 1024, { largeUnitDecimals: 2 })).toBe('5.00 MB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.0 GB');
    expect(formatBytes(2.5 * 1024 ** 3, { largeUnitDecimals: 2 })).toBe('2.50 GB');
    expect(formatBytes(3 * 1024 ** 4)).toBe('3.0 TB');
  });
});

describe('duration formatters', () => {
  it('formats seconds as clock string', () => {
    expect(formatDurationClock(-5)).toBe('00:00');
    expect(formatDurationClock(65)).toBe('01:05');
    expect(formatDurationClock(3661)).toBe('01:01:01');
  });

  it('formats milliseconds as compact string', () => {
    expect(formatDurationCompact(500)).toBe('500ms');
    expect(formatDurationCompact(5000)).toBe('5.0s');
    expect(formatDurationCompact(125_000)).toBe('2m 5s');
    expect(formatDurationCompact(3_725_000)).toBe('1h 2m 5s');
  });

  it('formats milliseconds as elapsed string', () => {
    expect(formatDurationElapsed(5000)).toBe('00:05');
    expect(formatDurationElapsed(3_665_000)).toBe('1h 01m 05s');
  });
});
