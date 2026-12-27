import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DropDatabaseModal } from './DropDatabaseModal';
import { dbApi } from '../../api/db';
import { useTabStore } from '../../stores/tabStore';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeDirectQuery: vi.fn(),
  },
}));

describe('DropDatabaseModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTabStore.setState({ tabs: [], activeTabId: null });
  });

  it('requires exact database name confirmation before enabling drop button', async () => {
    vi.mocked(dbApi.executeDirectQuery).mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 4,
    });
    const onSuccess = vi.fn();
    const onClose = vi.fn();

    render(
      <DropDatabaseModal
        isOpen={true}
        databaseName="staging_db"
        connectionId="conn-1"
        driver="mysql"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const dropBtn = screen.getByTestId('confirm-drop-database-btn');
    expect(dropBtn).toBeDisabled();

    fireEvent.change(screen.getByTestId('drop-database-confirm-input'), {
      target: { value: 'staging_db' },
    });
    expect(dropBtn).not.toBeDisabled();

    fireEvent.click(dropBtn);

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-1',
        'DROP DATABASE IF EXISTS `staging_db`;'
      );
      expect(onSuccess).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('supports WITH (FORCE) option for PostgreSQL', async () => {
    vi.mocked(dbApi.executeDirectQuery).mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 4,
    });

    render(
      <DropDatabaseModal
        isOpen={true}
        databaseName="pg_old"
        connectionId="conn-pg"
        driver="postgres"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('drop-database-force-checkbox'));
    fireEvent.change(screen.getByTestId('drop-database-confirm-input'), {
      target: { value: 'pg_old' },
    });
    fireEvent.click(screen.getByTestId('confirm-drop-database-btn'));

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-pg',
        'DROP DATABASE IF EXISTS "pg_old" WITH (FORCE);'
      );
    });
  });
});
