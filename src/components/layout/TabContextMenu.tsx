import React, { useEffect, useRef } from 'react';
import { Database, X, Pin, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useContextMenuPosition } from '../../hooks/useContextMenuPosition';
import type { Tab } from '../../types/db';
import { type AppTheme } from '../../types/theme';

export interface TabContextMenuState {
  tabId: string;
  mouseX: number;
  mouseY: number;
}

interface TabContextMenuProps {
  menu: TabContextMenuState;
  tabs: Tab[];
  connectedConnectionIds: string[];
  theme: AppTheme;
  onCloseTab: (tabId: string) => void;
  onCloseTabs: (tabIds: string[]) => void;
  onTogglePinTab: (tabId: string) => void;
  onDismiss: () => void;
}

export const TabContextMenu: React.FC<TabContextMenuProps> = React.memo(function TabContextMenu({
  menu,
  tabs,
  connectedConnectionIds,
  onCloseTab,
  onCloseTabs,
  onTogglePinTab,
  onDismiss,
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const position = useContextMenuPosition(menu, menuRef);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDismiss();
      }
    };
    const handleBlur = () => onDismiss();
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleBlur);
    };
  }, [onDismiss]);

  const targetIndex = tabs.findIndex((tb) => tb.id === menu.tabId);
  const targetTab = targetIndex >= 0 ? tabs[targetIndex] : null;
  if (!targetTab) return null;

  const otherUnpinnedIds = tabs
    .filter((tb) => tb.id !== targetTab.id && !tb.pinned)
    .map((tb) => tb.id);
  const rightUnpinnedIds = tabs
    .slice(targetIndex + 1)
    .filter((tb) => !tb.pinned)
    .map((tb) => tb.id);
  const leftUnpinnedIds = tabs
    .slice(0, targetIndex)
    .filter((tb) => !tb.pinned)
    .map((tb) => tb.id);
  const allUnpinnedIds = tabs.filter((tb) => !tb.pinned).map((tb) => tb.id);
  const sameConnUnpinnedIds = tabs
    .filter((tb) => tb.connectionId === targetTab.connectionId && !tb.pinned)
    .map((tb) => tb.id);
  const unloadedUnpinnedIds = tabs
    .filter((tb) => {
      if (tb.pinned) return false;
      if (tb.type === 'saved-queries' || !tb.connectionId) return false;
      const connOk = connectedConnectionIds.includes(tb.connectionId);
      const needsLazyLoad = tb.type === 'table' || tb.type === 'table-list';
      const loadedOk = needsLazyLoad ? Boolean(tb.isLoaded) : true;
      return !connOk || !loadedOk;
    })
    .map((tb) => tb.id);

  const menuItemClass = (disabled?: boolean, danger?: boolean) =>
    `w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
      disabled
        ? 'opacity-40 cursor-not-allowed'
        : danger
        ? 'text-danger hover:bg-red-500/10'
        : 'text-text hover:bg-sel/50'
    }`;

  const dividerClass = 'my-1 border-t border-line';

  return (
    <div
      ref={menuRef}
      data-testid="tab-context-menu"
      role="menu"
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
      }}
      className="fixed z-50 w-60 rounded-lg shadow-[var(--shadow-popover)] border border-line bg-panel text-text py-1 select-none"
    >
      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close"
        onClick={() => {
          onCloseTab(targetTab.id);
          onDismiss();
        }}
        className={menuItemClass(false)}
      >
        <X className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span>{t('layout.closeTab', 'Close tab')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close-others"
        disabled={otherUnpinnedIds.length === 0}
        onClick={() => {
          onCloseTabs(otherUnpinnedIds);
          onDismiss();
        }}
        className={menuItemClass(otherUnpinnedIds.length === 0)}
      >
        <span className="w-3.5 shrink-0" />
        <span>{t('layout.closeOtherTabs', 'Close Other Tabs')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close-right"
        disabled={rightUnpinnedIds.length === 0}
        onClick={() => {
          onCloseTabs(rightUnpinnedIds);
          onDismiss();
        }}
        className={menuItemClass(rightUnpinnedIds.length === 0)}
      >
        <span className="w-3.5 shrink-0" />
        <span>{t('layout.closeToRight', 'Close to the Right')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close-left"
        disabled={leftUnpinnedIds.length === 0}
        onClick={() => {
          onCloseTabs(leftUnpinnedIds);
          onDismiss();
        }}
        className={menuItemClass(leftUnpinnedIds.length === 0)}
      >
        <span className="w-3.5 shrink-0" />
        <span>{t('layout.closeToLeft', 'Close to the Left')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close-all"
        disabled={allUnpinnedIds.length === 0}
        onClick={() => {
          onCloseTabs(allUnpinnedIds);
          onDismiss();
        }}
        className={menuItemClass(allUnpinnedIds.length === 0, true)}
      >
        <span className="w-3.5 shrink-0" />
        <span>{t('layout.closeAllTabs', 'Close All Tabs')}</span>
      </button>

      <div className={dividerClass} />

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close-connection"
        disabled={sameConnUnpinnedIds.length === 0}
        onClick={() => {
          onCloseTabs(sameConnUnpinnedIds);
          onDismiss();
        }}
        className={menuItemClass(sameConnUnpinnedIds.length === 0)}
      >
        <Database className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span className="truncate">
          {t('layout.closeConnectionTabs', 'Close Tabs for This Connection')}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-close-unloaded"
        disabled={unloadedUnpinnedIds.length === 0}
        onClick={() => {
          onCloseTabs(unloadedUnpinnedIds);
          onDismiss();
        }}
        className={menuItemClass(unloadedUnpinnedIds.length === 0)}
      >
        <span className="w-3.5 shrink-0" />
        <span>{t('layout.closeUnloadedTabs', 'Close Unloaded Tabs')}</span>
      </button>

      <div className={dividerClass} />

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-pin"
        onClick={() => {
          onTogglePinTab(targetTab.id);
          onDismiss();
        }}
        className={menuItemClass(false)}
      >
        <Pin className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span>
          {targetTab.pinned
            ? t('layout.unpinTab', 'Unpin Tab')
            : t('layout.pinTab', 'Pin Tab')}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="ctx-tab-copy-name"
        onClick={() => {
          const name = targetTab.tableName || targetTab.title;
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(name).catch(() => {});
          }
          onDismiss();
        }}
        className={menuItemClass(false)}
      >
        <Copy className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span>{t('layout.copyTabName', 'Copy Name')}</span>
      </button>
    </div>
  );
});
