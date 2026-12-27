// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readJsonStorage, writeJsonStorage } from './safeStorage';

describe('safeStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes and reads JSON values round-trip', () => {
    const ok = writeJsonStorage('test-key', { count: 2, items: ['a'] }, 'test');
    expect(ok).toBe(true);
    expect(readJsonStorage('test-key', { count: 0, items: [] as string[] }, 'test')).toEqual({
      count: 2,
      items: ['a'],
    });
  });

  it('returns fallback and logs warning on malformed JSON', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem('bad-json', '{not-valid-json');

    const result = readJsonStorage('bad-json', { fallback: true }, 'bad-context');
    expect(result).toEqual({ fallback: true });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('[storage] failed to read bad-context (bad-json):');
  });

  it('returns false and logs warning when localStorage.setItem throws', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });

    const ok = writeJsonStorage('quota-key', { secret: 'should-not-appear' }, 'quota-context');
    expect(ok).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('[storage] failed to write quota-context (quota-key):');
    expect(JSON.stringify(warnSpy.mock.calls[0])).not.toContain('should-not-appear');
  });
});
