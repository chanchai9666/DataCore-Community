import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CreateSchemaModal } from './CreateSchemaModal';
import { dbApi } from '../../api/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeDirectQuery: vi.fn(),
  },
}));

describe('CreateSchemaModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds CREATE SCHEMA with IF NOT EXISTS and authorization for PostgreSQL', async () => {
    vi.mocked(dbApi.executeDirectQuery).mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 4,
    });
    const onSuccess = vi.fn();
    const onClose = vi.fn();

    render(
      <CreateSchemaModal
        isOpen={true}
        connectionId="conn-pg"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('new-schema-name-input'), {
      target: { value: 'billing' },
    });
    fireEvent.change(screen.getByTestId('schema-authorization-input'), {
      target: { value: 'admin_role' },
    });

    expect(screen.getByTestId('create-schema-sql-preview').textContent).toBe(
      'CREATE SCHEMA IF NOT EXISTS "billing" AUTHORIZATION "admin_role";'
    );

    fireEvent.click(screen.getByTestId('confirm-create-schema-btn'));

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-pg',
        'CREATE SCHEMA IF NOT EXISTS "billing" AUTHORIZATION "admin_role";'
      );
      expect(onSuccess).toHaveBeenCalledWith('billing');
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('builds CREATE SCHEMA for MSSQL without postgres-only options', () => {
    render(
      <CreateSchemaModal
        isOpen={true}
        connectionId="conn-ms"
        driver="mssql"
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByTestId('create-schema-if-not-exists')).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId('new-schema-name-input'), {
      target: { value: 'Sales' },
    });
    expect(screen.getByTestId('create-schema-sql-preview').textContent).toBe(
      'CREATE SCHEMA [Sales];'
    );
  });
});
