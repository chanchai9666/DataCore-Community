import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MainToolbar } from './MainToolbar';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import { useTransferMonitorStore } from '../../stores/transferMonitorStore';
import i18n from '../../i18n';
import type { ConnectionConfig } from '../../types/db';

describe('MainToolbar Component', () => {
  const mockConn: ConnectionConfig = {
    id: 'c1',
    name: 'Production DB',
    driver: 'postgres',
    database: 'analytics',
  };

  beforeEach(() => {
    useConnectionStore.setState({
      connections: [mockConn],
      activeConnectionId: null,
      connectedConnectionIds: [],
      loading: false,
      error: null,
    });
    useTabStore.setState({
      tabs: [],
      activeTabId: null,
    });
    useTransferMonitorStore.getState().reset();
  });

  it('renders standard desktop toolbar items', () => {
    render(<MainToolbar />);
    expect(screen.getByRole('button', { name: /connect/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new query/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /table/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /tools/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /backup/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /import/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export/i })).toBeInTheDocument();
  });

  it('triggers onConnect callback when Connect button is clicked', () => {
    const onConnect = vi.fn();
    render(<MainToolbar onConnect={onConnect} />);
    const connectBtn = screen.getByRole('button', { name: /connect/i });
    fireEvent.click(connectBtn);
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it('disables query, table, backup, import, export when no active connection is present, keeping tools clickable', () => {
    render(
      <MainToolbar
        onOpenSavedQueries={vi.fn()}
        onOpenTransferMonitor={vi.fn()}
        onOpenHistory={vi.fn()}
        onCheckUpdates={vi.fn()}
        onOpenAbout={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: /new query/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /table/i })).toBeDisabled();
    const toolsBtn = screen.getByRole('button', { name: /tools/i });
    expect(toolsBtn).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /backup/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /import/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /export/i })).toBeDisabled();

    fireEvent.click(toolsBtn);
    expect(screen.getByTestId('toolbar-tools-saved-queries-btn')).toBeDisabled();
    expect(screen.getByTestId('toolbar-tools-transfer-monitor-btn')).toBeDisabled();
    expect(screen.getByTestId('toolbar-tools-history-btn')).not.toBeDisabled();
    expect(screen.getByTestId('toolbar-tools-check-updates-btn')).not.toBeDisabled();
    expect(screen.getByTestId('toolbar-tools-about-btn')).not.toBeDisabled();
  });

  it('enables Transfer Monitor when disconnected if a transfer job is present', () => {
    useTransferMonitorStore.getState().startJob({
      jobId: 'job-1',
      label: 'Export users.csv',
      direction: 'export',
    });
    render(<MainToolbar onOpenTransferMonitor={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /tools/i }));
    expect(screen.getByTestId('toolbar-tools-transfer-monitor-btn')).not.toBeDisabled();
  });

  it('disables query, table, backup, import, export when connection is selected but not connected to database', () => {
    useConnectionStore.setState({
      activeConnectionId: 'c1',
      connectedConnectionIds: [],
    });
    render(<MainToolbar />);
    expect(screen.getByRole('button', { name: /new query/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /table/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /tools/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /backup/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /import/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /export/i })).toBeDisabled();

    // Check gray status dot and ensure disconnected text is not shown in connection pill
    const statusDot = screen.getByTestId('toolbar-connection-status-dot');
    expect(statusDot.className).toContain('bg-zinc-400');
    expect(screen.queryByText('(Disconnected)')).not.toBeInTheDocument();
  });

  it('enables buttons and displays active connected badge when connected', () => {
    useConnectionStore.setState({
      activeConnectionId: 'c1',
      connectedConnectionIds: ['c1'],
    });
    render(<MainToolbar />);
    expect(screen.getByRole('button', { name: /new query/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /table/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /tools/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /backup/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /import/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /export/i })).not.toBeDisabled();

    expect(screen.getByText('Production DB')).toBeInTheDocument();
    expect(screen.getByTestId('db-badge')).toHaveTextContent('PG');
    const statusDot = screen.getByTestId('toolbar-connection-status-dot');
    expect(statusDot.className).toContain('bg-emerald-500');
    expect(screen.queryByText('(Disconnected)')).not.toBeInTheDocument();
  });

  it('toggles theme when theme button is clicked', () => {
    const onToggleTheme = vi.fn();
    render(<MainToolbar theme="dark" onToggleTheme={onToggleTheme} />);
    const toggleBtn = screen.getByRole('button', { name: /switch to light mode/i });
    fireEvent.click(toggleBtn);
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });

  it('opens theme picker and calls onSelectTheme with warm-paper', () => {
    const onSelectTheme = vi.fn();
    render(<MainToolbar theme="dark" onSelectTheme={onSelectTheme} />);
    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));

    const popover = screen.getByTestId('toolbar-theme-popover');
    expect(popover).toBeInTheDocument();
    expect(popover.querySelector('.grid-cols-3')).toBeInTheDocument();

    expect(screen.getByTestId('theme-preview-system')).toBeInTheDocument();
    expect(screen.getByTestId('theme-preview-light')).toBeInTheDocument();
    expect(screen.getByTestId('theme-preview-dark')).toBeInTheDocument();
    expect(screen.getByTestId('theme-preview-warm-paper')).toBeInTheDocument();
    expect(screen.getByTestId('theme-preview-midnight-cassette')).toBeInTheDocument();
    expect(screen.getByTestId('theme-preview-terracotta-zine')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('theme-option-system'));
    expect(onSelectTheme).toHaveBeenCalledWith('system');
    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));

    expect(screen.getByTestId('theme-active-badge-dark')).toBeInTheDocument();
    expect(screen.queryByTestId('theme-active-badge-warm-paper')).not.toBeInTheDocument();
    expect(screen.getByTestId('theme-option-dark')).toHaveAttribute('aria-checked', 'true');

    const warmPaperBtn = screen.getByTestId('theme-option-warm-paper');
    expect(warmPaperBtn).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(warmPaperBtn);
    expect(onSelectTheme).toHaveBeenCalledWith('warm-paper');
    expect(screen.queryByTestId('toolbar-theme-popover')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
    fireEvent.click(screen.getByTestId('theme-option-midnight-cassette'));
    expect(onSelectTheme).toHaveBeenCalledWith('midnight-cassette');

    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
    fireEvent.click(screen.getByTestId('theme-option-terracotta-zine'));
    expect(onSelectTheme).toHaveBeenCalledWith('terracotta-zine');
  });

  it('renders density toggle inside theme popover and calls onSelectDensity', () => {
    const onSelectDensity = vi.fn();
    render(
      <MainToolbar
        theme="dark"
        themePreference="system"
        density="compact"
        onSelectTheme={vi.fn()}
        onSelectDensity={onSelectDensity}
      />
    );

    fireEvent.click(screen.getByTestId('toolbar-theme-btn'));
    expect(screen.getByTestId('theme-option-system')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('density-option-compact')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('density-option-comfortable')).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(screen.getByTestId('density-option-comfortable'));
    expect(onSelectDensity).toHaveBeenCalledWith('comfortable');
  });

  it('triggers onOpenTable when Table button is clicked', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onOpenTable = vi.fn();
    render(<MainToolbar onOpenTable={onOpenTable} />);
    const tableBtn = screen.getByTestId('toolbar-table-btn');
    fireEvent.click(tableBtn);
    expect(onOpenTable).toHaveBeenCalledTimes(1);
  });

  it('triggers onBackup when Backup button is clicked', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onBackup = vi.fn();
    render(<MainToolbar onBackup={onBackup} />);
    const backupBtn = screen.getByTestId('toolbar-backup-btn');
    fireEvent.click(backupBtn);
    expect(onBackup).toHaveBeenCalledTimes(1);
  });

  it('opens Import dropdown and triggers onImportData and onImportSql', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onImportData = vi.fn();
    const onImportSql = vi.fn();
    render(<MainToolbar onImportData={onImportData} onImportSql={onImportSql} />);

    const importBtn = screen.getByTestId('toolbar-import-btn');
    fireEvent.click(importBtn);

    expect(screen.getByTestId('toolbar-import-dropdown')).toBeInTheDocument();
    const importDataBtn = screen.getByTestId('toolbar-import-data-btn');

    fireEvent.click(importDataBtn);
    expect(onImportData).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toolbar-import-dropdown')).not.toBeInTheDocument();

    // Reopen and click import SQL
    fireEvent.click(importBtn);
    const importSqlBtn = screen.getByTestId('toolbar-import-sql-btn');
    fireEvent.click(importSqlBtn);
    expect(onImportSql).toHaveBeenCalledTimes(1);
  });

  it('opens Export dropdown and triggers onExportData and onExportSql', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onExportData = vi.fn();
    const onExportSql = vi.fn();
    render(<MainToolbar onExportData={onExportData} onExportSql={onExportSql} />);

    const exportBtn = screen.getByTestId('toolbar-export-btn');
    fireEvent.click(exportBtn);

    expect(screen.getByTestId('toolbar-export-dropdown')).toBeInTheDocument();
    const exportDataBtn = screen.getByTestId('toolbar-export-data-btn');

    fireEvent.click(exportDataBtn);
    expect(onExportData).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toolbar-export-dropdown')).not.toBeInTheDocument();

    // Reopen and click export SQL
    fireEvent.click(exportBtn);
    const exportSqlBtn = screen.getByTestId('toolbar-export-sql-btn');
    fireEvent.click(exportSqlBtn);
    expect(onExportSql).toHaveBeenCalledTimes(1);
  });

  it('opens Tools dropdown and triggers community callbacks', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onOpenHistory = vi.fn();
    const onOpenSavedQueries = vi.fn();
    const onOpenTransferMonitor = vi.fn();

    render(
      <MainToolbar
        onOpenHistory={onOpenHistory}
        onOpenSavedQueries={onOpenSavedQueries}
        onOpenTransferMonitor={onOpenTransferMonitor}
      />
    );

    const toolsBtn = screen.getByTestId('toolbar-tools-btn');
    expect(toolsBtn).not.toBeDisabled();
    fireEvent.click(toolsBtn);

    expect(screen.getByTestId('toolbar-tools-dropdown')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-tools-history-btn'));
    expect(onOpenHistory).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toolbar-tools-dropdown')).not.toBeInTheDocument();

    fireEvent.click(toolsBtn);
    fireEvent.click(screen.getByTestId('toolbar-tools-saved-queries-btn'));
    expect(onOpenSavedQueries).toHaveBeenCalledTimes(1);

    fireEvent.click(toolsBtn);
    fireEvent.click(screen.getByTestId('toolbar-tools-transfer-monitor-btn'));
    expect(onOpenTransferMonitor).toHaveBeenCalledTimes(1);
  });

  it('triggers onCheckUpdates and onOpenAbout from tools dropdown when connected', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onCheckUpdates = vi.fn();
    const onOpenAbout = vi.fn();

    render(
      <MainToolbar
        onCheckUpdates={onCheckUpdates}
        onOpenAbout={onOpenAbout}
      />
    );

    const toolsBtn = screen.getByRole('button', { name: /tools/i });

    fireEvent.click(toolsBtn);
    const checkUpdatesBtn = screen.getByTestId('toolbar-tools-check-updates-btn');
    expect(checkUpdatesBtn).toBeInTheDocument();
    fireEvent.click(checkUpdatesBtn);
    expect(onCheckUpdates).toHaveBeenCalledTimes(1);

    fireEvent.click(toolsBtn);
    const aboutBtn = screen.getByTestId('toolbar-tools-about-btn');
    expect(aboutBtn).toBeInTheDocument();
    fireEvent.click(aboutBtn);
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
  });

  it('triggers onOpenShortcuts when Keyboard Shortcuts button is clicked', () => {
    const onOpenShortcuts = vi.fn();
    render(<MainToolbar onOpenShortcuts={onOpenShortcuts} />);
    const shortcutsBtn = screen.getByTestId('toolbar-shortcuts-btn');
    expect(shortcutsBtn).toBeInTheDocument();
    expect(shortcutsBtn).toHaveAttribute('aria-label', 'Keyboard Shortcuts (⌘?)');
    fireEvent.click(shortcutsBtn);
    expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
  });

  it('orders toolbar buttons by workflow groups with visual dividers and renders 2-column Bento tools menu', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    render(
      <MainToolbar
        onOpenTransferMonitor={vi.fn()}
        onOpenHistory={vi.fn()}
        onCheckUpdates={vi.fn()}
        onOpenAbout={vi.fn()}
      />
    );

    const expectedOrder = [
      'toolbar-connect-btn',
      'toolbar-query-btn',
      'toolbar-table-btn',
      'toolbar-import-btn',
      'toolbar-export-btn',
      'toolbar-backup-btn',
      'toolbar-tools-btn',
    ];
    const buttons = expectedOrder.map((id) => screen.getByTestId(id));
    for (let i = 0; i < buttons.length - 1; i++) {
      expect(
        buttons[i].compareDocumentPosition(buttons[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }

    // Group dividers between connection|workspace (idx 1), workspace|transfer (idx 3), transfer|tools (idx 6)
    expect(screen.getByTestId('toolbar-divider-1')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-divider-3')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-divider-6')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-tools-btn'));
    const bentoGrid = screen.getByTestId('toolbar-tools-bento-grid');
    expect(bentoGrid).toBeInTheDocument();
    expect(bentoGrid.className).toContain('sm:grid-cols-2');
  });

  it('renders localized Thai strings for System & Diagnostics and Import/Export descriptions', async () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    await act(async () => {
      await i18n.changeLanguage('th');
    });

    try {
      render(
        <MainToolbar
          onImportData={vi.fn()}
          onImportSql={vi.fn()}
          onExportData={vi.fn()}
          onExportSql={vi.fn()}
          onOpenHistory={vi.fn()}
          onCheckUpdates={vi.fn()}
          onOpenAbout={vi.fn()}
        />
      );

      fireEvent.click(screen.getByTestId('toolbar-tools-btn'));
      expect(screen.getByText('ระบบและการวินิจฉัย')).toBeInTheDocument();
      expect(screen.getByText('ตรวจสอบอัปเดต...')).toBeInTheDocument();
      expect(screen.getByText(/เกี่ยวกับ DataCore/)).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('toolbar-import-btn'));
      expect(screen.getByText('นำเข้าข้อมูลจากไฟล์ CSV, TSV หรือ JSON เข้าสู่ตาราง')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('toolbar-export-btn'));
      expect(screen.getByText('ส่งออกข้อมูลตารางหรือผลลัพธ์เป็น CSV, JSON, Gzip/Zstd')).toBeInTheDocument();
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it.each(['light', 'dark', 'warm-paper', 'midnight-cassette', 'terracotta-zine'] as const)(
    'renders right-side utility controls with rounded-md borders in %s theme',
    (theme) => {
      useConnectionStore.setState({
        connections: [{ id: 'c1', name: 'mydata.db', driver: 'sqlite', database: 'mydata.db' }],
        activeConnectionId: 'c1',
        connectedConnectionIds: ['c1'],
      });

      const { rerender } = render(
        <MainToolbar
          theme={theme}
          onOpenShortcuts={vi.fn()}
          onSelectTheme={vi.fn()}
        />
      );

      const connectionBtn = screen.getByText('mydata.db').closest('button')!;
      const shortcutsBtn = screen.getByTestId('toolbar-shortcuts-btn');
      const themeBtn = screen.getByTestId('toolbar-theme-btn');

      expect(screen.queryByTestId('toolbar-language-btn')).not.toBeInTheDocument();
      expect(connectionBtn.className).toContain('rounded-md');
      expect(connectionBtn.className).toContain('border');

      for (const btn of [shortcutsBtn, themeBtn]) {
        expect(btn.className).toContain('rounded-md');
        expect(btn.className).not.toContain('rounded-full');
        expect(btn.className).not.toContain('border-line');
      }

      // Fallback toggle button when onSelectTheme is not provided
      rerender(
        <MainToolbar
          theme={theme}
          onToggleTheme={vi.fn()}
        />
      );
      const fallbackThemeBtn = screen.getByRole('button', {
        name: theme === 'dark' ? /switch to light mode/i : /switch to dark mode/i,
      });
      expect(fallbackThemeBtn.className).toContain('rounded-md');
      expect(fallbackThemeBtn.className).not.toContain('border-line');
    }
  );

  it('does not render "No connection selected" text when no active connection is selected', () => {
    useConnectionStore.setState({ activeConnectionId: null });
    render(<MainToolbar />);
    expect(screen.queryByText(/no connection selected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/ยังไม่ได้เลือกการเชื่อมต่อ/)).not.toBeInTheDocument();
  });

  it('contains left toolbar overflow and portals left dropdowns outside main-toolbar-left', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    render(
      <MainToolbar
        onImportData={vi.fn()}
        onExportData={vi.fn()}
        onOpenHistory={vi.fn()}
      />
    );

    const leftContainer = screen.getByTestId('main-toolbar-left');
    expect(leftContainer.className).toContain('overflow-x-auto');
    expect(leftContainer.className).toContain('min-w-0');

    // Portaled Import dropdown renders outside leftContainer on document.body
    fireEvent.click(screen.getByTestId('toolbar-import-btn'));
    const importDropdown = screen.getByTestId('toolbar-import-dropdown');
    expect(importDropdown).toBeInTheDocument();
    expect(leftContainer.contains(importDropdown)).toBe(false);

    // Pressing Escape closes portaled dropdown
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('toolbar-import-dropdown')).not.toBeInTheDocument();

    // Portaled Export dropdown renders outside leftContainer and closes on outside click
    fireEvent.click(screen.getByTestId('toolbar-export-btn'));
    const exportDropdown = screen.getByTestId('toolbar-export-dropdown');
    expect(leftContainer.contains(exportDropdown)).toBe(false);
    fireEvent.click(document.body);
    expect(screen.queryByTestId('toolbar-export-dropdown')).not.toBeInTheDocument();

    // Portaled Tools dropdown renders outside leftContainer
    fireEvent.click(screen.getByTestId('toolbar-tools-btn'));
    const toolsDropdown = screen.getByTestId('toolbar-tools-dropdown');
    expect(leftContainer.contains(toolsDropdown)).toBe(false);
  });

  it('hides left button text labels below 1200px in warm-paper theme while keeping aria-label and dropdown chevrons', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    render(
      <MainToolbar
        theme="warm-paper"
        onImportData={vi.fn()}
        onExportData={vi.fn()}
      />
    );

    const connectBtn = screen.getByTestId('toolbar-connect-btn');
    expect(connectBtn).toHaveAttribute('aria-label');
    const connectLabel = screen.getByText('Connect');
    expect(connectLabel.className).toContain('hidden');
    expect(connectLabel.className).toContain('min-[1200px]:inline');

    const toolsBtn = screen.getByTestId('toolbar-tools-btn');
    expect(toolsBtn.querySelector('svg')).toBeTruthy();
  });

  it('renders server version badge with legacy and unknown version states', () => {
    useConnectionStore.setState({
      connections: [{ id: 'c-legacy', name: 'Legacy MySQL', driver: 'mysql', database: 'app' }],
      activeConnectionId: 'c-legacy',
      connectedConnectionIds: ['c-legacy'],
      serverProfiles: {
        'c-legacy': {
          version: {
            dialect: 'mysql',
            major: 5,
            minor: 1,
            patch: 73,
            rawVersion: '5.1.73',
            isLegacy: true,
            probeFailed: false,
          },
          capabilities: {
            hasInformationSchema: true,
            hasRoutinesAndTriggers: true,
            hasViews: true,
            hasPgProkind: false,
            hasPgPartitionedTables: false,
            hasMssqlSequences: false,
            hasOffsetFetch: false,
            hasExplainJson: false,
            supportsUtf8mb4: false,
          },
        },
      },
    });

    const { rerender } = render(<MainToolbar />);
    const badge = screen.getByTestId('toolbar-server-version-badge');
    expect(badge).toHaveTextContent('MySQL 5.1.73 · Legacy');
    expect(badge.getAttribute('title')).toContain('EXPLAIN FORMAT=JSON disabled');

    useConnectionStore.setState({
      serverProfiles: {
        'c-legacy': {
          version: {
            dialect: 'mysql',
            major: 0,
            minor: 0,
            patch: 0,
            rawVersion: '',
            isLegacy: true,
            probeFailed: true,
          },
          capabilities: {
            hasInformationSchema: false,
            hasRoutinesAndTriggers: false,
            hasViews: false,
            hasPgProkind: false,
            hasPgPartitionedTables: false,
            hasMssqlSequences: false,
            hasOffsetFetch: false,
            hasExplainJson: false,
            supportsUtf8mb4: false,
          },
        },
      },
    });
    rerender(<MainToolbar />);
    expect(screen.getByTestId('toolbar-server-version-badge')).toHaveTextContent('Unknown version');
  });

  it('closes open left dropdown when clicking Backup or Connect', () => {
    useConnectionStore.setState({ activeConnectionId: 'c1', connectedConnectionIds: ['c1'] });
    const onBackup = vi.fn();
    const onConnect = vi.fn();

    render(
      <MainToolbar
        onBackup={onBackup}
        onConnect={onConnect}
        onImportData={vi.fn()}
        onOpenHistory={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('toolbar-tools-btn'));
    expect(screen.getByTestId('toolbar-tools-dropdown')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-backup-btn'));
    expect(onBackup).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toolbar-tools-dropdown')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-import-btn'));
    expect(screen.getByTestId('toolbar-import-dropdown')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toolbar-connect-btn'));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toolbar-import-dropdown')).not.toBeInTheDocument();
  });

  it('exposes menu ARIA attributes, ArrowUp/ArrowDown navigation, and Escape focus restoration on portaled menus', () => {
    useConnectionStore.setState({
      connections: [mockConn],
      activeConnectionId: 'c1',
      connectedConnectionIds: ['c1'],
    });

    render(
      <MainToolbar
        onImportData={vi.fn()}
        onImportSql={vi.fn()}
        onExportData={vi.fn()}
        onOpenHistory={vi.fn()}
      />
    );

    const importBtn = screen.getByTestId('toolbar-import-btn');
    const exportBtn = screen.getByTestId('toolbar-export-btn');
    const toolsBtn = screen.getByTestId('toolbar-tools-btn');

    expect(importBtn).toHaveAttribute('aria-haspopup', 'menu');
    expect(importBtn).toHaveAttribute('aria-expanded', 'false');
    expect(exportBtn).toHaveAttribute('aria-haspopup', 'menu');
    expect(exportBtn).toHaveAttribute('aria-expanded', 'false');
    expect(toolsBtn).toHaveAttribute('aria-haspopup', 'menu');
    expect(toolsBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(importBtn);
    expect(importBtn).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByTestId('toolbar-import-dropdown');
    expect(menu).toHaveAttribute('role', 'menu');

    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(2);

    items[0].focus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('toolbar-import-dropdown')).not.toBeInTheDocument();
    expect(importBtn).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(importBtn);
  });

  it('opens connection quick-switcher popover from active connection pill and switches connection in 1 click', () => {
    const conn1 = { id: 'conn-1', name: 'Primary PG', driver: 'postgres' as const };
    const conn2 = { id: 'conn-2', name: 'Analytics Duck', driver: 'duckdb' as const };
    useConnectionStore.setState({
      connections: [conn1, conn2] as any,
      activeConnectionId: 'conn-1',
      connectedConnectionIds: ['conn-1'],
    });

    render(<MainToolbar />);

    const pill = screen.getByTestId('toolbar-active-connection-pill');
    expect(screen.queryByTestId('toolbar-connection-switcher-popover')).not.toBeInTheDocument();

    fireEvent.click(pill);
    expect(screen.getByTestId('toolbar-connection-switcher-popover')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('connection-switcher-item-conn-2'));
    expect(useConnectionStore.getState().activeConnectionId).toBe('conn-2');
    expect(screen.queryByTestId('toolbar-connection-switcher-popover')).not.toBeInTheDocument();
  });

  it('toggles connection quick-switcher when connectionSwitcherToggleSignal increments', () => {
    const conn1 = { id: 'conn-1', name: 'Primary PG', driver: 'postgres' as const };
    useConnectionStore.setState({
      connections: [conn1] as any,
      activeConnectionId: 'conn-1',
      connectedConnectionIds: ['conn-1'],
    });

    const { rerender } = render(<MainToolbar connectionSwitcherToggleSignal={0} />);
    expect(screen.queryByTestId('toolbar-connection-switcher-popover')).not.toBeInTheDocument();

    rerender(<MainToolbar connectionSwitcherToggleSignal={1} />);
    expect(screen.getByTestId('toolbar-connection-switcher-popover')).toBeInTheDocument();

    rerender(<MainToolbar connectionSwitcherToggleSignal={2} />);
    expect(screen.queryByTestId('toolbar-connection-switcher-popover')).not.toBeInTheDocument();
  });

  it('exposes Tauri drag regions across header, left/right toolbar areas, and non-blocking brand elements', () => {
    const { container } = render(<MainToolbar />);
    const header = container.querySelector('header');
    expect(header).toHaveAttribute('data-tauri-drag-region');
    expect(screen.getByTestId('main-toolbar-left')).toHaveAttribute('data-tauri-drag-region');
    expect(screen.getByTestId('main-toolbar-right')).toHaveAttribute('data-tauri-drag-region');

    const brandLabel = screen.getByText('DataCore');
    expect(brandLabel).toHaveClass('pointer-events-none');
    const brandContainer = brandLabel.parentElement;
    expect(brandContainer).toHaveAttribute('data-tauri-drag-region');
    expect(brandContainer?.querySelector('svg')).toHaveClass('pointer-events-none');

    const badge = screen.getByTestId('toolbar-community-badge');
    expect(badge).toHaveClass('pointer-events-none');
    expect(badge).toHaveTextContent('CE');
    expect(badge).toHaveTextContent('Community');
  });

  it('grants Tauri window dragging and maximize toggle permissions in capabilities', () => {
    const capPath = path.resolve(process.cwd(), 'src-tauri/capabilities/default.json');
    const cap = JSON.parse(fs.readFileSync(capPath, 'utf8')) as { permissions?: string[] };
    expect(cap.permissions).toContain('core:window:allow-start-dragging');
    expect(cap.permissions).toContain('core:window:allow-toggle-maximize');
  });
});
