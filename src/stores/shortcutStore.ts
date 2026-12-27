import { create } from 'zustand';
import { readJsonStorage, writeJsonStorage } from '../utils/safeStorage';

export type KeymapPreset = 'datacore' | 'tableplus' | 'datagrip' | 'vscode';

export interface KeymapConfig {
  name: string;
  description: string;
  runQuery: { mac: string[]; win: string[] };
  newQuery: { mac: string[]; win: string[] };
  commandPalette: { mac: string[]; win: string[] };
  searchTables: { mac: string[]; win: string[] };
  toggleSidebar: { mac: string[]; win: string[] };
  closeTab: { mac: string[]; win: string[] };
}

export interface CustomShortcutBinding {
  mac: string[];
  win: string[];
}

export const KEYMAP_PRESET_CONFIGS: Record<KeymapPreset, KeymapConfig> = {
  datacore: {
    name: 'DataCore (Default)',
    description: 'Native Apple-inspired keymap optimized for speed and clarity',
    runQuery: { mac: ['⌘', 'Enter'], win: ['Ctrl', 'Enter'] },
    newQuery: { mac: ['⌘', 'T'], win: ['Ctrl', 'T'] },
    commandPalette: { mac: ['⌘', 'K'], win: ['Ctrl', 'K'] },
    searchTables: { mac: ['⌘', 'P'], win: ['Ctrl', 'P'] },
    toggleSidebar: { mac: ['⌘', 'B'], win: ['Ctrl', 'B'] },
    closeTab: { mac: ['⌘', 'W'], win: ['Ctrl', 'W'] },
  },
  tableplus: {
    name: 'TablePlus',
    description: 'Familiar TablePlus shortcuts for instant muscle-memory transition',
    runQuery: { mac: ['⌘', 'R'], win: ['Ctrl', 'R'] },
    newQuery: { mac: ['⌘', 'T'], win: ['Ctrl', 'T'] },
    commandPalette: { mac: ['⌘', 'K'], win: ['Ctrl', 'K'] },
    searchTables: { mac: ['⌘', 'P'], win: ['Ctrl', 'P'] },
    toggleSidebar: { mac: ['⌘', 'B'], win: ['Ctrl', 'B'] },
    closeTab: { mac: ['⌘', 'W'], win: ['Ctrl', 'W'] },
  },
  datagrip: {
    name: 'DataGrip / JetBrains',
    description: 'JetBrains IDE style database shortcuts (Cmd+Enter, Cmd+N, Cmd+O)',
    runQuery: { mac: ['⌘', 'Enter'], win: ['Ctrl', 'Enter'] },
    newQuery: { mac: ['⌘', 'N'], win: ['Ctrl', 'N'] },
    commandPalette: { mac: ['⇧', '⇧'], win: ['Shift', 'Shift'] },
    searchTables: { mac: ['⌘', 'O'], win: ['Ctrl', 'O'] },
    toggleSidebar: { mac: ['⌘', '1'], win: ['Alt', '1'] },
    closeTab: { mac: ['⌘', 'W'], win: ['Ctrl', 'F4'] },
  },
  vscode: {
    name: 'VS Code',
    description: 'Visual Studio Code standard keys (Cmd+Shift+P, Cmd+P, Cmd+B)',
    runQuery: { mac: ['⌘', 'Enter'], win: ['Ctrl', 'Enter'] },
    newQuery: { mac: ['⌘', 'N'], win: ['Ctrl', 'N'] },
    commandPalette: { mac: ['⌘', '⇧', 'P'], win: ['Ctrl', 'Shift', 'P'] },
    searchTables: { mac: ['⌘', 'P'], win: ['Ctrl', 'P'] },
    toggleSidebar: { mac: ['⌘', 'B'], win: ['Ctrl', 'B'] },
    closeTab: { mac: ['⌘', 'W'], win: ['Ctrl', 'W'] },
  },
};

const STORAGE_KEY = 'datacore_keymap_preset';
const CUSTOM_BINDINGS_STORAGE_KEY = 'datacore_custom_keybindings';

function loadStoredPreset(): KeymapPreset {
  if (typeof window === 'undefined') return 'datacore';
  try {
    const val = localStorage.getItem(STORAGE_KEY) as KeymapPreset | null;
    if (val && ['datacore', 'tableplus', 'datagrip', 'vscode'].includes(val)) {
      return val;
    }
  } catch {
    // Ignore storage error
  }
  return 'datacore';
}

function loadStoredCustomBindings(): Record<string, CustomShortcutBinding> {
  const parsed = readJsonStorage<unknown>(CUSTOM_BINDINGS_STORAGE_KEY, null, 'custom-shortcuts');
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, CustomShortcutBinding>)
    : {};
}

function saveCustomBindings(bindings: Record<string, CustomShortcutBinding>) {
  writeJsonStorage(CUSTOM_BINDINGS_STORAGE_KEY, bindings, 'custom-shortcuts');
}

const MODIFIER_ONLY_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt', 'CapsLock']);

export function normalizeEventKeyLabel(key: string): string {
  if (key === ' ') return 'Space';
  if (key === 'ArrowLeft') return '←';
  if (key === 'ArrowRight') return '→';
  if (key === 'ArrowUp') return '↑';
  if (key === 'ArrowDown') return '↓';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function formatKeyEventToCombo(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>
): CustomShortcutBinding | null {
  if (!e.key || MODIFIER_ONLY_KEYS.has(e.key)) return null;
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !/^F\d{1,2}$/i.test(e.key)) {
    return null;
  }

  const keyLabel = normalizeEventKeyLabel(e.key);
  const mac: string[] = [];
  const win: string[] = [];

  if (e.metaKey || e.ctrlKey) {
    mac.push('⌘');
    win.push('Ctrl');
  }
  if (e.altKey) {
    mac.push('⌥');
    win.push('Alt');
  }
  if (e.shiftKey) {
    mac.push('⇧');
    win.push('Shift');
  }

  mac.push(keyLabel);
  win.push(keyLabel);

  return { mac, win };
}

export function matchesKeyCombo(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
  combo: string[] | undefined
): boolean {
  if (!combo || combo.length === 0) return false;
  const needMod = combo.includes('⌘') || combo.includes('Ctrl');
  const needShift = combo.includes('⇧') || combo.includes('Shift');
  const needAlt = combo.includes('⌥') || combo.includes('Alt');

  const hasMod = Boolean(e.metaKey || e.ctrlKey);
  if (hasMod !== needMod || Boolean(e.shiftKey) !== needShift || Boolean(e.altKey) !== needAlt) {
    return false;
  }

  const keyToken = combo.find(
    (k) => !['⌘', 'Ctrl', '⇧', 'Shift', '⌥', 'Alt'].includes(k)
  );
  if (!keyToken) return false;
  return normalizeEventKeyLabel(e.key) === normalizeEventKeyLabel(keyToken);
}

export interface ShortcutStoreState {
  preset: KeymapPreset;
  customBindings: Record<string, CustomShortcutBinding>;
  setPreset: (preset: KeymapPreset) => void;
  setCustomBinding: (shortcutId: string, binding: CustomShortcutBinding) => void;
  resetCustomBinding: (shortcutId: string) => void;
  resetAllCustomBindings: () => void;
}

export const useShortcutStore = create<ShortcutStoreState>((set) => ({
  preset: loadStoredPreset(),
  customBindings: loadStoredCustomBindings(),
  setPreset: (preset: KeymapPreset) => {
    try {
      localStorage.setItem(STORAGE_KEY, preset);
    } catch {
      // Ignore storage error
    }
    set({ preset });
  },
  setCustomBinding: (shortcutId: string, binding: CustomShortcutBinding) => {
    set((state) => {
      const next = { ...state.customBindings, [shortcutId]: binding };
      saveCustomBindings(next);
      return { customBindings: next };
    });
  },
  resetCustomBinding: (shortcutId: string) => {
    set((state) => {
      const next = { ...state.customBindings };
      delete next[shortcutId];
      saveCustomBindings(next);
      return { customBindings: next };
    });
  },
  resetAllCustomBindings: () => {
    saveCustomBindings({});
    set({ customBindings: {} });
  },
}));
