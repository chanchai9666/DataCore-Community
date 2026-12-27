import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TruncateTableModal } from './TruncateTableModal';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';

vi.mock('../../api/db', () => ({
  dbApi: {
    openSession: vi.fn().mockResolvedValue(undefined),
    executeQuery: vi.fn().mockResolvedValue({ columns: [], rows: [], execution_time_ms: 5 }),
    executeDirectQuery: vi.fn().mockResolvedValue({ columns: [], rows: [], execution_time_ms: 5 }),
    closeSession: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('TruncateTableModal', () => {
  const onClose = vi.fn();
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-1',
          name: 'Local PG',
          driver: 'postgres',
          host: 'localhost',
          port: 5432,
          database: 'app',
          user: 'postgres',
          readOnly: false,
        },
      ],
    });
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <TruncateTableModal
        isOpen={false}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('requires exact table name confirmation before enabling Truncate button', () => {
    render(
      <TruncateTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const submitBtn = screen.getByTestId('confirm-truncate-table-btn');
    expect(submitBtn).toBeDisabled();

    const input = screen.getByTestId('truncate-table-confirm-input');
    fireEvent.change(input, { target: { value: 'user' } });
    expect(submitBtn).toBeDisabled();

    fireEvent.change(input, { target: { value: 'users' } });
    expect(submitBtn).not.toBeDisabled();
  });

  it('executes PostgreSQL TRUNCATE with RESTART IDENTITY and CASCADE', async () => {
    render(
      <TruncateTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByTestId('truncate-restart-identity-checkbox'));
    fireEvent.click(screen.getByTestId('truncate-cascade-checkbox'));

    expect(screen.getByTestId('truncate-table-sql-preview')).toHaveTextContent(
      'TRUNCATE TABLE "public"."users" RESTART IDENTITY CASCADE;'
    );

    fireEvent.change(screen.getByTestId('truncate-table-confirm-input'), {
      target: { value: 'users' },
    });
    fireEvent.click(screen.getByTestId('confirm-truncate-table-btn'));

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-1',
        'TRUNCATE TABLE "public"."users" RESTART IDENTITY CASCADE;'
      );
      expect(onSuccess).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('uses session and restores FOREIGN_KEY_CHECKS for MySQL when enabled', async () => {
    render(
      <TruncateTableModal
        isOpen={true}
        tableName="orders"
        schemaName="shop"
        connectionId="conn-1"
        driver="mysql"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByTestId('truncate-disable-fk-checkbox'));
    expect(screen.getByTestId('truncate-table-sql-preview')).toHaveTextContent(
      'SET FOREIGN_KEY_CHECKS = 0;'
    );
    expect(screen.getByTestId('truncate-table-sql-preview')).toHaveTextContent(
      'TRUNCATE TABLE `shop`.`orders`;'
    );
    expect(screen.getByTestId('truncate-table-sql-preview')).toHaveTextContent(
      'SET FOREIGN_KEY_CHECKS = 1;'
    );

    fireEvent.change(screen.getByTestId('truncate-table-confirm-input'), {
      target: { value: 'orders' },
    });
    fireEvent.click(screen.getByTestId('confirm-truncate-table-btn'));

    await waitFor(() => {
      expect(dbApi.openSession).toHaveBeenCalledWith('conn-1', expect.any(String));
      expect(dbApi.executeQuery).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        'SET FOREIGN_KEY_CHECKS = 0;'
      );
      expect(dbApi.executeQuery).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        'TRUNCATE TABLE `shop`.`orders`;'
      );
      expect(dbApi.executeQuery).toHaveBeenNthCalledWith(
        3,
        expect.any(String),
        'SET FOREIGN_KEY_CHECKS = 1;'
      );
      expect(dbApi.closeSession).toHaveBeenCalled();
      expect(onSuccess).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('uses DELETE FROM for SQLite and ignores missing sqlite_sequence table', async () => {
    (dbApi.executeQuery as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ columns: [], rows: [], execution_time_ms: 2 })
      .mockRejectedValueOnce(new Error('no such table: sqlite_sequence'));

    render(
      <TruncateTableModal
        isOpen={true}
        tableName="items"
        connectionId="conn-1"
        driver="sqlite"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByTestId('truncate-restart-identity-checkbox'));
    expect(screen.getByTestId('truncate-table-sql-preview')).toHaveTextContent(
      'DELETE FROM "items";'
    );
    expect(screen.getByTestId('truncate-table-sql-preview')).toHaveTextContent(
      'DELETE FROM "sqlite_sequence" WHERE "name" = \'items\';'
    );

    fireEvent.change(screen.getByTestId('truncate-table-confirm-input'), {
      target: { value: 'items' },
    });
    fireEvent.click(screen.getByTestId('confirm-truncate-table-btn'));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('blocks execution when connection is read-only', () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-1',
          name: 'Read Only PG',
          driver: 'postgres',
          host: 'localhost',
          port: 5432,
          database: 'app',
          user: 'postgres',
          readOnly: true,
        },
      ],
    });

    render(
      <TruncateTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    expect(screen.getByTestId('truncate-table-readonly-warning')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('truncate-table-confirm-input'), {
      target: { value: 'users' },
    });
    expect(screen.getByTestId('confirm-truncate-table-btn')).toBeDisabled();
  });

  it('associates confirmation label with input via htmlFor/id', () => {
    render(
      <TruncateTableModal
        isOpen={true}
        tableName="users"
        schemaName="public"
        connectionId="conn-1"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const input = screen.getByLabelText(/Please type "users" to confirm/i);
    expect(input).toHaveAttribute('id', 'truncate-table-confirm-input');
  });
});
