import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { SqlEditor } from './SqlEditor';
import { useTabStore } from '../../stores/tabStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { dbApi } from '../../api/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    openSession: vi.fn().mockResolvedValue(undefined),
    executeQuery: vi.fn().mockResolvedValue({
      columns: [{ name: 'id', data_type: 'INTEGER', nullable: false }],
      rows: [[1]],
      execution_time_ms: 5,
    }),
    executeDirectQuery: vi.fn().mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 1,
    }),
    cancelQuery: vi.fn(),
    setAutocommit: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
  },
}));

describe('SqlEditor Drag-and-Drop File-to-Query', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-duck',
          name: 'Local DuckDB',
          driver: 'duckdb',
          database: ':memory:',
        },
      ],
      activeConnectionId: 'conn-duck',
      connectedConnectionIds: ['conn-duck'],
    });
    useTabStore.setState({
      tabs: [
        {
          id: 'tab-duck-1',
          connectionId: 'conn-duck',
          type: 'query',
          title: 'Query 1',
          autoCommit: true,
          queryContent: '',
        },
      ],
      activeTabId: 'tab-duck-1',
    });
  });

  it('shows drop overlay on dragOver and auto-executes DuckDB read_parquet query on drop', async () => {
    const onQueryResult = vi.fn();
    render(<SqlEditor tabId="tab-duck-1" theme="dark" onQueryResult={onQueryResult} />);

    const container = screen.getByTestId('sql-editor-container');

    fireEvent.dragOver(container, {
      dataTransfer: {
        types: ['Files'],
        files: [{ name: 'events.parquet' }],
        dropEffect: 'none',
      },
    });
    expect(screen.getByTestId('sql-editor-drop-overlay')).toBeInTheDocument();

    fireEvent.drop(container, {
      dataTransfer: {
        files: [{ name: 'events.parquet', path: '/Users/dev/events.parquet' }],
        getData: () => '',
      },
    });

    await waitFor(() => {
      expect(useTabStore.getState().tabs[0].queryContent).toContain(
        "read_parquet('/Users/dev/events.parquet')"
      );
    });

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalledWith(
        'tab-duck-1',
        expect.stringContaining("read_parquet('/Users/dev/events.parquet')")
      );
    });
  });

  it('cancels/flushes pending debounced edits when a file is dropped within 250ms so dropped SQL is not overwritten (NB-04)', async () => {
    let viewInstance: EditorView | null = null;
    render(
      <SqlEditor
        tabId="tab-duck-1"
        theme="dark"
        onEditorCreated={(v) => {
          viewInstance = v;
        }}
      />
    );

    expect(viewInstance).not.toBeNull();
    // Simulate rapid typing (< 250ms) which schedules the 250ms debounce timer
    act(() => {
      viewInstance!.dispatch({
        changes: { from: 0, to: 0, insert: 'SELECT 123;' },
      });
    });

    // Immediately drop a parquet file before 250ms elapses
    const container = screen.getByTestId('sql-editor-container');
    fireEvent.drop(container, {
      dataTransfer: {
        files: [{ name: 'sales.parquet', path: '/Users/dev/sales.parquet' }],
        getData: () => '',
      },
    });

    // Wait past the 250ms debounce window to confirm stale timer does NOT overwrite dropped SQL
    await new Promise((r) => setTimeout(r, 320));

    const content = useTabStore.getState().tabs[0].queryContent ?? '';
    expect(content).toContain("read_parquet('/Users/dev/sales.parquet')");
  });
});
