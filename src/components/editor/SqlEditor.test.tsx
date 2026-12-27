import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { SqlEditor } from './SqlEditor';
import { EditorToolbar } from './EditorToolbar';
import { useTabStore } from '../../stores/tabStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useQueryHistoryStore } from '../../stores/queryHistoryStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { dbApi } from '../../api/db';
import type { QueryResult, Tab } from '../../types/db';

describe('EditorToolbar', () => {
  const defaultProps = {
    isRunning: false,
    autoCommit: true,
    executionTimeMs: null,
    rowCount: null,
    rowsAffected: null,
    errorMessage: null,
    onRun: vi.fn(),
    onCancel: vi.fn(),
    onToggleAutoCommit: vi.fn(),
    onCommit: vi.fn(),
    onRollback: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders toolbar buttons and handles clicks', () => {
    render(<EditorToolbar {...defaultProps} />);

    const runBtn = screen.getByRole('button', { name: /run/i });
    fireEvent.click(runBtn);
    expect(defaultProps.onRun).toHaveBeenCalledTimes(1);

    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    expect(cancelBtn).toBeDisabled();

    // AutoCommit toggle
    const toggleBtn = screen.getByRole('switch', { name: /auto-commit/i });
    expect(toggleBtn).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggleBtn);
    expect(defaultProps.onToggleAutoCommit).toHaveBeenCalledWith(false);

    // Commit and Rollback are hidden when autoCommit is true
    expect(screen.queryByRole('button', { name: /commit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rollback/i })).not.toBeInTheDocument();
  });

  it('shows and enables Commit and Rollback when autoCommit is false', () => {
    render(<EditorToolbar {...defaultProps} autoCommit={false} />);

    const commitBtn = screen.getByRole('button', { name: /^commit/i });
    const rollbackBtn = screen.getByRole('button', { name: /^rollback/i });

    expect(commitBtn).not.toBeDisabled();
    expect(rollbackBtn).not.toBeDisabled();

    fireEvent.click(commitBtn);
    expect(defaultProps.onCommit).toHaveBeenCalledTimes(1);

    fireEvent.click(rollbackBtn);
    expect(defaultProps.onRollback).toHaveBeenCalledTimes(1);
  });

  it('displays running spinner and enables cancel button when isRunning is true', () => {
    render(<EditorToolbar {...defaultProps} isRunning={true} />);

    const runBtn = screen.getByRole('button', { name: /run/i });
    const cancelBtn = screen.getByRole('button', { name: /cancel/i });

    expect(runBtn).toBeDisabled();
    expect(cancelBtn).not.toBeDisabled();
    expect(screen.getByTestId('running-spinner')).toBeInTheDocument();

    fireEvent.click(cancelBtn);
    expect(defaultProps.onCancel).toHaveBeenCalledTimes(1);
  });

  it('displays execution metrics when provided', () => {
    render(
      <EditorToolbar
        {...defaultProps}
        executionTimeMs={42}
        rowCount={10}
        rowsAffected={2}
      />
    );

    expect(screen.getByText(/42 ms/i)).toBeInTheDocument();
    expect(screen.getByText(/10 rows/i)).toBeInTheDocument();
    expect(screen.getByText(/2 affected/i)).toBeInTheDocument();
  });

  it('displays full error message without truncating to 50 characters', () => {
    const longError =
      'syntax error at or near "SELCT": this is a very long error message that exceeds fifty characters easily';
    render(<EditorToolbar {...defaultProps} errorMessage={longError} />);

    const errorEl = screen.getByTestId('toolbar-error-message');
    expect(errorEl).toBeInTheDocument();
    expect(errorEl.textContent).toBe(`Error: ${longError}`);
    expect(errorEl.textContent?.length).toBeGreaterThan(50);
  });

  it('renders toolbar buttons and Safe Limit select with 28px height', () => {
    const onChangeSafeLimit = vi.fn();
    render(
      <EditorToolbar
        {...defaultProps}
        onChangeSafeLimit={onChangeSafeLimit}
      />
    );

    const limitSelect = screen.getByLabelText('Safe Limit');
    expect(limitSelect).toHaveAttribute('role', 'combobox');
    expect(limitSelect.className).toContain('h-[28px]');

    const runBtn = screen.getByRole('button', { name: /run/i });
    expect(runBtn.style.height).toBe('28px');
  });

  it('keeps single non-wrapping row and opens Run Options menu when hasSelection toggles', () => {
    const baseFullProps = {
      ...defaultProps,
      onRunAll: vi.fn(),
      onExplain: vi.fn(),
      onFormat: vi.fn(),
      onOpenHistory: vi.fn(),
      onSaveQuery: vi.fn(),
      onOpenSnippets: vi.fn(),
      onChangeSafeLimit: vi.fn(),
      onChangeDatabase: vi.fn(),
      availableDatabases: ['postgres', 'employees'],
      databaseName: 'employees',
      onToggleSplit: vi.fn(),
    };

    const { rerender } = render(<EditorToolbar {...baseFullProps} hasSelection={false} />);

    const row = screen.getByTestId('editor-toolbar-row');
    expect(row.style.flexWrap).toBe('nowrap');
    expect(row).toContainElement(screen.getByTestId('run-query-btn'));
    expect(row).toContainElement(screen.getByTestId('toggle-split-btn'));
    expect(screen.queryByTestId('run-options-btn')).not.toBeInTheDocument();

    rerender(<EditorToolbar {...baseFullProps} hasSelection={true} />);

    expect(row).toContainElement(screen.getByTestId('run-query-btn'));
    expect(row).toContainElement(screen.getByTestId('run-options-btn'));
    expect(row).toContainElement(screen.getByTestId('toggle-split-btn'));

    fireEvent.click(screen.getByTestId('run-options-btn'));
    expect(screen.getByTestId('run-all-btn')).toBeInTheDocument();
  });
});

describe('SqlEditor', () => {
  const sampleTab: Tab = {
    id: 'tab-test-1',
    connectionId: 'conn-1',
    type: 'query',
    title: 'Query 1',
    autoCommit: true,
    queryContent: 'SELECT * FROM users;',
  };

  const mockQueryResult: QueryResult = {
    columns: [
      { name: 'id', data_type: 'INTEGER', nullable: false },
      { name: 'name', data_type: 'TEXT', nullable: true },
    ],
    rows: [
      [{ Integer: 1 }, { Text: 'Alice' }],
      [{ Integer: 2 }, { Text: 'Bob' }],
    ],
    execution_time_ms: 15,
    rows_affected: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useTabStore.setState({
      tabs: [sampleTab],
      activeTabId: 'tab-test-1',
    });
    useConnectionStore.setState({
      connections: [{ id: 'conn-1', name: 'Test Conn', driver: 'postgres', database: 'testdb' }],
      activeConnectionId: 'conn-1',
      connectedConnectionIds: ['conn-1'],
    });

    vi.spyOn(dbApi, 'openSession').mockResolvedValue(undefined);
    vi.spyOn(dbApi, 'executeQuery').mockResolvedValue(mockQueryResult);
    vi.spyOn(dbApi, 'cancelQuery').mockResolvedValue(undefined);
    vi.spyOn(dbApi, 'setAutocommit').mockResolvedValue(undefined);
    vi.spyOn(dbApi, 'commitTransaction').mockResolvedValue(undefined);
    vi.spyOn(dbApi, 'rollbackTransaction').mockResolvedValue(undefined);
  });

  it('ensures session is opened before executing query', async () => {
    const callOrder: string[] = [];
    vi.spyOn(dbApi, 'openSession').mockImplementation(async () => {
      callOrder.push('openSession');
    });
    vi.spyOn(dbApi, 'executeQuery').mockImplementation(async () => {
      callOrder.push('executeQuery');
      return mockQueryResult;
    });

    render(<SqlEditor />);
    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    await waitFor(() => {
      expect(callOrder).toEqual(['openSession', 'executeQuery']);
      expect(dbApi.openSession).toHaveBeenCalledWith('conn-1', 'tab-test-1');
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT * FROM users LIMIT 501 OFFSET 0;', 501);
    });
  });

  it('displays disconnected banner and disables run button when database is disconnected', async () => {
    useConnectionStore.setState({
      connectedConnectionIds: [],
    });

    render(<SqlEditor />);

    expect(screen.getByTestId('editor-disconnected-banner')).toBeInTheDocument();
    expect(screen.getByText(/ไม่ได้เชื่อมต่อกับฐานข้อมูล/i)).toBeInTheDocument();

    const runBtn = screen.getByRole('button', { name: /run/i });
    expect(runBtn).toBeDisabled();
  });

  it('connects to database and removes disconnected banner when clicking connect button in banner', async () => {
    useConnectionStore.setState({
      connectedConnectionIds: [],
    });

    render(<SqlEditor />);

    expect(screen.getByTestId('editor-disconnected-banner')).toBeInTheDocument();

    const connectBtn = screen.getByTestId('editor-banner-connect-btn');
    await act(async () => {
      fireEvent.click(connectBtn);
    });

    await waitFor(() => {
      expect(dbApi.openSession).toHaveBeenCalledWith('conn-1', 'tab-test-1');
      expect(useConnectionStore.getState().connectedConnectionIds).toContain('conn-1');
    });

    expect(screen.queryByTestId('editor-disconnected-banner')).toBeNull();
    const runBtn = screen.getByRole('button', { name: /run/i });
    expect(runBtn).not.toBeDisabled();
  });

  it('renders editor with SQL content from active tab', () => {
    const { container } = render(<SqlEditor />);

    const cmContent = container.querySelector('.cm-content');
    expect(cmContent).toBeInTheDocument();
    expect(cmContent?.textContent).toContain('SELECT');
    expect(cmContent?.textContent).toContain('FROM users;');
  });

  it('executes query when clicking Run button in toolbar', async () => {
    const handleResult = vi.fn();
    render(<SqlEditor onQueryResult={handleResult} />);

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT * FROM users LIMIT 501 OFFSET 0;', 501);
      expect(handleResult).toHaveBeenCalledWith(mockQueryResult, undefined, 'tab-test-1');
    });

    // Verify stats in toolbar
    expect(screen.getByText(/15 ms/i)).toBeInTheDocument();
    expect(screen.getByText(/2 rows/i)).toBeInTheDocument();
  });

  it('executes query with keyboard shortcut Cmd+Enter / Ctrl+Enter', async () => {
    const handleResult = vi.fn();
    const { container } = render(<SqlEditor onQueryResult={handleResult} />);

    const cmElement = container.querySelector('.cm-content') || container.querySelector('.cm-editor');
    expect(cmElement).not.toBeNull();

    await act(async () => {
      fireEvent.keyDown(cmElement!, {
        key: 'Enter',
        metaKey: true,
        bubbles: true,
      });
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT * FROM users LIMIT 501 OFFSET 0;', 501);
      expect(handleResult).toHaveBeenCalledWith(mockQueryResult, undefined, 'tab-test-1');
    });
  });

  it('executes only selected SQL text if user made a selection', async () => {
    const handleResult = vi.fn();
    const multiQueryTab: Tab = {
      ...sampleTab,
      id: 'tab-test-2',
      queryContent: 'SELECT 1; SELECT 2;',
    };
    useTabStore.setState({
      tabs: [multiQueryTab],
      activeTabId: 'tab-test-2',
    });

    let viewInstance: EditorView | null = null;
    render(
      <SqlEditor
        tabId="tab-test-2"
        onQueryResult={handleResult}
        onEditorCreated={(v) => {
          viewInstance = v;
        }}
      />
    );

    expect(viewInstance).not.toBeNull();
    // Select first query: 'SELECT 1;' (index 0 to 9)
    act(() => {
      viewInstance!.dispatch({
        selection: { anchor: 0, head: 9 },
      });
    });

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-2', 'SELECT 1 LIMIT 501 OFFSET 0;', 501);
    });
  });

  it('cancels query when cancel button is clicked', async () => {
    let resolveQuery: (res: QueryResult) => void;
    vi.spyOn(dbApi, 'executeQuery').mockReturnValue(
      new Promise((resolve) => {
        resolveQuery = resolve;
      })
    );

    render(<SqlEditor />);

    const limitSelect = screen.getByLabelText('Safe Limit');
    fireEvent.click(limitSelect);
    fireEvent.click(screen.getByRole('option', { name: '1,000 (Safe Default)' }));

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    // Cancel button should be enabled while running
    const cancelBtn = await screen.findByRole('button', { name: /cancel/i });
    expect(cancelBtn).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(cancelBtn);
    });

    await waitFor(() => {
      expect(dbApi.cancelQuery).toHaveBeenCalledWith('tab-test-1');
    });

    // Resolve hanging promise
    await act(async () => {
      resolveQuery!(mockQueryResult);
    });
  });

  it('handles auto-commit toggle and updates dbApi and store', async () => {
    render(<SqlEditor />);

    const toggleBtn = screen.getByRole('switch', { name: /auto-commit/i });
    await act(async () => {
      fireEvent.click(toggleBtn);
    });

    await waitFor(() => {
      expect(dbApi.setAutocommit).toHaveBeenCalledWith('tab-test-1', false);
    });

    const currentTab = useTabStore.getState().tabs.find((t) => t.id === 'tab-test-1');
    expect(currentTab?.autoCommit).toBe(false);
  });

  it('calls commit and rollback transaction APIs', async () => {
    useTabStore.setState({
      tabs: [{ ...sampleTab, autoCommit: false }],
      activeTabId: 'tab-test-1',
    });

    render(<SqlEditor />);

    const commitBtn = screen.getByRole('button', { name: /^commit/i });
    await act(async () => {
      fireEvent.click(commitBtn);
    });

    await waitFor(() => {
      expect(dbApi.commitTransaction).toHaveBeenCalledWith('tab-test-1');
    });

    const rollbackBtn = screen.getByRole('button', { name: /^rollback/i });
    await act(async () => {
      fireEvent.click(rollbackBtn);
    });

    await waitFor(() => {
      expect(dbApi.rollbackTransaction).toHaveBeenCalledWith('tab-test-1');
    });
  });

  it('displays message when no tab is selected', () => {
    useTabStore.setState({
      tabs: [],
      activeTabId: null,
    });

    render(<SqlEditor />);
    expect(screen.getByText('No query tab selected')).toBeInTheDocument();
  });

  it('records executed query into useQueryHistoryStore', async () => {
    vi.spyOn(dbApi, 'executeQuery').mockResolvedValue(mockQueryResult);

    render(<SqlEditor />);

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalled();
    });

    // Check history store
    const { useQueryHistoryStore } = await import('../../stores/queryHistoryStore');
    const history = useQueryHistoryStore.getState().history;
    expect(history.length).toBeGreaterThan(0);
    expect(history[0].sql).toBe('SELECT * FROM users LIMIT 501 OFFSET 0;');
    expect(history[0].status).toBe('success');
  });

  it('opens history and snippets drawer when toolbar buttons are clicked', async () => {
    render(<SqlEditor />);

    fireEvent.click(screen.getByTestId('tools-menu-btn'));
    const historyBtn = screen.getByRole('menuitem', { name: /^history/i });
    fireEvent.click(historyBtn);

    expect(await screen.findByRole('dialog', { name: /query history & snippets/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/search history/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tools-menu-btn'));
    const snippetsBtn = screen.getByRole('menuitem', { name: /^snippets/i });
    fireEvent.click(snippetsBtn);

    expect(screen.getByPlaceholderText(/search snippets/i)).toBeInTheDocument();
  });

  it('triggers Explain and opens ExecutionPlanDrawer', async () => {
    vi.spyOn(dbApi, 'executeQuery').mockResolvedValue({
      columns: [{ name: 'QUERY PLAN', data_type: 'TEXT', nullable: true }],
      rows: [[{ Text: 'Seq Scan on users' }]],
      execution_time_ms: 10,
    });

    render(<SqlEditor />);

    fireEvent.click(screen.getByTestId('analyze-menu-btn'));
    const explainBtn = screen.getByRole('menuitem', { name: /^explain$/i });
    await act(async () => {
      fireEvent.click(explainBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith(
        'tab-test-1',
        expect.stringContaining('EXPLAIN')
      );
    });

    expect(screen.getByRole('dialog', { name: /query execution plan/i })).toBeInTheDocument();
    expect(screen.getByText(/Seq Scan on users/)).toBeInTheDocument();
  });

  it('triggers Explain Analyze when Analyze button is clicked', async () => {
    vi.spyOn(dbApi, 'executeQuery').mockResolvedValue({
      columns: [{ name: 'QUERY PLAN', data_type: 'TEXT', nullable: true }],
      rows: [[{ Text: 'Seq Scan on users' }]],
      execution_time_ms: 15,
    });

    render(<SqlEditor />);

    fireEvent.click(screen.getByTestId('analyze-menu-btn'));
    const analyzeBtn = screen.getByRole('menuitem', { name: /explain analyze/i });
    await act(async () => {
      fireEvent.click(analyzeBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith(
        'tab-test-1',
        expect.stringMatching(/EXPLAIN.*ANALYZE/i)
      );
    });

    expect(screen.getByRole('dialog', { name: /query execution plan/i })).toBeInTheDocument();
  });

  it('applies Safe Limit 1000 automatically to SELECT queries without limit', async () => {
    vi.spyOn(dbApi, 'executeQuery').mockResolvedValue(mockQueryResult);

    render(<SqlEditor />);

    const limitSelect = screen.getByLabelText('Safe Limit');
    fireEvent.click(limitSelect);
    fireEvent.click(screen.getByRole('option', { name: '1,000 (Safe Default)' }));

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith(
        'tab-test-1',
        'SELECT * FROM users LIMIT 1000;'
      );
    });

    expect(screen.getByTestId('safe-limit-badge')).toBeInTheDocument();
  });

  it('allows disabling Safe Limit via toolbar selector', async () => {
    vi.spyOn(dbApi, 'executeQuery').mockResolvedValue(mockQueryResult);

    render(<SqlEditor />);

    const limitSelect = screen.getByLabelText(/safe limit/i);
    fireEvent.click(limitSelect);
    fireEvent.click(screen.getByRole('option', { name: 'No Limit' }));

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith(
        'tab-test-1',
        'SELECT * FROM users;'
      );
    });

    expect(screen.queryByTestId('safe-limit-badge')).not.toBeInTheDocument();
  });

  it('displays Error Callout Panel with full message and error code when query fails', async () => {
    const errorStr =
      'Database error: ERROR: 42601: syntax error at or near "FROMM" at character 10';
    vi.spyOn(dbApi, 'executeQuery').mockRejectedValue(new Error(errorStr));

    render(<SqlEditor />);

    const limitSelect = screen.getByLabelText('Safe Limit');
    fireEvent.click(limitSelect);
    fireEvent.click(screen.getByRole('option', { name: '1,000 (Safe Default)' }));

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    // Error callout should appear
    const callout = await screen.findByTestId('sql-error-callout');
    expect(callout).toBeInTheDocument();

    // Check Error Type title
    expect(screen.getByText('Syntax Error')).toBeInTheDocument();

    // Check Error Code badge
    const codeBadge = screen.getByTestId('error-code-badge');
    expect(codeBadge).toHaveTextContent('Code: 42601');

    // Check Clean Message display
    const msgEl = screen.getByTestId('error-callout-message');
    expect(msgEl).toHaveTextContent('syntax error at or near "FROMM" at character 10');
  });

  it('allows copying full error to clipboard and dismissing error callout panel', async () => {
    const errorStr =
      'Database error: syntax error at or near "SELCT"';
    vi.spyOn(dbApi, 'executeQuery').mockRejectedValue(new Error(errorStr));

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });

    render(<SqlEditor />);

    const limitSelect = screen.getByLabelText('Safe Limit');
    fireEvent.click(limitSelect);
    fireEvent.click(screen.getByRole('option', { name: '1,000 (Safe Default)' }));

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    expect(await screen.findByTestId('sql-error-callout')).toBeInTheDocument();

    // Copy button
    const copyBtn = screen.getByTestId('copy-error-btn');
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeTextMock).toHaveBeenCalledWith(errorStr);
    expect(screen.getByText('Copied!')).toBeInTheDocument();

    // Dismiss button
    const dismissBtn = screen.getByTestId('dismiss-error-btn');
    act(() => {
      fireEvent.click(dismissBtn);
    });

    expect(screen.queryByTestId('sql-error-callout')).not.toBeInTheDocument();
  });

  it('highlights error line and jumps cursor when line badge is clicked', async () => {
    const query = 'SELECT *\nFROMM users\nWHERE id = 1;';
    const testTab: Tab = {
      ...sampleTab,
      id: 'tab-line-err',
      queryContent: query,
    };
    useTabStore.setState({
      tabs: [testTab],
      activeTabId: 'tab-line-err',
    });

    let viewInstance: EditorView | null = null;
    const errorStr =
      'Database error: ERROR: syntax error at or near "FROMM" at character 11';
    vi.spyOn(dbApi, 'executeQuery').mockRejectedValue(new Error(errorStr));

    render(
      <SqlEditor
        tabId="tab-line-err"
        onEditorCreated={(v) => {
          viewInstance = v;
        }}
      />
    );

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    const callout = await screen.findByTestId('sql-error-callout');
    expect(callout).toBeInTheDocument();

    const lineBadge = screen.getByTestId('error-line-badge');
    expect(lineBadge).toHaveTextContent(/Line 2/);

    // Clicking line badge focuses and dispatches jump
    await act(async () => {
      fireEvent.click(lineBadge);
    });

    expect(viewInstance).not.toBeNull();
    // Selection should be placed on line 2
    expect(viewInstance!.state.selection.main.anchor).toBeGreaterThanOrEqual(9);
  });

  it('clears error callout panel when active tab changes', async () => {
    const errorStr = 'Database error: relation "users" does not exist';
    vi.spyOn(dbApi, 'executeQuery').mockRejectedValue(new Error(errorStr));

    render(<SqlEditor />);

    const limitSelect = screen.getByLabelText('Safe Limit');
    fireEvent.click(limitSelect);
    fireEvent.click(screen.getByRole('option', { name: '1,000 (Safe Default)' }));

    const runBtn = screen.getByTestId('run-query-btn');
    await act(async () => {
      fireEvent.click(runBtn);
    });

    expect(await screen.findByTestId('sql-error-callout')).toBeInTheDocument();

    // Switch tab
    act(() => {
      useTabStore.setState({
        tabs: [
          sampleTab,
          {
            id: 'tab-test-2',
            title: 'Tab 2',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-test-2',
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('sql-error-callout')).not.toBeInTheDocument();
    });
  });

  describe('Read-Only Mode in SqlEditor', () => {
    it('displays the Read-Only banner when isReadOnly is true', () => {
      render(<SqlEditor isReadOnly={true} />);
      const banner = screen.getByTestId('sql-readonly-banner');
      expect(banner).toBeInTheDocument();
      expect(banner).toHaveTextContent(/read-only mode active/i);
    });

    it('rejects write queries (DML/DDL) in read-only mode and displays error message', async () => {
      const execSpy = vi.spyOn(dbApi, 'executeQuery');
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-ro-test',
            title: 'RO Query Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'DELETE FROM users WHERE id = 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-ro-test',
      });

      render(<SqlEditor isReadOnly={true} tabId="tab-ro-test" />);

      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      // dbApi.executeQuery should NOT have been called
      expect(execSpy).not.toHaveBeenCalled();

      // Error callout should display write query rejection message
      const callout = await screen.findByTestId('sql-error-callout');
      expect(callout).toBeInTheDocument();
      expect(callout).toHaveTextContent(/read-only mode: write query rejected/i);
    });

    it('allows SELECT queries in read-only mode', async () => {
      const mockResult: QueryResult = {
        columns: [{ name: 'val', data_type: 'INTEGER', nullable: true }],
        rows: [[{ Integer: 123 }]],
        execution_time_ms: 5,
        rows_affected: null,
      };
      const execSpy = vi.spyOn(dbApi, 'executeQuery').mockResolvedValue(mockResult);

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-ro-select',
            title: 'RO Select Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT * FROM users;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-ro-select',
      });

      render(<SqlEditor isReadOnly={true} tabId="tab-ro-select" />);

      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      expect(execSpy).toHaveBeenCalledWith('tab-ro-select', expect.stringContaining('SELECT * FROM users'), 501);
      expect(screen.queryByTestId('sql-error-callout')).not.toBeInTheDocument();
    });
  });

  describe('Schema-Aware Autocomplete (Issue #91)', () => {
    it('fetches schema on mount and invalidates on DDL query execution', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        users: ['id', 'email', 'name'],
        orders: ['id', 'user_id', 'amount'],
      });
      const invalidateSpy = vi.fn();

      const { useSchemaStore } = await import('../../stores/schemaStore');
      useSchemaStore.setState({
        fetchSchema: fetchSpy,
        invalidateSchema: invalidateSpy,
        schemas: {
          'conn-1': {
            users: ['id', 'email', 'name'],
            orders: ['id', 'user_id', 'amount'],
          },
        },
      });

      const ddlResult: QueryResult = {
        columns: [],
        rows: [],
        execution_time_ms: 12,
        rows_affected: 0,
      };
      vi.spyOn(dbApi, 'executeQuery').mockResolvedValue(ddlResult);

      useConnectionStore.setState({
        connections: [
          {
            id: 'conn-1',
            name: 'Postgres DB',
            driver: 'postgres',
            database: 'test_db',
          },
        ],
      });

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-ddl',
            title: 'DDL Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'CREATE TABLE products (id INTEGER, name TEXT);',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-ddl',
      });

      render(<SqlEditor tabId="tab-ddl" />);

      expect(fetchSpy).toHaveBeenCalledWith('conn-1', 'postgres', undefined);

      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      expect(invalidateSpy).toHaveBeenCalledWith('conn-1');
    });

    it('passes tab.databaseName when fetching schema for MySQL/MariaDB without schemaName', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        employees: ['emp_no', 'first_name'],
      });

      const { useSchemaStore } = await import('../../stores/schemaStore');
      useSchemaStore.setState({
        fetchSchema: fetchSpy,
        schemas: {},
      });

      useConnectionStore.setState({
        connections: [
          {
            id: 'conn-mysql',
            name: 'GCP',
            driver: 'mariadb',
            host: 'localhost',
            port: 3306,
            database: '',
            user: 'root',
            read_only: false,
          },
        ],
        connectedConnectionIds: ['conn-mysql'],
      });

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-mysql-emp',
            title: 'เงินเดือนพนักงาน',
            type: 'query',
            connectionId: 'conn-mysql',
            databaseName: 'employees',
            queryContent: 'SELECT * FROM `employees`.`employees` WHERE emp',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-mysql-emp',
      });

      render(<SqlEditor tabId="tab-mysql-emp" />);

      expect(fetchSpy).toHaveBeenCalledWith('conn-mysql', 'mariadb', 'employees');
    });

    it('auto-fetches referenced namespace schema for Saved Query without databaseName', async () => {
      vi.useFakeTimers();
      try {
        const fetchSpy = vi.fn().mockResolvedValue({});
        const fetchNamespaceSpy = vi.fn().mockResolvedValue({
          employees: ['emp_no', 'birth_date', 'first_name'],
        });

        const { useSchemaStore } = await import('../../stores/schemaStore');
        useSchemaStore.setState({
          fetchSchema: fetchSpy,
          fetchNamespaceSchema: fetchNamespaceSpy,
          schemas: {},
          namespaceSchemas: {},
        });

        useConnectionStore.setState({
          connections: [
            {
              id: 'conn-mysql',
              name: 'GCP',
              driver: 'mariadb',
              host: 'localhost',
              port: 3306,
              database: '',
              user: 'root',
              read_only: false,
            },
          ],
          connectedConnectionIds: ['conn-mysql'],
        });

        useTabStore.setState({
          tabs: [
            {
              id: 'tab-saved-emp',
              title: 'เงินเดือนพนักงาน',
              type: 'query',
              connectionId: 'conn-mysql',
              queryContent:
                'SELECT employees. FROM `employees`.`employees` INNER JOIN `employees`.`salaries` ON `employees`.`emp_no` = `salaries`.`emp_no`',
              autoCommit: true,
            },
          ],
          activeTabId: 'tab-saved-emp',
        });

        render(<SqlEditor tabId="tab-saved-emp" />);

        await act(async () => {
          vi.advanceTimersByTime(350);
        });

        expect(fetchNamespaceSpy).toHaveBeenCalledWith('conn-mysql', 'mariadb', 'employees');
      } finally {
        vi.useRealTimers();
      }
    });

    it('renders database selector on EditorToolbar and binds tab database on change', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({});
      const openSessionSpy = vi.spyOn(dbApi, 'openSession').mockResolvedValue(undefined);

      const { useSchemaStore } = await import('../../stores/schemaStore');
      useSchemaStore.setState({
        fetchSchema: fetchSpy,
        schemas: {},
        schemaTrees: {
          'conn-mysql': [
            { name: 'POS', node_type: 'database', children: [] },
            { name: 'employees', node_type: 'database', children: [] },
          ],
        },
      });

      useConnectionStore.setState({
        connections: [
          {
            id: 'conn-mysql',
            name: 'GCP',
            driver: 'mariadb',
            host: 'localhost',
            port: 3306,
            database: '',
            user: 'root',
            read_only: false,
          },
        ],
        connectedConnectionIds: ['conn-mysql'],
      });

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-db-select',
            title: 'Query (GCP)',
            type: 'query',
            connectionId: 'conn-mysql',
            databaseName: 'POS',
            queryContent: 'SELECT 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-db-select',
      });

      render(<SqlEditor tabId="tab-db-select" />);

      const selector = screen.getByTestId('editor-database-selector');
      const trigger = selector.querySelector('button');
      expect(trigger).toBeTruthy();
      fireEvent.click(trigger!);
      fireEvent.click(await screen.findByText('employees'));

      expect(useTabStore.getState().tabs[0].databaseName).toBe('employees');
      expect(useSchemaStore.getState().activeContextByConnection['conn-mysql']?.databaseName).toBe(
        'employees'
      );
      expect(openSessionSpy).toHaveBeenCalledWith('conn-mysql', 'tab-db-select', 'employees');
      expect(fetchSpy).toHaveBeenCalledWith('conn-mysql', 'mariadb', 'employees');
    });
  });

  describe('SQL Formatter (Issue #92)', () => {
    it('formats SQL when clicking Format button in toolbar', async () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-fmt',
            title: 'Format Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'select id,name from users where id=1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-fmt',
      });

      render(<SqlEditor tabId="tab-fmt" />);

      const formatBtn = screen.getByTestId('format-sql-btn');
      expect(formatBtn).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(formatBtn);
      });

      await waitFor(() => {
        const updated = useTabStore.getState().tabs.find((t) => t.id === 'tab-fmt');
        expect(updated?.queryContent).toContain('SELECT');
        expect(updated?.queryContent).toContain('FROM');
        expect(updated?.queryContent).toContain('WHERE');
      });
    });

    it('formats SQL on ⌘⇧F / Ctrl+Shift+F key press', async () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-fmt-key',
            title: 'Format Key Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'select * from products;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-fmt-key',
      });

      const { container } = render(<SqlEditor tabId="tab-fmt-key" />);

      const editorContainer = container.querySelector('.sql-editor-container')!;
      fireEvent.keyDown(editorContainer, {
        key: 'f',
        shiftKey: true,
        metaKey: true,
      });

      await waitFor(() => {
        const updated = useTabStore.getState().tabs.find((t) => t.id === 'tab-fmt-key');
        expect(updated?.queryContent).toContain('SELECT');
        expect(updated?.queryContent).toContain('FROM');
      });
    });

    it('runs only statement at cursor on Ctrl+Enter and all statements on Ctrl+Shift+Enter', async () => {
      vi.mocked(dbApi.executeQuery).mockResolvedValue({
        columns: [{ name: 'a', data_type: 'INTEGER', nullable: false }],
        rows: [[{ Integer: 1 }]],
        execution_time_ms: 10,
        rows_affected: null,
      });

      const fullSql = 'SELECT 1; SELECT 2;';
      useTabStore.setState({
        tabs: [{ ...sampleTab, queryContent: fullSql }],
        activeTabId: 'tab-test-1',
      });

      let viewInstance: EditorView | null = null;
      render(
        <SqlEditor
          tabId="tab-test-1"
          onEditorCreated={(v) => {
            viewInstance = v;
          }}
        />
      );

      expect(viewInstance).not.toBeNull();
      act(() => {
        viewInstance!.dispatch({ selection: { anchor: 12 } }); // inside SELECT 2
      });

      await act(async () => {
        fireEvent.keyDown(viewInstance!.contentDOM, { key: 'Enter', ctrlKey: true });
      });

      expect(dbApi.executeQuery).toHaveBeenCalledTimes(1);
      expect(dbApi.executeQuery).toHaveBeenCalledWith(
        'tab-test-1',
        expect.stringContaining('SELECT 2'),
        501
      );

      vi.mocked(dbApi.executeQuery).mockClear();

      await act(async () => {
        fireEvent.keyDown(viewInstance!.contentDOM, { key: 'Enter', ctrlKey: true, shiftKey: true });
      });

      expect(dbApi.executeQuery).toHaveBeenCalledTimes(2);
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT 1');
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT 2');
    });
  });

  describe('Multi-Statement Execution (Issue #92)', () => {
    it('executes multiple statements sequentially and reports allResults to onQueryResult', async () => {
      const res1: QueryResult = {
        columns: [{ name: 'id', data_type: 'integer', nullable: false }],
        rows: [[1]],
        execution_time_ms: 10,
        rows_affected: null,
      };
      const res2: QueryResult = {
        columns: [{ name: 'val', data_type: 'text', nullable: false }],
        rows: [['test']],
        execution_time_ms: 15,
        rows_affected: null,
      };

      const execSpy = vi.spyOn(dbApi, 'executeQuery')
        .mockResolvedValueOnce(res1)
        .mockResolvedValueOnce(res2);

      const handleResult = vi.fn();

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-multi',
            title: 'Multi Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT 1; SELECT "test" as val;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-multi',
      });

      render(<SqlEditor tabId="tab-multi" onQueryResult={handleResult} />);

      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      expect(execSpy).toHaveBeenCalledTimes(2);
      expect(handleResult).toHaveBeenCalledWith(
        expect.objectContaining({ execution_time_ms: 25 }),
        expect.arrayContaining([
          expect.objectContaining({ statement: 'SELECT 1' }),
          expect.objectContaining({ statement: expect.stringContaining('SELECT "test" as val') }),
        ]),
        'tab-multi'
      );
    });
  });

  describe('Horizontal Split Layout (Issue #97)', () => {
    it('renders toggle split direction button and toggles direction', async () => {
      localStorage.removeItem('datacore-split-direction');

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-split',
            title: 'Split Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-split',
      });

      render(<SqlEditor tabId="tab-split" />);

      const splitBtn = screen.getByTestId('toggle-split-btn');
      expect(splitBtn).toBeInTheDocument();
      expect(splitBtn).toHaveAttribute('title', expect.stringContaining('Horizontal'));

      await act(async () => {
        fireEvent.click(splitBtn);
      });

      expect(localStorage.getItem('datacore-split-direction')).toBe('horizontal');
      expect(splitBtn).toHaveAttribute('title', expect.stringContaining('Vertical'));
    });
  });

  describe('Click Anywhere to Focus Query Editor (Issue #157)', () => {
    it('renders editor container with cursor-text and full-height layout', () => {
      render(<SqlEditor />);
      const container = screen.getByTestId('sql-editor-container');
      expect(container).toBeInTheDocument();
      expect(container.style.cursor).toBe('text');
      expect(container.style.flex).toContain('1');
    });

    it('focuses editor view when clicking anywhere on the editor container', async () => {
      let createdView: any = null;
      render(
        <SqlEditor
          onEditorCreated={(view) => {
            createdView = view;
          }}
        />
      );

      const container = screen.getByTestId('sql-editor-container');
      expect(container).toBeInTheDocument();

      if (createdView) {
        const focusSpy = vi.spyOn(createdView, 'focus');
        fireEvent.click(container);
        expect(focusSpy).toHaveBeenCalled();
      } else {
        // Fallback check click event triggers without error
        expect(() => fireEvent.click(container)).not.toThrow();
      }
    });
  });

  describe('Toggle Line Comment Shortcut (Issue #158)', () => {
    it('supports toggling SQL comment with toggleComment command in editor', async () => {
      let createdView: any = null;
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-comment',
            title: 'Comment Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-comment',
      });

      render(
        <SqlEditor
          tabId="tab-comment"
          onEditorCreated={(view) => {
            createdView = view;
          }}
        />
      );

      expect(createdView).not.toBeNull();
      if (createdView) {
        const { toggleComment } = await import('@codemirror/commands');
        act(() => {
          toggleComment(createdView);
        });
        expect(createdView.state.doc.toString()).toBe('-- SELECT 1;');

        act(() => {
          toggleComment(createdView);
        });
        expect(createdView.state.doc.toString()).toBe('SELECT 1;');
      }
    });
  });

  describe('Driver-aware Safe Limit (Issue #166)', () => {
    it('does not append LIMIT when connection driver is mssql', async () => {
      useConnectionStore.setState({
        connections: [{ id: 'conn-mssql', name: 'MSSQL Conn', driver: 'mssql', database: 'master' }],
        activeConnectionId: 'conn-mssql',
        connectedConnectionIds: ['conn-mssql'],
      });
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-mssql',
            title: 'MSSQL Tab',
            type: 'query',
            connectionId: 'conn-mssql',
            queryContent: 'SELECT * FROM users;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-mssql',
      });

      render(<SqlEditor tabId="tab-mssql" />);
      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-mssql', 'SELECT * FROM users;');
      });
    });

    it('inserts newline before LIMIT when query ends with a single-line comment', async () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-comment-limit',
            title: 'Comment Limit Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT * FROM users -- all users',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-comment-limit',
      });

      render(<SqlEditor tabId="tab-comment-limit" />);
      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        expect(dbApi.executeQuery).toHaveBeenCalledWith(
          'tab-comment-limit',
          'SELECT * FROM users -- all users\nLIMIT 501 OFFSET 0;',
          501
        );
      });
    });
  });

  describe('Security & Dialect Read-Only Guardrails (#285)', () => {
    it('blocks EXPLAIN ANALYZE in read-only mode', async () => {
      const execSpy = vi.spyOn(dbApi, 'executeQuery');
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-ro-explain',
            title: 'RO Explain Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'DELETE FROM users WHERE id = 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-ro-explain',
      });

      render(<SqlEditor isReadOnly={true} tabId="tab-ro-explain" />);
      fireEvent.click(screen.getByTestId('analyze-menu-btn'));
      const analyzeBtn = screen.getByRole('menuitem', { name: /explain analyze/i });
      await act(async () => {
        fireEvent.click(analyzeBtn);
      });

      expect(execSpy).not.toHaveBeenCalled();
      const callout = await screen.findByTestId('sql-error-callout');
      expect(callout).toHaveTextContent(/read-only mode/i);
    });

    it('rejects dialect parser bypass payloads in isWriteQuery', async () => {
      const { isWriteQuery } = await import('./SqlEditor');
      expect(isWriteQuery("SELECT '\\'; DROP TABLE users; --'", 'postgres')).toBe(true);
      expect(isWriteQuery("SELECT '\\'; DROP TABLE users; --'", 'sqlite')).toBe(true);
      expect(isWriteQuery("SELECT '\\'; DROP TABLE users; --'", 'mysql')).toBe(false);
      expect(isWriteQuery('DO $$ BEGIN DELETE FROM users; END $$;', 'postgres')).toBe(true);
      expect(isWriteQuery('SET default_transaction_read_only = off;', 'postgres')).toBe(true);
      expect(isWriteQuery('BEGIN READ WRITE;', 'postgres')).toBe(true);
      expect(isWriteQuery('EXPLAIN ANALYZE DELETE FROM users;', 'postgres')).toBe(true);
      expect(isWriteQuery('SELECT 1\nDELETE FROM users', 'mssql')).toBe(true);
      expect(isWriteQuery('SELECT 1 /*!50000 ; DROP TABLE users */', 'mysql')).toBe(true);
      expect(
        isWriteQuery('WITH cte AS (SELECT 1 AS id) SELECT * INTO dbo.pwn_table FROM cte;', 'mssql')
      ).toBe(true);
      expect(
        isWriteQuery(
          "WITH cte AS (SELECT 1 AS id) SELECT * INTO OUTFILE '/tmp/pwn.csv' FROM cte;",
          'mysql'
        )
      ).toBe(true);
      expect(
        isWriteQuery("SELECT * INTO DUMPFILE '/tmp/pwn.bin' FROM users;", 'mysql')
      ).toBe(true);
      expect(
        isWriteQuery('WITH cte AS (SELECT 1 AS id) SELECT * FROM cte;', 'postgres')
      ).toBe(false);
    });

    it('tags onQueryResult with originating tabId and does not leak metrics/error across tab switch (#293)', async () => {
      let resolveSlowQuery!: (res: QueryResult) => void;
      vi.spyOn(dbApi, 'executeQuery').mockImplementationOnce(
        () =>
          new Promise<QueryResult>((resolve) => {
            resolveSlowQuery = resolve;
          })
      );

      const tabA: Tab = {
        id: 'tab-race-a',
        connectionId: 'conn-1',
        type: 'query',
        title: 'Tab A',
        autoCommit: true,
        queryContent: 'SELECT 1;',
      };
      const tabB: Tab = {
        id: 'tab-race-b',
        connectionId: 'conn-1',
        type: 'query',
        title: 'Tab B',
        autoCommit: true,
        queryContent: 'SELECT 2;',
      };
      useTabStore.setState({ tabs: [tabA, tabB], activeTabId: 'tab-race-a' });

      const onQueryResult = vi.fn();
      const { rerender } = render(<SqlEditor tabId="tab-race-a" onQueryResult={onQueryResult} />);

      const runBtn = screen.getByRole('button', { name: /run/i });
      await act(async () => {
        fireEvent.click(runBtn);
      });

      // Switch to Tab B while Tab A's query is still in flight
      await act(async () => {
        useTabStore.setState({ activeTabId: 'tab-race-b' });
        rerender(<SqlEditor tabId="tab-race-b" onQueryResult={onQueryResult} />);
      });

      // Now Tab A's slow query finishes
      const tabAResult: QueryResult = {
        columns: [{ name: 'val', data_type: 'INTEGER', nullable: false }],
        rows: [[{ Integer: 999 }]],
        execution_time_ms: 777,
        rows_affected: null,
      };
      await act(async () => {
        resolveSlowQuery(tabAResult);
      });

      // Result must be routed to originating tab-race-a, and Tab B's toolbar must NOT show Tab A's 777 ms metric
      expect(onQueryResult).toHaveBeenCalledWith(tabAResult, undefined, 'tab-race-a');
      expect(screen.queryByText(/777 ms/i)).toBeNull();
    });
  });

  describe('Run Selected SQL UX', () => {
    it('switches Run button to Run Selected and shows Run All when text is selected, and Run All executes full script', async () => {
      vi.mocked(dbApi.executeQuery).mockResolvedValue({
        columns: [{ name: 'a', data_type: 'INTEGER', nullable: false }],
        rows: [[{ Integer: 1 }]],
        execution_time_ms: 10,
        rows_affected: null,
      });

      const fullSql = 'SELECT 1; SELECT 2;';
      useTabStore.setState({
        tabs: [{ ...sampleTab, queryContent: fullSql }],
        activeTabId: 'tab-test-1',
      });

      let viewInstance: EditorView | null = null;
      render(
        <SqlEditor
          tabId="tab-test-1"
          onEditorCreated={(v) => {
            viewInstance = v;
          }}
        />
      );

      expect(viewInstance).not.toBeNull();
      act(() => {
        viewInstance!.dispatch({
          selection: { anchor: 0, head: 9 },
        });
      });

      expect(screen.getByTestId('run-query-btn')).toHaveTextContent(/Run Selected/i);
      fireEvent.click(screen.getByTestId('run-options-btn'));
      const runAllBtn = screen.getByTestId('run-all-btn');
      expect(runAllBtn).toBeDefined();

      // Clicking Run All executes the entire script despite selection
      await act(async () => {
        fireEvent.click(runAllBtn);
      });
      expect(dbApi.executeQuery).toHaveBeenCalledTimes(2);
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT 1');
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', expect.stringContaining('SELECT 2'));
    });

    it('opens context menu on right-click with Run Selected SQL option when text is selected', async () => {
      vi.mocked(dbApi.executeQuery).mockResolvedValue({
        columns: [{ name: 'a', data_type: 'INTEGER', nullable: false }],
        rows: [[{ Integer: 1 }]],
        execution_time_ms: 8,
        rows_affected: null,
      });

      const fullSql = 'SELECT 1;\nSELECT 2;';
      useTabStore.setState({
        tabs: [{ ...sampleTab, queryContent: fullSql }],
        activeTabId: 'tab-test-1',
      });

      let viewInstance: EditorView | null = null;
      render(
        <SqlEditor
          tabId="tab-test-1"
          onEditorCreated={(v) => {
            viewInstance = v;
          }}
        />
      );

      expect(viewInstance).not.toBeNull();
      act(() => {
        viewInstance!.dispatch({
          selection: { anchor: 0, head: 9 },
        });
      });

      fireEvent.contextMenu(screen.getByTestId('sql-editor-container'), {
        clientX: 120,
        clientY: 200,
      });

      const ctxRunSelected = screen.getByTestId('ctx-run-selected-sql');
      expect(ctxRunSelected).toBeDefined();

      await act(async () => {
        fireEvent.click(ctxRunSelected);
      });

      expect(dbApi.executeQuery).toHaveBeenCalledTimes(1);
      expect(dbApi.executeQuery).toHaveBeenCalledWith('tab-test-1', 'SELECT 1 LIMIT 501 OFFSET 0;', 501);
    });

    it('flushes/cancels pending debounced edits before history insert or run so SQL is never lost or reverted (NB-04)', async () => {
      vi.mocked(dbApi.executeQuery).mockResolvedValue({
        columns: [{ name: 'ok', data_type: 'INTEGER', nullable: false }],
        rows: [[{ Integer: 1 }]],
        execution_time_ms: 5,
        rows_affected: null,
      });

      useQueryHistoryStore.setState({
        history: [
          {
            id: 'hist-nb04',
            sql: 'SELECT 999 FROM history_tbl;',
            connectionId: 'conn-test',
            connectionName: 'Test DB',
            executedAt: Date.now(),
            status: 'success',
            executionTimeMs: 3,
          },
        ],
      });

      useTabStore.setState({
        tabs: [{ ...sampleTab, queryContent: '' }],
        activeTabId: 'tab-test-1',
      });

      let viewInstance: EditorView | null = null;
      render(
        <SqlEditor
          tabId="tab-test-1"
          onEditorCreated={(v) => {
            viewInstance = v;
          }}
        />
      );

      expect(viewInstance).not.toBeNull();

      // Open History drawer via Tools menu
      fireEvent.click(screen.getByTestId('tools-menu-btn'));
      const historyBtn = screen.getByRole('menuitem', { name: /^history/i });
      fireEvent.click(historyBtn);

      // Simulate rapid typing (< 250ms debounce window)
      act(() => {
        viewInstance!.dispatch({
          changes: { from: 0, to: 0, insert: 'SELECT 1;' },
        });
      });

      // Immediately click "Insert" from History drawer before 250ms elapses
      const insertBtn = screen.getByRole('button', { name: /^insert$/i });
      fireEvent.click(insertBtn);

      // Wait past 250ms debounce window
      await new Promise((r) => setTimeout(r, 320));

      const afterInsert = useTabStore.getState().tabs[0].queryContent;
      expect(afterInsert).toContain('SELECT 1;');
      expect(afterInsert).toContain('SELECT 999 FROM history_tbl;');

      // Now type again (< 250ms) and immediately click "Run" (replaces content)
      act(() => {
        viewInstance!.dispatch({
          changes: { from: 0, to: viewInstance!.state.doc.length, insert: 'STALE TYPED SQL;' },
        });
      });
      const drawerRunBtn = screen.getAllByRole('button', { name: /^run$/i }).pop()!;
      fireEvent.click(drawerRunBtn);

      // Wait past 250ms debounce window: stale debounce MUST NOT overwrite replaced SQL
      await new Promise((r) => setTimeout(r, 320));

      expect(useTabStore.getState().tabs[0].queryContent).toBe('SELECT 999 FROM history_tbl;');
    });

    it('uses fixed tooltip positioning portaled to body and keeps extensions stable on edits', async () => {
      const { showTooltip } = await import('@codemirror/view');
      const { StateEffect } = await import('@codemirror/state');
      let viewInstance: any = null;
      render(
        <SqlEditor
          onEditorCreated={(view) => {
            viewInstance = view;
          }}
        />
      );

      await waitFor(() => {
        expect(viewInstance).not.toBeNull();
      });

      const tooltipExtension = showTooltip.of({
        pos: 0,
        above: false,
        create: () => {
          const dom = document.createElement('div');
          dom.textContent = 'birth_date';
          return { dom };
        },
      });

      act(() => {
        viewInstance.dispatch({
          effects: StateEffect.appendConfig.of(tooltipExtension),
        });
      });

      const tooltipEl = document.body.querySelector('.cm-tooltip') as HTMLElement | null;
      expect(tooltipEl).not.toBeNull();
      expect(tooltipEl?.style.position).toBe('fixed');

      // Typing should not tear down or re-create the tooltip container
      act(() => {
        viewInstance.dispatch({
          changes: { from: 0, to: 0, insert: 'SELECT ' },
        });
      });
      expect(document.body.querySelector('.cm-tooltip')).toBe(tooltipEl);
    });

    it('supports Lazy Load (500/chunk) mode and detects hasMore from limit + 1 rows', async () => {
      const { dbApi } = await import('../../api/db');
      const rows501 = Array.from({ length: 501 }, (_, i) => [i + 1]);
      vi.mocked(dbApi.executeQuery).mockResolvedValueOnce({
        columns: [{ name: 'id', data_type: 'INT', nullable: false }],
        rows: rows501,
        execution_time_ms: 12,
      });

      const handleResult = vi.fn();
      render(<SqlEditor onQueryResult={handleResult} />);

      const limitSelect = screen.getByLabelText('Safe Limit');
      fireEvent.click(limitSelect);
      fireEvent.click(screen.getByRole('option', { name: /Lazy Load/i }));
      expect(limitSelect).toHaveTextContent(/Lazy Load/i);

      const runBtn = screen.getByRole('button', { name: /^run/i });
      fireEvent.click(runBtn);

      await waitFor(() => {
        expect(dbApi.executeQuery).toHaveBeenCalledWith(
          expect.any(String),
          expect.stringContaining('LIMIT 501 OFFSET 0'),
          501
        );
        expect(handleResult).toHaveBeenCalledTimes(1);
      });

      const passedResult = handleResult.mock.calls[0][0];
      expect(passedResult.rows).toHaveLength(500);
      expect(passedResult.__lazyMeta).toMatchObject({
        chunkSize: 500,
        hasMore: true,
      });
    });

    it('guards against double-run when Cmd+Enter is pressed rapidly or while query is in flight (FE-002)', async () => {
      const { dbApi } = await import('../../api/db');
      let resolveQuery!: (val: any) => void;
      vi.mocked(dbApi.executeQuery).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveQuery = resolve;
          })
      );

      const { container } = render(<SqlEditor />);
      const editorContainer = container.querySelector('.sql-editor-container');
      expect(editorContainer).not.toBeNull();

      await act(async () => {
        fireEvent.keyDown(editorContainer!, { key: 'Enter', metaKey: true, bubbles: true });
        fireEvent.keyDown(editorContainer!, { key: 'Enter', metaKey: true, bubbles: true });
      });

      await waitFor(() => {
        expect(dbApi.executeQuery).toHaveBeenCalledTimes(1);
      });

      await act(async () => {
        resolveQuery(mockQueryResult);
      });
    });

    it('expands extra_results into multiple result tabs for single-statement execution', async () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-multi-res',
            connectionId: 'conn-1',
            type: 'query',
            title: 'Call SP',
            autoCommit: true,
            queryContent: 'CALL sp_multi();',
          },
        ],
        activeTabId: 'tab-multi-res',
      });
      useConnectionStore.setState({
        connections: [{ id: 'conn-1', name: 'MySQL Conn', driver: 'mysql', database: 'testdb' }],
        activeConnectionId: 'conn-1',
        connectedConnectionIds: ['conn-1'],
      });

      vi.mocked(dbApi.executeQuery).mockResolvedValueOnce({
        columns: [{ name: 'id', data_type: 'INT', nullable: false }],
        rows: [[1]],
        execution_time_ms: 5,
        rows_affected: 1,
        extra_results: [
          {
            columns: [{ name: 'total', data_type: 'BIGINT', nullable: false }],
            rows: [[99]],
            execution_time_ms: 5,
            rows_affected: 1,
          },
        ],
      });

      const onQueryResult = vi.fn();
      render(<SqlEditor tabId="tab-multi-res" onQueryResult={onQueryResult} />);

      await act(async () => {
        fireEvent.click(screen.getByTestId('run-query-btn'));
      });

      await waitFor(() => {
        expect(onQueryResult).toHaveBeenCalledTimes(1);
        const [primary, allResults, tabId] = onQueryResult.mock.calls[0];
        expect(tabId).toBe('tab-multi-res');
        expect(primary.rows).toEqual([[1]]);
        expect(allResults).toHaveLength(2);
        expect(allResults[1].columns[0].name).toBe('total');
        expect(allResults[1].rows).toEqual([[99]]);
      });
    });

    it('strips MySQL DELIMITER directives for single-statement CREATE PROCEDURE and triggers schema refresh', async () => {
      const procedureSql = [
        'DELIMITER //',
        '',
        'CREATE PROCEDURE sp_update_salary(',
        '    IN p_emp_no INT,',
        '    IN p_new_salary INT',
        ')',
        'BEGIN',
        '    UPDATE salaries SET salary = p_new_salary WHERE emp_no = p_emp_no;',
        'END //',
      ].join('\n');

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-sp-delim',
            connectionId: 'conn-1',
            type: 'query',
            title: 'New Procedure',
            autoCommit: true,
            queryContent: procedureSql,
          },
        ],
        activeTabId: 'tab-sp-delim',
      });
      useConnectionStore.setState({
        connections: [{ id: 'conn-1', name: 'MySQL Conn', driver: 'mysql', database: 'employees' }],
        activeConnectionId: 'conn-1',
        connectedConnectionIds: ['conn-1'],
      });

      const fetchSchemaTreeSpy = vi
        .spyOn(useSchemaStore.getState(), 'fetchSchemaTree')
        .mockResolvedValue([]);

      vi.mocked(dbApi.executeQuery).mockResolvedValueOnce({
        columns: [],
        rows: [],
        execution_time_ms: 8,
        rows_affected: 0,
      });

      render(<SqlEditor tabId="tab-sp-delim" />);

      await act(async () => {
        fireEvent.click(screen.getByTestId('run-query-btn'));
      });

      await waitFor(() => {
        expect(dbApi.executeQuery).toHaveBeenCalledTimes(1);
        const [, executedSql] = vi.mocked(dbApi.executeQuery).mock.calls[0];
        expect(executedSql).not.toMatch(/DELIMITER/i);
        expect(executedSql.trimStart()).toMatch(/^CREATE PROCEDURE sp_update_salary\(/);
        expect(executedSql.trimEnd()).toMatch(/END$/);
        expect(fetchSchemaTreeSpy).toHaveBeenCalledWith('conn-1');
      });

      fetchSchemaTreeSpy.mockRestore();
    });

    it('clears stale connection error banner once reconnect succeeds', async () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-reconnect',
            connectionId: 'conn-1',
            type: 'query',
            title: 'Query',
            autoCommit: true,
            queryContent: 'SELECT 1;',
          },
        ],
        activeTabId: 'tab-reconnect',
      });
      useConnectionStore.setState({
        connections: [{ id: 'conn-1', name: 'Localhost-PostgreSQL', driver: 'postgres', database: 'employees' }],
        activeConnectionId: null,
        connectedConnectionIds: [],
      });

      vi.mocked(dbApi.openSession)
        .mockRejectedValueOnce(new Error('Database error: Connection refused (os error 61)'))
        .mockResolvedValueOnce(undefined);

      render(<SqlEditor tabId="tab-reconnect" />);

      await act(async () => {
        fireEvent.click(screen.getByTestId('editor-banner-connect-btn'));
      });

      await waitFor(() => {
        expect(screen.getByText(/Connection refused/i)).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('editor-banner-connect-btn'));
      });

      await waitFor(() => {
        expect(useConnectionStore.getState().connectedConnectionIds).toContain('conn-1');
        expect(screen.queryByText(/Connection refused/i)).not.toBeInTheDocument();
      });
    });

    it('does not crash with Rules of Hooks when transitioning from missing tab to valid tab', () => {
      const { rerender } = render(<SqlEditor tabId="non-existent-tab-id" />);
      expect(screen.getByText('No query tab selected')).toBeInTheDocument();

      useTabStore.setState({
        tabs: [
          {
            id: 'tab-hooks',
            title: 'Hooks Tab',
            type: 'query',
            connectionId: 'conn-1',
            queryContent: 'SELECT 1;',
            autoCommit: true,
          },
        ],
        activeTabId: 'tab-hooks',
      });

      expect(() => rerender(<SqlEditor tabId="tab-hooks" />)).not.toThrow();
    });
  });
});
