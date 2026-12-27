import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  CreateViewModal,
  buildCreateViewSql,
  buildDropViewSql,
} from './CreateViewModal';
import { dbApi } from '../../api/db';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: string | { defaultValue?: string }) =>
      typeof opts === 'string' ? opts : opts?.defaultValue ?? _key,
  }),
}));

vi.mock('../../api/db', () => ({
  dbApi: {
    executeDirectQuery: vi.fn().mockResolvedValue({ columns: [], rows: [] }),
  },
}));

describe('CreateViewModal & SQL builders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds dialect-specific CREATE VIEW and DROP VIEW SQL', () => {
    expect(
      buildCreateViewSql({
        viewName: 'v_users',
        schemaName: 'public',
        driver: 'postgres',
        selectSql: 'SELECT id FROM users;',
        orReplace: true,
      })
    ).toBe('CREATE OR REPLACE VIEW "public"."v_users"\nAS\nSELECT id FROM users;');

    expect(
      buildCreateViewSql({
        viewName: 'mv_users',
        schemaName: 'public',
        driver: 'postgres',
        selectSql: 'SELECT id FROM users',
        materialized: true,
        ifNotExists: true,
      })
    ).toBe('CREATE MATERIALIZED VIEW IF NOT EXISTS "public"."mv_users"\nAS\nSELECT id FROM users;');

    expect(
      buildCreateViewSql({
        viewName: 'v_users',
        schemaName: 'dbo',
        driver: 'mssql',
        selectSql: 'SELECT id FROM users',
        orReplace: true,
      })
    ).toBe('CREATE OR ALTER VIEW [dbo].[v_users]\nAS\nSELECT id FROM users;');

    expect(
      buildCreateViewSql({
        viewName: 'v_users',
        schemaName: 'app_db',
        driver: 'mysql',
        selectSql: 'SELECT id FROM users',
        orReplace: true,
      })
    ).toBe('CREATE OR REPLACE VIEW `app_db`.`v_users`\nAS\nSELECT id FROM users;');

    expect(
      buildCreateViewSql({
        viewName: 'v_users',
        driver: 'sqlite',
        selectSql: 'SELECT id FROM users',
        ifNotExists: true,
      })
    ).toBe('CREATE VIEW IF NOT EXISTS "v_users"\nAS\nSELECT id FROM users;');

    expect(
      buildDropViewSql({
        viewName: 'mv_users',
        schemaName: 'public',
        driver: 'postgres',
        materialized: true,
        cascade: true,
      })
    ).toBe('DROP MATERIALIZED VIEW IF EXISTS "public"."mv_users" CASCADE;');
  });

  it('executes CREATE VIEW on submit and calls onSuccess', async () => {
    const onSuccess = vi.fn();
    const onClose = vi.fn();

    render(
      <CreateViewModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('create-view-name-input'), {
      target: { value: 'v_active' },
    });
    fireEvent.change(screen.getByTestId('create-view-select-input'), {
      target: { value: 'SELECT id FROM users WHERE active = true' },
    });
    fireEvent.click(screen.getByTestId('create-view-submit-btn'));

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-1',
        'CREATE VIEW "public"."v_active"\nAS\nSELECT id FROM users WHERE active = true;',
        undefined
      );
      expect(onSuccess).toHaveBeenCalledWith('v_active');
      expect(onClose).toHaveBeenCalled();
    });
  });
});
