// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDensity } from './useDensity';

describe('useDensity', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-density');
  });

  it('defaults to compact when data-density attribute is absent', () => {
    const { result } = renderHook(() => useDensity());
    expect(result.current).toBe('compact');
  });

  it('reactively updates when documentElement data-density changes', async () => {
    const { result } = renderHook(() => useDensity());
    expect(result.current).toBe('compact');

    await act(async () => {
      document.documentElement.setAttribute('data-density', 'comfortable');
      await Promise.resolve();
    });
    expect(result.current).toBe('comfortable');

    await act(async () => {
      document.documentElement.setAttribute('data-density', 'compact');
      await Promise.resolve();
    });
    expect(result.current).toBe('compact');
  });
});
