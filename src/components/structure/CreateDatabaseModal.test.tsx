import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CreateDatabaseModal } from './CreateDatabaseModal';
import { dbApi } from '../../api/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeDirectQuery: vi.fn(),
  },
}));

describe('CreateDatabaseModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders MySQL options and updates SQL preview live', () => {
    render(
      <CreateDatabaseModal
        isOpen={true}
        connectionId="conn-1"
        connectionName="GCP"
        driver="mysql"
        onClose={vi.fn()}
      />
    );

    const input = screen.getByTestId('new-database-name-input');
    fireEvent.change(input, { target: { value: 'shop_prod' } });

    expect(screen.getByTestId('create-database-sql-preview').textContent).toBe(
      'CREATE DATABASE IF NOT EXISTS `shop_prod` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;'
    );
  });

  it('submits CREATE DATABASE for PostgreSQL and calls onSuccess', async () => {
    vi.mocked(dbApi.executeDirectQuery).mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 5,
    });
    const onSuccess = vi.fn();
    const onClose = vi.fn();

    render(
      <CreateDatabaseModal
        isOpen={true}
        connectionId="conn-pg"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('new-database-name-input'), {
      target: { value: 'analytics' },
    });
    fireEvent.click(screen.getByTestId('confirm-create-database-btn'));

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-pg',
        'CREATE DATABASE "analytics" WITH ENCODING \'UTF8\';'
      );
      expect(onSuccess).toHaveBeenCalledWith('analytics');
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('displays error message when query fails', async () => {
    vi.mocked(dbApi.executeDirectQuery).mockRejectedValue(new Error('Access denied'));

    render(
      <CreateDatabaseModal
        isOpen={true}
        connectionId="conn-1"
        driver="mysql"
        onClose={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId('new-database-name-input'), {
      target: { value: 'test_db' },
    });
    fireEvent.click(screen.getByTestId('confirm-create-database-btn'));

    await waitFor(() => {
      expect(screen.getByText('Access denied')).toBeInTheDocument();
    });
  });
});
