import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useSchemaStore, fetchDatabaseSchemaMap } from './schemaStore';
import { dbApi } from '../api/db';

vi.mock('../api/db', () => ({
  dbApi: {
    executeMetadataQuery: vi.fn(),
    fetchDatabaseSchemaTree: vi.fn(),
  },
}));

describe('schemaStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSchemaStore.setState({
      schemas: {},
      namespaceSchemas: {},
      schemaTrees: {},
      databaseErrors: {},
      tableColumnsMap: {},
      isLoading: {},
    });
  });

  it('fetches schema map for sqlite correctly', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    // 1st query: tables
    mockExecute.mockResolvedValueOnce({
      columns: [{ name: 'name', data_type: 'text', nullable: false }],
      rows: [['users'], ['orders']],
      execution_time_ms: 5,
    });
    // 2nd query: columns
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'table_name', data_type: 'text', nullable: false },
        { name: 'column_name', data_type: 'text', nullable: false },
      ],
      rows: [
        ['users', 'id'],
        ['users', 'email'],
        ['orders', 'id'],
        ['orders', 'user_id'],
        ['orders', 'amount'],
      ],
      execution_time_ms: 10,
    });

    const schema = await fetchDatabaseSchemaMap('conn-sqlite', 'sqlite');
    expect(schema).toEqual({
      users: ['id', 'email'],
      orders: ['id', 'user_id', 'amount'],
    });
  });

  it('fetches schema map for postgres correctly', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    mockExecute.mockResolvedValueOnce({
      columns: [{ name: 'table_name', data_type: 'text', nullable: false }],
      rows: [['customers']],
      execution_time_ms: 5,
    });
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'table_name', data_type: 'text', nullable: false },
        { name: 'column_name', data_type: 'text', nullable: false },
      ],
      rows: [
        ['customers', 'customer_id'],
        ['customers', 'name'],
      ],
      execution_time_ms: 8,
    });

    const schema = await fetchDatabaseSchemaMap('conn-pg', 'postgres', 'public');
    expect(schema).toEqual({
      customers: ['customer_id', 'name'],
    });
  });

  it('fetches schema map for mssql using sys.tables/sys.columns with dbo default (P-09)', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    mockExecute.mockResolvedValueOnce({
      columns: [{ name: 'table_name', data_type: 'nvarchar', nullable: false }],
      rows: [['Invoices']],
      execution_time_ms: 4,
    });
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'table_name', data_type: 'nvarchar', nullable: false },
        { name: 'column_name', data_type: 'nvarchar', nullable: false },
      ],
      rows: [
        ['Invoices', 'InvoiceId'],
        ['Invoices', 'Amount'],
      ],
      execution_time_ms: 6,
    });

    const schema = await fetchDatabaseSchemaMap('conn-mssql', 'mssql');
    expect(schema).toEqual({
      Invoices: ['InvoiceId', 'Amount'],
    });
    expect(mockExecute.mock.calls[0][1]).toContain('sys.objects');
    expect(mockExecute.mock.calls[0][1]).toContain("'dbo'");
    expect(mockExecute.mock.calls[1][1]).toContain('sys.columns');
  });

  it('fetches schema map for duckdb using information_schema with main default (P-09)', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    mockExecute.mockResolvedValueOnce({
      columns: [{ name: 'table_name', data_type: 'varchar', nullable: false }],
      rows: [['events']],
      execution_time_ms: 3,
    });
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'table_name', data_type: 'varchar', nullable: false },
        { name: 'column_name', data_type: 'varchar', nullable: false },
      ],
      rows: [['events', 'event_id']],
      execution_time_ms: 4,
    });

    const schema = await fetchDatabaseSchemaMap('conn-duck', 'duckdb');
    expect(schema).toEqual({
      events: ['event_id'],
    });
    expect(mockExecute.mock.calls[0][1]).toContain("'main'");
    expect(mockExecute.mock.calls[1][1]).toContain("'main'");
  });

  it('supports store operations: setSchema, invalidateSchema, getSchema', () => {
    const store = useSchemaStore.getState();
    store.setSchema('conn-1', { products: ['id', 'title', 'price'] });

    expect(useSchemaStore.getState().getSchema('conn-1')).toEqual({
      products: ['id', 'title', 'price'],
    });

    store.invalidateSchema('conn-1');
    expect(useSchemaStore.getState().getSchema('conn-1')).toEqual({});
  });

  it('caches and invalidates namespaceSchemas via fetchNamespaceSchema', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    mockExecute.mockResolvedValueOnce({
      columns: [{ name: 'table_name', data_type: 'varchar', nullable: false }],
      rows: [['employees'], ['salaries']],
      execution_time_ms: 4,
    });
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'table_name', data_type: 'varchar', nullable: false },
        { name: 'column_name', data_type: 'varchar', nullable: false },
      ],
      rows: [
        ['employees', 'emp_no'],
        ['employees', 'first_name'],
        ['salaries', 'emp_no'],
        ['salaries', 'salary'],
      ],
      execution_time_ms: 5,
    });

    const store = useSchemaStore.getState();
    const first = await store.fetchNamespaceSchema('conn-my', 'mariadb', 'employees');
    expect(first).toEqual({
      employees: ['emp_no', 'first_name'],
      salaries: ['emp_no', 'salary'],
    });
    expect(useSchemaStore.getState().namespaceSchemas['conn-my']?.employees).toEqual(first);

    // Second call uses cache without calling executeMetadataQuery again
    const callsBefore = mockExecute.mock.calls.length;
    const second = await useSchemaStore.getState().fetchNamespaceSchema('conn-my', 'mariadb', 'employees');
    expect(second).toEqual(first);
    expect(mockExecute.mock.calls.length).toBe(callsBefore);

    useSchemaStore.getState().invalidateSchema('conn-my');
    expect(useSchemaStore.getState().namespaceSchemas['conn-my']).toBeUndefined();
  });

  it('prunes matching tableColumnsMap keys on invalidateSchema', () => {
    const store = useSchemaStore.getState();
    store.setTableColumns('conn-1:public:users', { loading: false, columns: [] });
    store.setTableColumns('conn-1:appdb:public:orders', { loading: false, columns: [] });
    store.setTableColumns('conn-10:public:users', { loading: false, columns: [] });
    store.setTableColumns('conn-2:public:items', { loading: false, columns: [] });

    store.invalidateSchema('conn-1');

    const remainingKeys = Object.keys(useSchemaStore.getState().tableColumnsMap).sort();
    expect(remainingKeys).toEqual(['conn-10:public:users', 'conn-2:public:items']);
  });

  it('extracts and caches rich columnMeta (dataType, isPrimaryKey, isNullable) and clears on invalidateSchema', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    mockExecute.mockResolvedValueOnce({
      columns: [{ name: 'name', data_type: 'text', nullable: false }],
      rows: [['users']],
      execution_time_ms: 2,
    });
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'table_name', data_type: 'text', nullable: false },
        { name: 'column_name', data_type: 'text', nullable: false },
        { name: 'data_type', data_type: 'text', nullable: false },
        { name: 'is_pk', data_type: 'integer', nullable: false },
        { name: 'not_null', data_type: 'integer', nullable: false },
      ],
      rows: [
        ['users', 'id', 'INTEGER', 1, 1],
        ['users', 'bio', 'TEXT', 0, 0],
      ],
      execution_time_ms: 3,
    });

    await useSchemaStore.getState().fetchSchema('conn-rich', 'sqlite');
    expect(useSchemaStore.getState().columnMeta['conn-rich']?.users).toEqual({
      id: { name: 'id', dataType: 'INTEGER', isPrimaryKey: true, isNullable: false },
      bio: { name: 'bio', dataType: 'TEXT', isPrimaryKey: false, isNullable: true },
    });

    useSchemaStore.getState().invalidateSchema('conn-rich');
    expect(useSchemaStore.getState().columnMeta['conn-rich']).toBeUndefined();
  });

  it('fetches, caches, and invalidates foreignKeys via fetchForeignKeys', async () => {
    const mockExecute = vi.mocked(dbApi.executeMetadataQuery);
    mockExecute.mockResolvedValueOnce({
      columns: [
        { name: 'from_table', data_type: 'text', nullable: false },
        { name: 'from_column', data_type: 'text', nullable: false },
        { name: 'to_table', data_type: 'text', nullable: false },
        { name: 'to_column', data_type: 'text', nullable: false },
      ],
      rows: [
        ['posts', 'author_ref', 'users', 'uid'],
        ['posts', 'author_ref', 'users', 'uid'], // duplicate should be deduped
      ],
      execution_time_ms: 2,
    });

    const fks = await useSchemaStore.getState().fetchForeignKeys('conn-fk', 'postgres', 'public');
    expect(fks).toEqual([
      { fromTable: 'posts', fromColumn: 'author_ref', toTable: 'users', toColumn: 'uid' },
    ]);

    const callsBefore = mockExecute.mock.calls.length;
    const cached = await useSchemaStore.getState().fetchForeignKeys('conn-fk', 'postgres', 'public');
    expect(cached).toEqual(fks);
    expect(mockExecute.mock.calls.length).toBe(callsBefore);

    useSchemaStore.getState().invalidateSchema('conn-fk');
    expect(useSchemaStore.getState().foreignKeys['conn-fk']).toBeUndefined();
  });

  it('records and clears databaseErrors when fetchDatabaseSchema fails or is invalidated', async () => {
    const mockFetchDb = vi.mocked(dbApi.fetchDatabaseSchemaTree);
    mockFetchDb.mockRejectedValueOnce(new Error('Permission denied'));

    useSchemaStore.getState().setSchemaTree('conn-db', [
      { name: 'analytics', node_type: 'database', children: [], metadata: { lazy: 'true' } },
    ]);

    const res = await useSchemaStore.getState().fetchDatabaseSchema('conn-db', 'analytics');
    expect(res).toEqual([]);
    expect(useSchemaStore.getState().databaseErrors['conn-db\0analytics']).toBe('Permission denied');

    // Retry succeeds -> clears error
    mockFetchDb.mockResolvedValueOnce([
      { name: 'events', node_type: 'table', schema: 'public', children: [] },
    ]);
    await useSchemaStore.getState().fetchDatabaseSchema('conn-db', 'analytics');
    expect(useSchemaStore.getState().databaseErrors['conn-db\0analytics']).toBeUndefined();

    // Error again -> cleared by invalidateSchema
    mockFetchDb.mockRejectedValueOnce(new Error('Timeout'));
    await useSchemaStore.getState().fetchDatabaseSchema('conn-db', 'analytics');
    expect(useSchemaStore.getState().databaseErrors['conn-db\0analytics']).toBe('Timeout');

    useSchemaStore.getState().invalidateSchema('conn-db');
    expect(useSchemaStore.getState().databaseErrors['conn-db\0analytics']).toBeUndefined();
  });
});
