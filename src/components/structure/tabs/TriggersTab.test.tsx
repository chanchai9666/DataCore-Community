import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  TriggersTab,
  buildCreateTriggerSql,
  isTriggerSupportedForDriver,
} from './TriggersTab';
import { dbApi } from '../../../api/db';

vi.mock('../../../api/db', () => ({
  dbApi: {
    executeQuery: vi.fn().mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 }),
  },
}));

describe('TriggersTab', () => {
  it('builds CREATE TRIGGER SQL and creates trigger on submit', async () => {
    const sql = buildCreateTriggerSql({
      triggerName: 'trg_users_ts',
      tableName: 'users',
      driver: 'sqlite',
      timing: 'AFTER',
      event: 'UPDATE',
      bodySql: 'SELECT 1',
    });
    expect(sql).toContain('CREATE TRIGGER "trg_users_ts"');
    expect(sql).toContain('AFTER UPDATE ON "users"');

    const pgSql = buildCreateTriggerSql({
      triggerName: 'trg_pg_audit',
      tableName: 'orders',
      schemaName: 'public',
      driver: 'postgres',
      timing: 'BEFORE',
      event: 'INSERT',
      bodySql: 'audit_fn()',
    });
    expect(pgSql).toBe(
      'CREATE TRIGGER "trg_pg_audit"\nBEFORE INSERT ON "public"."orders"\nFOR EACH ROW\nEXECUTE FUNCTION audit_fn();'
    );

    const mssqlSql = buildCreateTriggerSql({
      triggerName: 'trg_ms_audit',
      tableName: 'orders',
      schemaName: 'dbo',
      driver: 'mssql',
      timing: 'AFTER',
      event: 'UPDATE',
      bodySql: 'INSERT INTO audit_log DEFAULT VALUES',
    });
    expect(mssqlSql).toContain('CREATE TRIGGER [dbo].[trg_ms_audit]\nON [dbo].[orders]\nAFTER UPDATE\nAS\nBEGIN\n  SET NOCOUNT ON;');

    expect(isTriggerSupportedForDriver('duckdb')).toBe(false);
    expect(isTriggerSupportedForDriver('postgres')).toBe(true);

    const loadStructure = vi.fn().mockResolvedValue(undefined);
    const onCloseAddModal = vi.fn();

    render(
      <TriggersTab
        tabId="tab-1"
        tableName="users"
        driver="sqlite"
        isDark={false}
        triggers={[
          { name: 'trg_existing', sql: 'CREATE TRIGGER trg_existing AFTER INSERT ON users BEGIN SELECT 1; END' },
        ]}
        filterText=""
        loadStructure={loadStructure}
        showStatus={vi.fn()}
        isAddModalOpen={true}
        onCloseAddModal={onCloseAddModal}
        onOpenAddModal={vi.fn()}
      />
    );

    expect(screen.getByTestId('trigger-card-trg_existing')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('trigger-submit-btn'));

    await waitFor(() => {
      expect(dbApi.executeQuery).toHaveBeenCalled();
      expect(onCloseAddModal).toHaveBeenCalled();
    });
  });
});
