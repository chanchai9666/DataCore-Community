import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  openQueryTab,
  openTableTab,
  openTableListTab,
} from './tabHelpers';
import { useTabStore } from '../../stores/tabStore';
import { useConnectionStore } from '../../stores/connectionStore';
import type { ConnectionConfig } from '../../types/db';
import { dbApi } from '../../api/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    openSession: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('tabHelpers', () => {
  beforeEach(() => {
    useTabStore.setState({ tabs: [], activeTabId: null });
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-mysql-1',
          name: 'MySQL DB',
          driver: 'mysql',
          database: 'testdb',
        } as ConnectionConfig,
        {
          id: 'conn-pg-1',
          name: 'Postgres DB',
          driver: 'postgres',
          database: 'testdb',
        } as ConnectionConfig,
      ],
      activeConnectionId: null,
      loading: false,
      error: null,
    });
  });

  describe('openTableTab', () => {
    it('opens a table tab with type table and empty query content', () => {
      openTableTab({
        connectionId: 'conn-1',
        tableName: 'users',
        schemaName: 'public',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].type).toBe('table');
      expect(tabs[0].tableName).toBe('users');
      expect(tabs[0].schemaName).toBe('public');
      expect(tabs[0].queryContent).toBe('');
    });
  });

  describe('openQueryTab', () => {
    it('quotes MySQL identifiers with backticks when driver is explicitly passed', () => {
      openQueryTab({
        connectionId: 'conn-mysql-1',
        tableName: 'order_items',
        schemaName: 'store',
        driver: 'mysql',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].queryContent).toBe('SELECT * FROM `store`.`order_items` LIMIT 100;\n');
    });

    it('quotes MySQL identifiers with backticks when driver is resolved from store', () => {
      openQueryTab({
        connectionId: 'conn-mysql-1',
        tableName: 'customers',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].queryContent).toBe('SELECT * FROM `customers` LIMIT 100;\n');
    });

    it('quotes Postgres identifiers with double quotes when driver is postgres', () => {
      openQueryTab({
        connectionId: 'conn-pg-1',
        tableName: 'users',
        schemaName: 'public',
        driver: 'postgres',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].queryContent).toBe('SELECT * FROM "public"."users" LIMIT 100;\n');
    });

    it('quotes with double quotes for default/unspecified non-mysql drivers', () => {
      openQueryTab({
        connectionId: 'conn-other',
        tableName: 'logs',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].queryContent).toBe('SELECT * FROM "logs" LIMIT 100;\n');
    });

    it('creates an empty queryContent when tableName is not provided (blank query tab)', () => {
      openQueryTab({
        connectionId: 'conn-pg-1',
        connectionName: 'Postgres DB',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].queryContent).toBe('');
      expect(tabs[0].title).toBe('Query (Postgres DB)');
    });

    it('eagerly calls openSession to pre-warm backend connection', () => {
      openQueryTab({
        connectionId: 'conn-pg-1',
        tableName: 'users',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(dbApi.openSession).toHaveBeenCalledWith('conn-pg-1', tabs[0].id, 'testdb');
    });
  });

  describe('openTableListTab', () => {
    it('opens a table-list tab with schema name', () => {
      openTableListTab({
        connectionId: 'conn-pg-1',
        schemaName: 'public',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].id).toBe('tables:conn-pg-1:public');
      expect(tabs[0].type).toBe('table-list');
      expect(tabs[0].title).toBe('Tables (public)');
      expect(tabs[0].schemaName).toBe('public');
    });

    it('falls back to default schema when schemaName is undefined', () => {
      openTableListTab({
        connectionId: 'conn-sqlite-1',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].id).toBe('tables:conn-sqlite-1:default');
      expect(tabs[0].type).toBe('table-list');
      expect(tabs[0].title).toBe('Tables');
    });

    it('uses databaseName in tab title when schemaName is omitted', () => {
      openTableListTab({
        connectionId: 'conn-mysql-1',
        databaseName: 'POS',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0].id).toBe('tables:conn-mysql-1:POS:default');
      expect(tabs[0].title).toBe('Tables (POS)');
      expect(tabs[0].databaseName).toBe('POS');
    });

    it('focuses existing tab instead of creating duplicate', () => {
      openTableListTab({
        connectionId: 'conn-pg-1',
        schemaName: 'public',
      });
      openTableListTab({
        connectionId: 'conn-pg-1',
        schemaName: 'public',
      });

      const tabs = useTabStore.getState().tabs;
      expect(tabs).toHaveLength(1);
      expect(useTabStore.getState().activeTabId).toBe('tables:conn-pg-1:public');
    });
  });

  describe('MariaDB and MSSQL server-level quoting in openQueryTab', () => {
    it('quotes MariaDB identifiers with backticks', () => {
      openQueryTab({
        connectionId: 'conn-maria-1',
        schemaName: 'shop',
        tableName: 'orders',
        driver: 'mariadb',
      });
      const mariaTab = useTabStore.getState().tabs[0];
      expect(mariaTab.queryContent).toBe('SELECT * FROM `shop`.`orders` LIMIT 100;\n');
    });

    it('quotes MSSQL 3-part db.schema cleanly', () => {
      openQueryTab({
        connectionId: 'conn-mssql-1',
        schemaName: 'Sales.dbo',
        tableName: 'Orders',
        driver: 'mssql',
      });
      const mssqlTab = useTabStore.getState().tabs[0];
      expect(mssqlTab.queryContent).toBe('SELECT * FROM "Sales"."dbo"."Orders" LIMIT 100;\n');
    });

    it('inherits active databaseName from schemaStore when omitted in openQueryTab', async () => {
      const { useSchemaStore } = await import('../../stores/schemaStore');
      useSchemaStore.getState().setActiveDbContext('conn-maria-1', {
        databaseName: 'employees',
        source: 'explorer',
      });

      openQueryTab({
        connectionId: 'conn-maria-1',
        connectionName: 'GCP',
        driver: 'mariadb',
      });

      const tab = useTabStore.getState().tabs[0];
      expect(tab.databaseName).toBe('employees');
    });
  });
});
