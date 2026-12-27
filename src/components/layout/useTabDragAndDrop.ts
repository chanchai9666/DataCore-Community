import { useState, useRef, useCallback, useEffect } from 'react';
import { useTabStore } from '../../stores/tabStore';
import type { Tab } from '../../types/db';

export interface TabDropIndicator {
  tabId: string;
  position: 'before' | 'after';
}

interface UseTabDragAndDropParams {
  tabs: Tab[];
  tabRefs: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
  reorderTabs: (sourceId: string, targetId: string, position: 'before' | 'after') => void;
  onDragStart?: () => void;
}

export function useTabDragAndDrop({
  tabs,
  tabRefs,
  reorderTabs,
  onDragStart,
}: UseTabDragAndDropParams) {
  const pointerDragRef = useRef<{
    tabId: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const dropIndicatorRef = useRef<TabDropIndicator | null>(null);
  const suppressNextClickTabIdRef = useRef<string | null>(null);
  const pointerDragCleanupRef = useRef<(() => void) | null>(null);

  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<TabDropIndicator | null>(null);

  const resolveTabDropTarget = useCallback(
    (sourceId: string, targetTab: Tab, rawPosition: 'before' | 'after', tabList: Tab[] = tabs) => {
      const sourceTab = tabList.find((t) => t.id === sourceId);
      if (!sourceTab) return null;
      const sourcePinned = Boolean(sourceTab.pinned);
      const targetPinned = Boolean(targetTab.pinned);

      if (sourcePinned === targetPinned) {
        if (targetTab.id === sourceId) return null;
        return { tabId: targetTab.id, position: rawPosition };
      }

      if (sourcePinned) {
        const pinnedTabs = tabList.filter((t) => Boolean(t.pinned));
        const lastPinned = pinnedTabs[pinnedTabs.length - 1];
        if (!lastPinned || lastPinned.id === sourceId) return null;
        return { tabId: lastPinned.id, position: 'after' as const };
      }

      const firstUnpinned = tabList.find((t) => !t.pinned);
      if (!firstUnpinned || firstUnpinned.id === sourceId) return null;
      return { tabId: firstUnpinned.id, position: 'before' as const };
    },
    [tabs]
  );

  useEffect(() => {
    return () => {
      pointerDragCleanupRef.current?.();
      pointerDragCleanupRef.current = null;
    };
  }, []);

  const handleTabPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, tabId: string) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('button')) return;

      pointerDragCleanupRef.current?.();
      pointerDragRef.current = {
        tabId,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
      dropIndicatorRef.current = null;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const drag = pointerDragRef.current;
        if (!drag) return;
        if (!drag.active) {
          const dist = Math.hypot(moveEvent.clientX - drag.startX, moveEvent.clientY - drag.startY);
          if (dist < 5) return;
          drag.active = true;
          setDraggedTabId(drag.tabId);
          onDragStart?.();
        }

        const currentTabs = useTabStore.getState().tabs;
        const items = currentTabs
          .map((t) => ({
            tab: t,
            rect: tabRefs.current[t.id]?.getBoundingClientRect(),
          }))
          .filter((item): item is { tab: Tab; rect: DOMRect } => Boolean(item.rect && item.rect.width > 0));
        if (items.length === 0) return;

        let best = items[0];
        let rawPos: 'before' | 'after' = 'before';
        if (moveEvent.clientX < items[0].rect.left) {
          best = items[0];
          rawPos = 'before';
        } else if (moveEvent.clientX > items[items.length - 1].rect.right) {
          best = items[items.length - 1];
          rawPos = 'after';
        } else {
          let bestDist = Infinity;
          for (const item of items) {
            if (moveEvent.clientX >= item.rect.left && moveEvent.clientX <= item.rect.right) {
              best = item;
              break;
            }
            const center = item.rect.left + item.rect.width / 2;
            const d = Math.abs(moveEvent.clientX - center);
            if (d < bestDist) {
              bestDist = d;
              best = item;
            }
          }
          const midpoint = best.rect.left + best.rect.width / 2;
          rawPos = moveEvent.clientX >= midpoint ? 'after' : 'before';
        }

        const resolved = resolveTabDropTarget(drag.tabId, best.tab, rawPos, currentTabs);
        dropIndicatorRef.current = resolved;
        setDropIndicator((prev) => {
          if (!resolved) return null;
          if (prev?.tabId === resolved.tabId && prev?.position === resolved.position) {
            return prev;
          }
          return resolved;
        });
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUpOrCancel);
        window.removeEventListener('pointercancel', handlePointerUpOrCancel);
        pointerDragCleanupRef.current = null;
      };

      const handlePointerUpOrCancel = (upEvent: PointerEvent) => {
        cleanup();
        const drag = pointerDragRef.current;
        const indicator = dropIndicatorRef.current;
        pointerDragRef.current = null;
        dropIndicatorRef.current = null;
        setDraggedTabId(null);
        setDropIndicator(null);

        if (drag?.active) {
          suppressNextClickTabIdRef.current = drag.tabId;
          setTimeout(() => {
            if (suppressNextClickTabIdRef.current === drag.tabId) {
              suppressNextClickTabIdRef.current = null;
            }
          }, 0);
          if (upEvent.type === 'pointerup' && indicator) {
            reorderTabs(drag.tabId, indicator.tabId, indicator.position);
          }
        }
      };

      pointerDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUpOrCancel);
      window.addEventListener('pointercancel', handlePointerUpOrCancel);
    },
    [onDragStart, reorderTabs, resolveTabDropTarget, tabRefs]
  );

  const consumeSuppressedClick = useCallback((tabId: string): boolean => {
    if (suppressNextClickTabIdRef.current === tabId) {
      suppressNextClickTabIdRef.current = null;
      return true;
    }
    return false;
  }, []);

  return {
    draggedTabId,
    dropIndicator,
    handleTabPointerDown,
    consumeSuppressedClick,
  };
}
