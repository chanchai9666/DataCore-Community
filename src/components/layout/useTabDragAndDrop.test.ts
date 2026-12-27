// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTabDragAndDrop } from './useTabDragAndDrop';
import { useTabStore } from '../../stores/tabStore';
import type { Tab } from '../../types/db';

function makeTab(id: string, pinned = false): Tab {
  return {
    id,
    title: id,
    type: 'query',
    connectionId: 'conn-1',
    pinned,
    autoCommit: true,
    queryContent: '',
  };
}

function makeMockRect(left: number, width = 120): DOMRect {
  return {
    left,
    right: left + width,
    top: 0,
    bottom: 32,
    width,
    height: 32,
    x: left,
    y: 0,
    toJSON: () => ({}),
  };
}

describe('useTabDragAndDrop', () => {
  beforeEach(() => {
    useTabStore.setState({ tabs: [], activeTabId: null });
  });

  it('reorders unpinned tabs on pointer drag past threshold and suppresses click', () => {
    const t1 = makeTab('t1', false);
    const t2 = makeTab('t2', false);
    const tabs = [t1, t2];
    useTabStore.setState({ tabs, activeTabId: 't1' });

    const reorderTabs = vi.fn();
    const onDragStart = vi.fn();

    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    el1.getBoundingClientRect = () => makeMockRect(0, 120);
    el2.getBoundingClientRect = () => makeMockRect(120, 120);
    const tabRefs = { current: { t1: el1, t2: el2 } };

    const { result } = renderHook(() =>
      useTabDragAndDrop({ tabs, tabRefs, reorderTabs, onDragStart })
    );

    act(() => {
      result.current.handleTabPointerDown(
        {
          button: 0,
          clientX: 180,
          clientY: 16,
          target: el2,
        } as unknown as React.PointerEvent<HTMLDivElement>,
        't2'
      );
    });

    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 20, clientY: 16 }));
    });

    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(result.current.draggedTabId).toBe('t2');
    expect(result.current.dropIndicator).toEqual({ tabId: 't1', position: 'before' });

    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 16 }));
    });

    expect(reorderTabs).toHaveBeenCalledWith('t2', 't1', 'before');
    expect(result.current.draggedTabId).toBeNull();
    expect(result.current.dropIndicator).toBeNull();
    expect(result.current.consumeSuppressedClick('t2')).toBe(true);
    expect(result.current.consumeSuppressedClick('t2')).toBe(false);
  });

  it('clamps unpinned tab drag target to first unpinned tab when dragged over pinned tab', () => {
    const t1 = makeTab('t1', true);
    const t2 = makeTab('t2', false);
    const t3 = makeTab('t3', false);
    const tabs = [t1, t2, t3];
    useTabStore.setState({ tabs, activeTabId: 't3' });

    const reorderTabs = vi.fn();
    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const el3 = document.createElement('div');
    el1.getBoundingClientRect = () => makeMockRect(0, 120);
    el2.getBoundingClientRect = () => makeMockRect(120, 120);
    el3.getBoundingClientRect = () => makeMockRect(240, 120);
    const tabRefs = { current: { t1: el1, t2: el2, t3: el3 } };

    const { result } = renderHook(() =>
      useTabDragAndDrop({ tabs, tabRefs, reorderTabs })
    );

    act(() => {
      result.current.handleTabPointerDown(
        {
          button: 0,
          clientX: 300,
          clientY: 16,
          target: el3,
        } as unknown as React.PointerEvent<HTMLDivElement>,
        't3'
      );
    });

    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 30, clientY: 16 }));
    });

    expect(result.current.dropIndicator).toEqual({ tabId: 't2', position: 'before' });

    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 30, clientY: 16 }));
    });

    expect(reorderTabs).toHaveBeenCalledWith('t3', 't2', 'before');
  });
});
