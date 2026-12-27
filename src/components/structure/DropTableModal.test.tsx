import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DropTableModal } from './DropTableModal';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeQuery: vi.fn(),
    executeDirectQuery: vi.fn().mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 }),
    closeSession: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('DropTableModal', () => {
  const onClose = vi.fn();
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useTabStore.setState({
      tabs: [
        {
          id: 'tab-1',
          title: 'users',
          type: 'table',
          connectionId: 'conn-1',
          tableName: 'users',
          schemaName: 'public',
          autoCommit: true,
          queryContent: '',
        },
        {
          id: 'tab-2',
          title: 'orders',
          type: 'table',
          connectionId: 'conn-1',
          tableName: 'orders',
          schemaName: 'public',
          autoCommit: true,
          queryContent: '',
        },
      ],
      activeTabId: 'tab-1',
    });
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <DropTableModal
        isOpen={false}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders modal with table name and requires exact confirmation name', async () => {
    render(
      <DropTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    expect(screen.getByRole('heading', { name: /drop table/i })).toBeInTheDocument();
    expect(screen.getByText('public.users')).toBeInTheDocument();

    const submitBtn = screen.getByTestId('confirm-drop-table-btn');
    expect(submitBtn).toBeDisabled();

    const input = screen.getByTestId('drop-table-confirm-input');
    fireEvent.change(input, { target: { value: 'wrong_name' } });
    expect(submitBtn).toBeDisabled();

    fireEvent.change(input, { target: { value: 'users' } });
    expect(submitBtn).not.toBeDisabled();
  });

  it('executes DROP TABLE with CASCADE when checked and closes tabs', async () => {
    (dbApi.executeQuery as any).mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 10,
    });

    render(
      <DropTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const cascadeCheckbox = screen.getByRole('checkbox');
    fireEvent.click(cascadeCheckbox);

    const input = screen.getByTestId('drop-table-confirm-input');
    fireEvent.change(input, { target: { value: 'users' } });

    const submitBtn = screen.getByTestId('confirm-drop-table-btn');
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-1',
        'DROP TABLE "public"."users" CASCADE;'
      );
      expect(onSuccess).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });

    // Verify matching tab was closed
    const currentTabs = useTabStore.getState().tabs;
    expect(currentTabs.find((t) => t.tableName === 'users')).toBeUndefined();
    expect(currentTabs.find((t) => t.tableName === 'orders')).toBeDefined();
  });

  it('contains long drop errors in a scrollable banner without overflowing the dialog', async () => {
    const longErr = Array.from({ length: 60 }, (_, i) => `Dependent view v_${i} blocks DROP TABLE`).join('\n');
    vi.mocked(dbApi.executeDirectQuery).mockRejectedValueOnce(new Error(longErr));

    render(
      <DropTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId('drop-table-confirm-input'), {
      target: { value: 'users' },
    });
    fireEvent.click(screen.getByTestId('confirm-drop-table-btn'));

    const banner = await screen.findByTestId('drop-table-error-banner');
    const msgBox = screen.getByTestId('drop-table-error-banner-message');
    expect(banner).toBeInTheDocument();
    expect(msgBox.className).toContain('max-h-36');
    expect(msgBox.className).toContain('overflow-y-auto');
    expect(screen.getByTestId('confirm-drop-table-btn')).toBeInTheDocument();
  });

  it('shows read-only warning and disables submit when connection is read-only', () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-ro',
          name: 'RO PG',
          driver: 'postgres',
          host: 'localhost',
          port: 5432,
          database: 'app',
          user: 'ro',
          readOnly: true,
        },
      ],
    });

    render(
      <DropTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-ro"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    expect(screen.getByTestId('drop-table-readonly-warning')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('drop-table-confirm-input'), {
      target: { value: 'users' },
    });
    expect(screen.getByTestId('confirm-drop-table-btn')).toBeDisabled();
  });

  it('associates confirmation label with input via htmlFor/id', () => {
    render(
      <DropTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );

    const input = screen.getByLabelText(/Please type "users" to confirm/i);
    expect(input).toHaveAttribute('id', 'drop-table-confirm-input');
  });
});
