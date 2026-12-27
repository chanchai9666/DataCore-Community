import { useEffect } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { useTabStore } from '../stores/tabStore';
import { useShortcutStore } from '../stores/shortcutStore';
import { extractDroppedFilePaths } from '../utils/fileToQuery';
import {
  isSqliteDatabaseFile,
  openDroppedSqliteFile,
} from '../utils/sqliteDropHelper';

function isEditableKeyboardTarget(target: HTMLElement | null): boolean {
  return Boolean(
    target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        (typeof target.closest === 'function' &&
          Boolean(target.closest('.cm-editor, [contenteditable="true"]'))))
  );
}

interface UseAppGlobalEventsParams {
  t: TFunction;
  onToggleConnectionSwitcher: () => void;
}

/**
 * Registers global browser context-menu guards, SQLite drag-and-drop file handlers,
 * and keyboard listeners for tab jumping (Cmd/Ctrl+1..9) and connection switcher (Cmd/Ctrl+Shift+C).
 */
export function useAppGlobalEvents({
  t,
  onToggleConnectionSwitcher,
}: UseAppGlobalEventsParams) {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          Boolean(target.closest('[contenteditable="true"]')))
      ) {
        return;
      }
      e.preventDefault();
    };

    const handleDragOver = (e: DragEvent) => e.preventDefault();
    const handleSqliteDropPaths = async (paths: string[]) => {
      const sqlitePath = paths.find((p) => isSqliteDatabaseFile(p));
      if (!sqlitePath) return;
      try {
        const opened = await openDroppedSqliteFile(sqlitePath);
        if (opened) {
          toast.success(
            t('status.connectedSuccess', 'Connected to {{name}}', {
              name: opened.connection.name,
            })
          );
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      const paths = extractDroppedFilePaths(e.dataTransfer);
      if (paths.length > 0) {
        void handleSqliteDropPaths(paths);
      }
    };

    window.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);

    let unlistenDragDrop: (() => void) | undefined;
    let dragDropActive = true;
    if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) =>
          getCurrentWindow().onDragDropEvent((event) => {
            if (!dragDropActive) return;
            if (event.payload.type === 'drop' && event.payload.paths?.length) {
              void handleSqliteDropPaths(event.payload.paths);
            }
          })
        )
        .then((fn) => {
          if (dragDropActive) unlistenDragDrop = fn;
          else fn();
        })
        .catch(() => {});
    }

    return () => {
      dragDropActive = false;
      unlistenDragDrop?.();
      window.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, [t]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleTabJumpKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key < '1' || e.key > '9') return;
      if (e.key === '1' && useShortcutStore.getState().preset === 'datagrip') return;
      if (isEditableKeyboardTarget(e.target as HTMLElement | null)) return;
      const tabState = useTabStore.getState();
      const targetTab = tabState.tabs[Number(e.key) - 1];
      if (!targetTab) return;
      e.preventDefault();
      tabState.setActiveTab(targetTab.id);
    };
    window.addEventListener('keydown', handleTabJumpKeyDown);
    return () => window.removeEventListener('keydown', handleTabJumpKeyDown);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleConnectionSwitcherKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== 'c') return;
      if (isEditableKeyboardTarget(e.target as HTMLElement | null)) return;
      e.preventDefault();
      onToggleConnectionSwitcher();
    };
    window.addEventListener('keydown', handleConnectionSwitcherKeyDown);
    return () => window.removeEventListener('keydown', handleConnectionSwitcherKeyDown);
  }, [onToggleConnectionSwitcher]);
}
