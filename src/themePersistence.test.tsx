import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { App } from './App';
import { useConnectionStore } from './stores/connectionStore';
import { useTabStore } from './stores/tabStore';

vi.mock('./api/db', () => ({
  getVaultStatus: vi.fn().mockResolvedValue({
    hasMasterPassword: false,
    isUnlocked: true,
    keychainOptIn: false,
  }),
  lockVault: vi.fn().mockResolvedValue(undefined),
  clearSessionCache: vi.fn(),
  getIdleDisconnectMinutes: vi.fn().mockResolvedValue(0),
  touchSessionActivity: vi.fn().mockResolvedValue(undefined),
  dbApi: {
    getConnections: vi.fn().mockResolvedValue([]),
    getSchemaTree: vi.fn().mockResolvedValue([]),
    openSession: vi.fn().mockResolvedValue(undefined),
    closeSession: vi.fn().mockResolvedValue(undefined),
    executeQuery: vi.fn().mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 }),
  },
}));

describe('Theme Persistence in App', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    document.documentElement.className = '';
    document.body.className = '';
    document.documentElement.removeAttribute('data-theme');
    document.body.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-density');
    useConnectionStore.setState({
      connections: [],
      activeConnectionId: null,
      connectedConnectionIds: [],
      loading: false,
      error: null,
    });
    useTabStore.setState({
      tabs: [],
      activeTabId: null,
    });
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('initializes theme from localStorage if set', () => {
    localStorage.setItem('datacore-theme', 'light');

    render(<App />);

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.body.classList.contains('dark')).toBe(false);
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(screen.getByTestId('toolbar-theme-btn')).toBeInTheDocument();
  });

  it('persists theme selection to localStorage and updates classes', () => {
    localStorage.setItem('datacore-theme', 'dark');

    render(<App />);

    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
    fireEvent.click(screen.getByTestId('theme-option-light'));

    expect(localStorage.getItem('datacore-theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.body.classList.contains('dark')).toBe(false);

    // Switch back to dark
    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
    fireEvent.click(screen.getByTestId('theme-option-dark'));

    expect(localStorage.getItem('datacore-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.body.classList.contains('dark')).toBe(true);
  });

  it('initializes warm-paper theme from localStorage and sets data-theme attribute', () => {
    localStorage.setItem('datacore-theme', 'warm-paper');

    render(<App />);

    expect(document.documentElement.getAttribute('data-theme')).toBe('warm-paper');
    expect(document.body.getAttribute('data-theme')).toBe('warm-paper');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('selects warm-paper theme from toolbar theme picker and persists to localStorage', () => {
    localStorage.setItem('datacore-theme', 'dark');

    render(<App />);

    const themePickerBtn = screen.getByTestId('toolbar-theme-btn');
    fireEvent.click(themePickerBtn);

    const warmPaperOption = screen.getByTestId('theme-option-warm-paper');
    fireEvent.click(warmPaperOption);

    expect(localStorage.getItem('datacore-theme')).toBe('warm-paper');
    expect(document.documentElement.getAttribute('data-theme')).toBe('warm-paper');
    expect(document.body.getAttribute('data-theme')).toBe('warm-paper');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('persists system theme and syncs live with matchMedia changes', () => {
    const listeners: Array<(e: MediaQueryListEvent) => void> = [];
    let matchesDark = false;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? matchesDark : false,
      media: query,
      onchange: null,
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.push(cb),
      removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      localStorage.setItem('datacore-theme', 'warm-paper');
      render(<App />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('warm-paper');

      fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
      fireEvent.click(screen.getByTestId('theme-option-system'));

      expect(localStorage.getItem('datacore-theme')).toBe('system');
      expect(document.documentElement.getAttribute('data-theme')).toBeNull();
      expect(document.documentElement.classList.contains('dark')).toBe(false);

      act(() => {
        matchesDark = true;
        listeners.forEach((cb) => cb({ matches: true } as MediaQueryListEvent));
      });
      expect(document.documentElement.classList.contains('dark')).toBe(true);

      act(() => {
        matchesDark = false;
        listeners.forEach((cb) => cb({ matches: false } as MediaQueryListEvent));
      });
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('toggles and persists density mode on documentElement', () => {
    render(<App />);

    expect(document.documentElement.getAttribute('data-density')).toBe('compact');

    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
    fireEvent.click(screen.getByTestId('density-option-comfortable'));

    expect(localStorage.getItem('datacore-density')).toBe('comfortable');
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');

    fireEvent.click(screen.getByTestId('density-option-compact'));
    expect(localStorage.getItem('datacore-density')).toBe('compact');
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
  });

  it('jumps to Nth open tab with Cmd/Ctrl + 1..9 and ignores keystrokes inside inputs', async () => {
    useTabStore.setState({
      tabs: [
        { id: 'tab-1', title: 'Query 1', type: 'query', connectionId: 'c1', autoCommit: true, queryContent: '' },
        { id: 'tab-2', title: 'Query 2', type: 'query', connectionId: 'c1', autoCommit: true, queryContent: '' },
        { id: 'tab-3', title: 'Query 3', type: 'query', connectionId: 'c1', autoCommit: true, queryContent: '' },
      ],
      activeTabId: 'tab-1',
    });

    render(<App />);
    await waitFor(() => {
      fireEvent.keyDown(window, { key: '2', metaKey: true });
      expect(useTabStore.getState().activeTabId).toBe('tab-2');
    });

    fireEvent.keyDown(window, { key: '3', ctrlKey: true });
    expect(useTabStore.getState().activeTabId).toBe('tab-3');

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: '1', metaKey: true });
    expect(useTabStore.getState().activeTabId).toBe('tab-3');
    document.body.removeChild(input);
  });
});
