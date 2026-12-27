import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ObjectBrowser } from './ObjectBrowser';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTabStore } from '../../stores/tabStore';
import { useSchemaStore } from '../../stores/schemaStore';
import { dbApi } from '../../api/db';
import type { ConnectionConfig, SchemaNode } from '../../types/db';
import * as tauriDialog from '@tauri-apps/plugin-dialog';

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: vi.fn(),
}));

vi.mock('../../api/db', () => ({
  dbApi: {
    getConnections: vi.fn(),
    getSchemaTree: vi.fn(),
    fetchDatabaseSchemaTree: vi.fn(),
    getObjectDdl: vi.fn(),
    deleteConnection: vi.fn(),
    duplicateConnection: vi.fn(),
    openSession: vi.fn().mockResolvedValue(undefined),
    executeMetadataQuery: vi.fn(),
    executeQuery: vi.fn(),
  },
}));

describe('ObjectBrowser', () => {
  const mockConnection: ConnectionConfig = {
    id: 'conn-1',
    name: 'Production SQLite',
    driver: 'sqlite',
    database: '/path/to/db.sqlite',
  };

  const mockSchema: SchemaNode[] = [
    {
      name: 'main',
      node_type: 'database',
      children: [
        {
          name: 'users',
          node_type: 'table',
          schema: 'main',
        },
        {
          name: 'orders',
          node_type: 'table',
          schema: 'main',
        },
        {
          name: 'active_users',
          node_type: 'view',
          schema: 'main',
        },
      ],
    },
  ];

  const expandToTables = async () => {
    const connNode = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.doubleClick(connNode);
    const dbNode = await screen.findByTestId('tree-node-main');
    fireEvent.click(dbNode);
    const tablesFolder = await screen.findByTestId('tree-node-Tables (2)');
    fireEvent.click(tablesFolder);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [mockConnection],
      activeConnectionId: 'conn-1',
      connectedConnectionIds: [],
      loading: false,
      error: null,
    });
    useTabStore.setState({
      tabs: [],
      activeTabId: null,
    });
    useSchemaStore.setState({
      schemas: {},
      schemaTrees: {},
      activeContextByConnection: {},
      treeOpenState: {},
      tableColumnsMap: {},
      isLoading: {},
    });
    vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mockSchema);
  });

  it('renders connections and does not auto-expand tree structure initially', async () => {
    render(<ObjectBrowser />);

    // Connection name should be displayed
    expect(await screen.findByTestId('tree-node-Production SQLite')).toBeInTheDocument();

    // Tree structure should remain collapsed initially (not auto-expanded)
    expect(screen.queryByText('main')).not.toBeInTheDocument();
    expect(screen.queryByText('users')).not.toBeInTheDocument();

    // Single-clicking connection node selects it without connecting
    const connNode = screen.getByTestId('tree-node-Production SQLite');
    fireEvent.click(connNode);
    expect(screen.queryByText('main')).not.toBeInTheDocument();
    expect(dbApi.getSchemaTree).not.toHaveBeenCalled();

    // Double-clicking connection node triggers connection and expands database
    fireEvent.doubleClick(connNode);
    expect(await screen.findByText('main')).toBeInTheDocument();

    // Clicking database expands tables/views folders
    const dbNode = screen.getByTestId('tree-node-main');
    fireEvent.click(dbNode);
    expect(await screen.findByText('Tables (2)')).toBeInTheDocument();

    // Clicking Tables expands tables
    const tablesFolder = screen.getByTestId('tree-node-Tables (2)');
    fireEvent.click(tablesFolder);
    expect(await screen.findByText('users')).toBeInTheDocument();
    expect(screen.getByText('orders')).toBeInTheDocument();
  });

  it('opens a table tab when a table node is double-clicked', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const userTableNode = await screen.findByText('users');
    fireEvent.doubleClick(userTableNode);

    const tabs = useTabStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({
      connectionId: 'conn-1',
      type: 'table',
      title: 'users',
      tableName: 'users',
      schemaName: 'main',
      autoCommit: true,
      queryContent: '',
    });
    expect(tabs[0].id).toContain('table-');
  });

  it('opens a table structure tab when Edit Structure is clicked from context menu', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const userTableNode = await screen.findByText('users');
    fireEvent.contextMenu(userTableNode);

    const editStructureBtn = await screen.findByTestId('edit-structure-btn');
    expect(editStructureBtn).toBeInTheDocument();
    fireEvent.click(editStructureBtn);

    const tabs = useTabStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({
      connectionId: 'conn-1',
      type: 'table',
      title: 'users',
      tableName: 'users',
      schemaName: 'main',
      viewMode: 'structure',
    });
  });

  it('filters nodes based on search input and expands matching results', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const filterInput = screen.getByPlaceholderText(/search|filter/i);
    fireEvent.change(filterInput, { target: { value: 'orders' } });

    expect(await screen.findByText('orders')).toBeInTheDocument();
    expect(screen.queryByText('users')).not.toBeInTheDocument();
  });

  it('opens a query tab when new query action is triggered', async () => {
    render(<ObjectBrowser />);

    const connElement = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.contextMenu(connElement);

    const newQueryBtn = await screen.findByText(/new query/i);
    fireEvent.click(newQueryBtn);

    const tabs = useTabStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].type).toBe('query');
    expect(tabs[0].connectionId).toBe('conn-1');
  });

  it('refreshes schema when refresh action is triggered', async () => {
    render(<ObjectBrowser />);

    const connElement = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.contextMenu(connElement);

    const refreshBtn = await screen.findByText(/refresh/i);
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(dbApi.getSchemaTree).toHaveBeenCalledWith('conn-1');
    });
  });

  it('disconnects connection and stops auto-fetching schema when Disconnect is clicked, and reconnects on Connect', async () => {
    render(<ObjectBrowser />);

    const connElement = await screen.findByTestId('tree-node-Production SQLite');

    // Initially disconnected: context menu shows Connect button
    fireEvent.contextMenu(connElement);
    const initialConnectBtn = await screen.findByTestId('connect-connection-btn');
    expect(initialConnectBtn).toBeInTheDocument();

    // Connect to the database
    fireEvent.click(initialConnectBtn);
    await waitFor(() => {
      expect(dbApi.getSchemaTree).toHaveBeenCalledWith('conn-1');
    });

    // Right-click connection again: should now show Disconnect button
    fireEvent.contextMenu(connElement);
    const disconnectBtn = await screen.findByTestId('disconnect-connection-btn');
    expect(disconnectBtn).toBeInTheDocument();
    fireEvent.click(disconnectBtn);

    // Active connection should be cleared
    expect(useConnectionStore.getState().activeConnectionId).toBeNull();

    // Schema calls should not be triggered again automatically
    const initialCallCount = vi.mocked(dbApi.getSchemaTree).mock.calls.length;

    // Right-click connection again - should now show "Connect" button
    fireEvent.contextMenu(connElement);
    const connectBtn = await screen.findByTestId('connect-connection-btn');
    expect(connectBtn).toBeInTheDocument();

    // Click Connect to reconnect
    fireEvent.click(connectBtn);
    await waitFor(() => {
      expect(vi.mocked(dbApi.getSchemaTree).mock.calls.length).toBeGreaterThan(initialCallCount);
    });
  });

  it('opens a table tab via context menu on table node', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const tableNode = await screen.findByText('orders');
    fireEvent.contextMenu(tableNode);

    const openTableBtn = await screen.findByRole('button', { name: /open table/i });
    fireEvent.click(openTableBtn);

    const tabs = useTabStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].tableName).toBe('orders');
    expect(tabs[0].type).toBe('table');
  });

  it('toggles expand and collapse when clicking on expander arrow', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    await screen.findByText('users');
    const dbNode = screen.getByTestId('tree-node-main');
    const expander = dbNode.querySelector('span');
    expect(expander).not.toBeNull();

    // Click collapse
    if (expander) {
      fireEvent.click(expander);
    }
    await waitFor(() => {
      expect(screen.queryByText('users')).not.toBeInTheDocument();
    });

    // Click expand
    if (expander) {
      fireEvent.click(expander);
    }
    await waitFor(() => {
      expect(screen.getByText('users')).toBeInTheDocument();
    });
  });

  it('triggers onEditConnection when Edit Connection is clicked in connection context menu', async () => {
    const handleEdit = vi.fn();
    render(<ObjectBrowser onEditConnection={handleEdit} />);

    const connElement = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.contextMenu(connElement);

    const editBtn = await screen.findByRole('button', { name: /edit connection/i });
    fireEvent.click(editBtn);

    expect(handleEdit).toHaveBeenCalledTimes(1);
    expect(handleEdit).toHaveBeenCalledWith(mockConnection);
  });

  it('deletes connection when Delete Connection is clicked with confirmation', async () => {
    vi.mocked(tauriDialog.confirm).mockResolvedValue(true);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const deleteSpy = vi.fn().mockResolvedValue(undefined);
    vi.mocked(dbApi.deleteConnection).mockImplementation(deleteSpy);

    render(<ObjectBrowser />);

    const connElement = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.contextMenu(connElement);

    const deleteBtn = await screen.findByRole('button', { name: /delete connection/i });
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(useConnectionStore.getState().connections).toHaveLength(0);
    });
    confirmSpy.mockRestore();
  });

  it('displays error node with Edit and Retry options when schema fetch fails', async () => {
    const handleEdit = vi.fn();
    vi.mocked(dbApi.getSchemaTree).mockRejectedValueOnce(
      new Error('password authentication failed')
    );

    render(<ObjectBrowser onEditConnection={handleEdit} />);

    // Expand connection to view error node via double click
    const connNode = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.doubleClick(connNode);

    // Error message should be rendered in the tree
    const errorNode = await screen.findByText(/password authentication failed/i);
    expect(errorNode).toBeInTheDocument();

    // Clicking Edit in the error node invokes onEditConnection
    const editBtn = screen.getByRole('button', { name: /edit/i });
    fireEvent.click(editBtn);
    expect(handleEdit).toHaveBeenCalledWith(mockConnection);

    // Clicking Retry attempts schema fetch again
    vi.mocked(dbApi.getSchemaTree).mockResolvedValueOnce(mockSchema);
    const retryBtn = screen.getByTitle(/retry loading schema/i);
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(dbApi.getSchemaTree).toHaveBeenCalledTimes(2);
    });
  });

  it('groups tables and views into Tables and Views folders', async () => {
    render(<ObjectBrowser />);

    // Expand connection and database
    fireEvent.doubleClick(await screen.findByTestId('tree-node-Production SQLite'));
    fireEvent.click(await screen.findByTestId('tree-node-main'));

    // Folders with count badges should be displayed
    expect(await screen.findByText('Tables (2)')).toBeInTheDocument();
    expect(screen.getByText('Views (1)')).toBeInTheDocument();
  });

  it('pins public schema at top and groups system schemas into System Schemas folder for Postgres', async () => {
    const postgresSchema: SchemaNode[] = [
      {
        name: 'postgres',
        node_type: 'database',
        children: [
          {
            name: 'auth',
            node_type: 'schema',
            children: [{ name: 'users', node_type: 'table', schema: 'auth' }],
          },
          {
            name: 'public',
            node_type: 'schema',
            children: [{ name: 'products', node_type: 'table', schema: 'public' }],
          },
          {
            name: 'storage',
            node_type: 'schema',
            children: [{ name: 'buckets', node_type: 'table', schema: 'storage' }],
          },
        ],
      },
    ];

    vi.mocked(dbApi.getSchemaTree).mockResolvedValueOnce(postgresSchema);
    render(<ObjectBrowser />);

    // Expand connection and postgres db
    fireEvent.doubleClick(await screen.findByTestId('tree-node-Production SQLite'));
    fireEvent.click(await screen.findByTestId('tree-node-postgres'));

    // public schema should be rendered
    expect(await screen.findByText('public')).toBeInTheDocument();
    // System schemas should be grouped
    expect(screen.getByText('System Schemas (2)')).toBeInTheDocument();
  });

  it('opens RenameTableModal when Rename Table is clicked from table context menu', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const userTableNode = await screen.findByText('users');
    fireEvent.contextMenu(userTableNode);

    const renameTableBtn = await screen.findByTestId('ctx-rename-table');
    expect(renameTableBtn).toBeInTheDocument();
    fireEvent.click(renameTableBtn);

    expect(await screen.findByRole('heading', { name: /rename table/i })).toBeInTheDocument();
  });

  it('opens TableMaintenanceModal when Maintenance & Diagnostics is clicked from table context menu', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const userTableNode = await screen.findByText('users');
    fireEvent.contextMenu(userTableNode);

    const maintenanceBtn = await screen.findByTestId('ctx-maintenance-table');
    expect(maintenanceBtn).toBeInTheDocument();
    fireEvent.click(maintenanceBtn);

    expect(
      await screen.findByRole('heading', { name: /Table Maintenance & Diagnostics/i })
    ).toBeInTheDocument();
  });

  it('opens DropTableModal when Drop Table is clicked from table context menu', async () => {
    render(<ObjectBrowser />);
    await expandToTables();

    const userTableNode = await screen.findByText('users');
    fireEvent.contextMenu(userTableNode);

    const dropTableBtn = await screen.findByTestId('ctx-drop-table');
    expect(dropTableBtn).toBeInTheDocument();
    fireEvent.click(dropTableBtn);

    expect(await screen.findByRole('heading', { name: /drop table/i })).toBeInTheDocument();
  });

  it('opens CreateTableModal when New Table is clicked from database context menu', async () => {
    render(<ObjectBrowser />);

    // Expand connection to show database via double-click
    fireEvent.doubleClick(await screen.findByTestId('tree-node-Production SQLite'));

    const mainDbNode = await screen.findByText('main');
    fireEvent.contextMenu(mainDbNode);

    const newTableBtn = await screen.findByTestId('new-table-btn');
    expect(newTableBtn).toBeInTheDocument();
    fireEvent.click(newTableBtn);

    expect(await screen.findByRole('heading', { name: /create new table/i })).toBeInTheDocument();
  });

  describe('Database Connection Status Colors & Expander Arrow', () => {
    it('shows gray icon and arrow spacer (no chevron) when disconnected', async () => {
      render(<ObjectBrowser />);

      const connNode = await screen.findByTestId('tree-node-Production SQLite');
      const icon = connNode.querySelector('[data-testid="icon-connection"]');
      expect(icon).toBeInTheDocument();
      expect(icon).toHaveAttribute('data-status', 'disconnected');
      expect(icon?.getAttribute('class')).toContain('text-gray-400');

      // Expander arrow should NOT be visible when disconnected (arrow-spacer is shown instead)
      const arrowSpacer = connNode.querySelector('[data-testid="arrow-spacer"]');
      expect(arrowSpacer).toBeInTheDocument();
      expect(connNode.querySelector('[data-testid="chevron-right"]')).toBeNull();
      expect(connNode.querySelector('[data-testid="chevron-down"]')).toBeNull();
    });

    it('shows amber icon with pulse when connecting, with no chevron arrow', async () => {
      let resolveSchema: (value: SchemaNode[]) => void = () => {};
      const schemaPromise = new Promise<SchemaNode[]>((resolve) => {
        resolveSchema = resolve;
      });
      vi.mocked(dbApi.getSchemaTree).mockReturnValueOnce(schemaPromise);

      render(<ObjectBrowser />);

      const connNode = await screen.findByTestId('tree-node-Production SQLite');
      fireEvent.doubleClick(connNode); // Trigger connect via double-click

      await waitFor(() => {
        const freshNode = screen.getByTestId('tree-node-Production SQLite');
        const icon = freshNode.querySelector('[data-testid="icon-connection"]');
        expect(icon).toHaveAttribute('data-status', 'connecting');
        expect(icon?.getAttribute('class')).toContain('text-amber-500');
        expect(icon?.getAttribute('class')).toContain('animate-pulse');

        // Chevron should still NOT be shown while connecting
        expect(freshNode.querySelector('[data-testid="arrow-spacer"]')).toBeInTheDocument();
        expect(freshNode.querySelector('[data-testid="chevron-right"]')).toBeNull();
        expect(freshNode.querySelector('[data-testid="chevron-down"]')).toBeNull();
      });

      // Resolve schema
      resolveSchema(mockSchema);
      await waitFor(() => {
        const freshNode = screen.getByTestId('tree-node-Production SQLite');
        const icon = freshNode.querySelector('[data-testid="icon-connection"]');
        expect(icon).toHaveAttribute('data-status', 'connected');
      });
    });

    it('shows green icon and chevron arrow when connected', async () => {
      vi.mocked(dbApi.getSchemaTree).mockResolvedValueOnce(mockSchema);
      render(<ObjectBrowser />);

      const connNode = await screen.findByTestId('tree-node-Production SQLite');
      fireEvent.doubleClick(connNode); // Connect via double-click

      await waitFor(() => {
        const freshNode = screen.getByTestId('tree-node-Production SQLite');
        const icon = freshNode.querySelector('[data-testid="icon-connection"]');
        expect(icon).toHaveAttribute('data-status', 'connected');
        expect(icon?.getAttribute('class')).toContain('text-emerald-500');

        // Chevron arrow should now be shown because connection is connected
        const chevron = freshNode.querySelector('[data-testid="chevron-down"], [data-testid="chevron-right"]');
        expect(chevron).toBeInTheDocument();
        expect(freshNode.querySelector('[data-testid="arrow-spacer"]')).toBeNull();
      });
    });

    it('shows red icon and error status with no chevron arrow when connection fails', async () => {
      vi.mocked(dbApi.getSchemaTree).mockRejectedValueOnce(new Error('Connection refused'));
      render(<ObjectBrowser />);

      const connNode = await screen.findByTestId('tree-node-Production SQLite');
      fireEvent.doubleClick(connNode); // Trigger connect which fails

      await waitFor(() => {
        const freshNode = screen.getByTestId('tree-node-Production SQLite');
        const icon = freshNode.querySelector('[data-testid="icon-connection"]');
        expect(icon).toHaveAttribute('data-status', 'error');
        expect(icon?.getAttribute('class')).toContain('text-red-500');

        // Chevron arrow should NOT be shown on error
        expect(freshNode.querySelector('[data-testid="arrow-spacer"]')).toBeInTheDocument();
        expect(freshNode.querySelector('[data-testid="chevron-right"]')).toBeNull();
        expect(freshNode.querySelector('[data-testid="chevron-down"]')).toBeNull();
      });
    });
  });

  describe('Deep Tree Table Columns', () => {
    it('lazy-loads and displays columns when clicking expand arrow on a table node', async () => {
      vi.mocked(dbApi.executeMetadataQuery).mockResolvedValueOnce({
        columns: [
          { name: 'cid', data_type: 'INTEGER', nullable: false },
          { name: 'name', data_type: 'TEXT', nullable: false },
          { name: 'type', data_type: 'TEXT', nullable: false },
          { name: 'notnull', data_type: 'INTEGER', nullable: false },
          { name: 'dflt_value', data_type: 'TEXT', nullable: true },
          { name: 'pk', data_type: 'INTEGER', nullable: false },
        ],
        rows: [
          [{ Integer: 0 }, { Text: 'id' }, { Text: 'INTEGER' }, { Integer: 1 }, null, { Integer: 1 }],
          [{ Integer: 1 }, { Text: 'email' }, { Text: 'TEXT' }, { Integer: 0 }, null, { Integer: 0 }],
        ],
        execution_time_ms: 2,
      });

      render(<ObjectBrowser />);
      await expandToTables();

      const usersTable = await screen.findByTestId('tree-node-users');
      expect(usersTable).toBeInTheDocument();

      // Table has chevron arrow for columns
      const tableChevron = usersTable.querySelector('[data-testid="chevron-right"]');
      expect(tableChevron).toBeInTheDocument();

      // Click arrow to expand columns
      fireEvent.click(tableChevron!);

      await waitFor(() => {
        expect(screen.getByTestId('tree-node-id')).toBeInTheDocument();
        expect(screen.getByTestId('tree-node-email')).toBeInTheDocument();
      });

      // Check PK badge and column data types
      const idNode = screen.getByTestId('tree-node-id');
      expect(idNode.querySelector('[data-testid="badge-pk"]')).toBeInTheDocument();
      expect(idNode.querySelector('[data-testid="column-datatype"]')?.textContent).toBe('INTEGER');

      // Check draggable
      expect(idNode).toHaveAttribute('draggable', 'true');
    });

    it('inserts column name into active query tab when double-clicked', async () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab-q1',
            connectionId: 'conn-1',
            type: 'query',
            title: 'Query 1',
            autoCommit: true,
            queryContent: 'SELECT',
          },
        ],
        activeTabId: 'tab-q1',
      });

      vi.mocked(dbApi.executeMetadataQuery).mockResolvedValueOnce({
        columns: [
          { name: 'cid', data_type: 'INTEGER', nullable: false },
          { name: 'name', data_type: 'TEXT', nullable: false },
          { name: 'type', data_type: 'TEXT', nullable: false },
          { name: 'notnull', data_type: 'INTEGER', nullable: false },
          { name: 'dflt_value', data_type: 'TEXT', nullable: true },
          { name: 'pk', data_type: 'INTEGER', nullable: false },
        ],
        rows: [
          [{ Integer: 0 }, { Text: 'user_id' }, { Text: 'INTEGER' }, { Integer: 1 }, null, { Integer: 1 }],
        ],
        execution_time_ms: 2,
      });

      render(<ObjectBrowser />);
      await expandToTables();

      const usersTable = await screen.findByTestId('tree-node-users');
      const tableChevron = usersTable.querySelector('[data-testid="chevron-right"]');
      fireEvent.click(tableChevron!);

      const colNode = await screen.findByTestId('tree-node-user_id');
      fireEvent.doubleClick(colNode);

      expect(useTabStore.getState().tabs[0].queryContent).toBe('SELECT user_id');
    });

    it('actively highlights the table node corresponding to the active tab', async () => {
      render(<ObjectBrowser />);
      await expandToTables();

      act(() => {
        useTabStore.setState({
          tabs: [
            {
              id: 'tab-users',
              connectionId: 'conn-1',
              type: 'table',
              title: 'users',
              tableName: 'users',
              autoCommit: true,
              queryContent: '',
            },
          ],
          activeTabId: 'tab-users',
        });
      });

      const usersTable = await screen.findByTestId('tree-node-users');
      expect(usersTable).toHaveAttribute('data-active-table', 'true');
      expect(usersTable.className).toContain('ring-blue-500');
    });

    it('renders sticky breadcrumb bar when an active table tab is present and supports locating node', async () => {
      act(() => {
        useTabStore.setState({
          tabs: [
            {
              id: 'tab-users',
              connectionId: 'conn-1',
              type: 'table',
              title: 'users',
              tableName: 'users',
              schemaName: 'main',
              autoCommit: true,
              queryContent: '',
            },
          ],
          activeTabId: 'tab-users',
        });
      });

      render(<ObjectBrowser />);
      expect(await screen.findByTestId('explorer-breadcrumb')).toBeInTheDocument();
      expect(screen.getByTestId('breadcrumb-connection')).toHaveTextContent('Production SQLite');
      expect(screen.getByTestId('breadcrumb-table')).toHaveTextContent('users');

      const locateBtn = screen.getByTestId('breadcrumb-locate-btn');
      expect(locateBtn).toBeInTheDocument();
      fireEvent.click(locateBtn);
    });

    it('dismisses context menu when clicking on another node or outside', async () => {
      render(<ObjectBrowser />);
      await expandToTables();

      const userTableNode = await screen.findByText('users');
      fireEvent.contextMenu(userTableNode);

      // Context menu should appear
      const menu = await screen.findByTestId('object-browser-context-menu');
      expect(menu).toBeInTheDocument();
      expect(screen.getByTestId('edit-structure-btn')).toBeInTheDocument();

      // Click on another table or node in the tree
      const ordersTableNode = screen.getByText('orders');
      // Simulate left click (mousedown then click)
      fireEvent.mouseDown(ordersTableNode);
      fireEvent.click(ordersTableNode);

      // Context menu should be dismissed immediately
      await waitFor(() => {
        expect(screen.queryByTestId('object-browser-context-menu')).not.toBeInTheDocument();
      });
    });

    it('dismisses context menu when pressing Escape key', async () => {
      render(<ObjectBrowser />);
      await expandToTables();

      const userTableNode = await screen.findByText('users');
      fireEvent.contextMenu(userTableNode);

      expect(await screen.findByTestId('object-browser-context-menu')).toBeInTheDocument();

      // Press Escape
      fireEvent.keyDown(window, { key: 'Escape' });

      await waitFor(() => {
        expect(screen.queryByTestId('object-browser-context-menu')).not.toBeInTheDocument();
      });
    });

    it('copies column name and copy column name with data type from context menu', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

      vi.mocked(dbApi.executeMetadataQuery).mockResolvedValue({
        columns: [
          { name: 'cid', data_type: 'integer', nullable: false },
          { name: 'name', data_type: 'text', nullable: false },
          { name: 'type', data_type: 'text', nullable: true },
          { name: 'notnull', data_type: 'integer', nullable: false },
          { name: 'dflt_value', data_type: 'text', nullable: true },
          { name: 'pk', data_type: 'integer', nullable: false },
        ],
        rows: [
          [0, 'id', 'INTEGER', '1', null, '1'],
          [1, 'email', 'VARCHAR', '0', null, '0'],
        ],
        execution_time_ms: 1,
      });

      render(<ObjectBrowser />);
      await expandToTables();

      // Expand columns of users table
      const userNode = await screen.findByTestId('tree-node-users');
      const toggleColsBtn = within(userNode).getByTestId('btn-toggle-columns');
      fireEvent.click(toggleColsBtn);

      // Column id should appear
      const idCol = await screen.findByText('id');
      fireEvent.contextMenu(idCol);

      // Context menu buttons should be present
      const copyNameBtn = await screen.findByTestId('copy-column-name-btn');
      expect(copyNameBtn).toBeInTheDocument();
      expect(copyNameBtn).toHaveTextContent('Copy Column Name');

      const copyTypeBtn = await screen.findByTestId('copy-column-name-type-btn');
      expect(copyTypeBtn).toBeInTheDocument();
      expect(copyTypeBtn).toHaveTextContent('Copy Name and Type');

      // Click Copy Column Name
      fireEvent.click(copyNameBtn);
      expect(writeTextMock).toHaveBeenCalledWith('id');

      // Now right click on email and test Copy Name and Type
      const emailCol = await screen.findByText('email');
      fireEvent.contextMenu(emailCol);

      const copyTypeBtn2 = await screen.findByTestId('copy-column-name-type-btn');
      fireEvent.click(copyTypeBtn2);
      expect(writeTextMock).toHaveBeenCalledWith('email VARCHAR');
    });

    it('copies selected column name on Cmd+C or Ctrl+C shortcut', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

      vi.mocked(dbApi.executeMetadataQuery).mockResolvedValue({
        columns: [
          { name: 'cid', data_type: 'integer', nullable: false },
          { name: 'name', data_type: 'text', nullable: false },
          { name: 'type', data_type: 'text', nullable: true },
          { name: 'notnull', data_type: 'integer', nullable: false },
          { name: 'dflt_value', data_type: 'text', nullable: true },
          { name: 'pk', data_type: 'integer', nullable: false },
        ],
        rows: [
          [0, 'email', 'VARCHAR', '0', null, '0'],
        ],
        execution_time_ms: 1,
      });

      render(<ObjectBrowser />);
      await expandToTables();

      // Expand columns of users table
      const userNode = await screen.findByTestId('tree-node-users');
      const toggleColsBtn = within(userNode).getByTestId('btn-toggle-columns');
      fireEvent.click(toggleColsBtn);

      // Click to select email column
      const emailCol = await screen.findByText('email');
      fireEvent.click(emailCol);

      // Press Cmd+C
      fireEvent.keyDown(window, { key: 'c', metaKey: true });
      expect(writeTextMock).toHaveBeenCalledWith('email');
    });
  });

  describe('Deep Object Browser Tree & DDL', () => {
    it('renders triggers and functions folders and opens DDL in query tab when clicking View DDL', async () => {
      vi.mocked(dbApi.getSchemaTree).mockResolvedValueOnce([
        {
          name: 'test_db',
          node_type: 'database',
          children: [
            { name: 'orders', node_type: 'table' },
            { name: 'update_timestamp', node_type: 'function' },
            { name: 'trg_order_audit', node_type: 'trigger' },
            { name: 'order_id_seq', node_type: 'sequence' },
          ],
        },
      ]);

      vi.mocked(dbApi.getObjectDdl).mockResolvedValueOnce(
        'CREATE TRIGGER trg_order_audit AFTER INSERT ON orders BEGIN SELECT 1; END;'
      );

      render(<ObjectBrowser />);

      // Double-click connection to connect & load tree
      const connNode = await screen.findByTestId('tree-node-Production SQLite');
      fireEvent.doubleClick(connNode);

      // Expand database node
      const dbNode = await screen.findByTestId('tree-node-test_db');
      fireEvent.click(dbNode);

      // Verify folders appear
      const trgFolder = await screen.findByTestId('tree-node-Triggers (1)');
      expect(trgFolder).toBeInTheDocument();

      const fnFolder = await screen.findByTestId('tree-node-Functions & Procedures (1)');
      expect(fnFolder).toBeInTheDocument();

      const seqFolder = await screen.findByTestId('tree-node-Sequences (1)');
      expect(seqFolder).toBeInTheDocument();

      // Expand Triggers folder
      fireEvent.click(trgFolder);
      const trgNode = await screen.findByTestId('tree-node-trg_order_audit');
      expect(trgNode).toBeInTheDocument();

      // Right-click on trigger node
      fireEvent.contextMenu(trgNode);

      // Click "View DDL / Source"
      const viewDdlBtn = await screen.findByTestId('view-object-ddl-btn');
      expect(viewDdlBtn).toBeInTheDocument();
      fireEvent.click(viewDdlBtn);

      await waitFor(() => {
        expect(dbApi.getObjectDdl).toHaveBeenCalledWith('conn-1', undefined, 'trg_order_audit', 'trigger', 'test_db');
        const tabs = useTabStore.getState().tabs;
        expect(tabs.some((t) => t.type === 'query' && t.queryContent?.includes('CREATE TRIGGER trg_order_audit'))).toBe(true);
      });
    });

    it('renders context menu with overflow-visible for submenus and copies table name from header button', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

      render(<ObjectBrowser />);
      await expandToTables();

      const userTableNode = await screen.findByText('users');
      fireEvent.contextMenu(userTableNode, { clientX: 100, clientY: 700 });

      const menu = await screen.findByTestId('object-browser-context-menu');
      expect(menu).toBeInTheDocument();
      expect(menu).toHaveClass('overflow-visible');

      const copyHeaderBtn = screen.getByTestId('copy-table-name-header-btn');
      fireEvent.click(copyHeaderBtn);
      expect(writeTextMock).toHaveBeenCalledWith('users');
    });

    it('supports Stored Procedure context menu (New, Execute, Edit, Drop)', async () => {
      useConnectionStore.setState({
        connections: [
          {
            id: 'conn-1',
            name: 'Local PG',
            driver: 'postgres',
            database: 'test_db',
          },
        ],
      });
      vi.mocked(dbApi.getObjectDdl).mockResolvedValueOnce(
        'CREATE PROCEDURE public.sp_get_emp(IN p_id integer) LANGUAGE plpgsql AS $$ BEGIN END; $$'
      );
      vi.mocked(dbApi.getSchemaTree).mockResolvedValueOnce([
        {
          name: 'test_db',
          node_type: 'database',
          children: [
            {
              name: 'sp_get_emp',
              node_type: 'procedure',
              schema: 'public',
              children: [],
            },
          ],
        },
      ]);

      render(<ObjectBrowser />);
      const connNode = await screen.findByTestId('tree-node-Local PG');
      fireEvent.doubleClick(connNode);

      const dbNode = await screen.findByTestId('tree-node-test_db');
      fireEvent.click(dbNode);

      const fnFolder = await screen.findByTestId('tree-node-Functions & Procedures (1)');
      fireEvent.click(fnFolder);

      const procNode = await screen.findByTestId('tree-node-sp_get_emp');
      fireEvent.contextMenu(procNode);

      expect(await screen.findByTestId('execute-procedure-btn')).toBeInTheDocument();
      expect(screen.getByTestId('drop-procedure-btn')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('edit-procedure-btn'));
      await waitFor(() => {
        const tabs = useTabStore.getState().tabs;
        expect(
          tabs.some(
            (t) =>
              t.type === 'query' &&
              t.title === 'Edit sp_get_emp' &&
              t.queryContent?.includes('CREATE OR REPLACE PROCEDURE')
          )
        ).toBe(true);
      });

      fireEvent.contextMenu(fnFolder);
      const newProcBtn = await screen.findByTestId('new-procedure-btn');
      expect(newProcBtn).toBeInTheDocument();
      fireEvent.click(newProcBtn);

      await waitFor(() => {
        const tabs = useTabStore.getState().tabs;
        expect(
          tabs.some(
            (t) =>
              t.type === 'query' &&
              t.title === 'New Procedure' &&
              t.queryContent?.includes('CREATE OR REPLACE PROCEDURE')
          )
        ).toBe(true);
      });
    });
  });

  describe('Refresh All (Issue #196)', () => {
    const secondConnection: ConnectionConfig = {
      id: 'conn-2',
      name: 'Disconnected Postgres',
      driver: 'postgres',
      host: 'localhost',
      port: 5432,
      database: 'pos_v1',
    };

    it('only refreshes schemas for already-connected databases and does not connect disconnected ones', async () => {
      vi.mocked(dbApi.getConnections).mockResolvedValue([mockConnection, secondConnection]);
      vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mockSchema);

      useConnectionStore.setState({
        connections: [mockConnection, secondConnection],
        connectedConnectionIds: ['conn-1'],
        activeConnectionId: 'conn-1',
      });

      render(<ObjectBrowser />);

      // Wait for initial auto-fetch of already-connected conn-1 to settle
      await waitFor(() => {
        expect(dbApi.getSchemaTree).toHaveBeenCalledWith('conn-1');
      });
      vi.mocked(dbApi.getSchemaTree).mockClear();
      vi.mocked(dbApi.getConnections).mockClear();

      const refreshAllBtn = screen.getByTestId('sidebar-refresh-all-btn');
      fireEvent.click(refreshAllBtn);

      await waitFor(() => {
        expect(dbApi.getConnections).toHaveBeenCalledTimes(1);
        expect(dbApi.getSchemaTree).toHaveBeenCalledTimes(1);
        expect(dbApi.getSchemaTree).toHaveBeenCalledWith('conn-1');
      });
      expect(dbApi.getSchemaTree).not.toHaveBeenCalledWith('conn-2');
      expect(useConnectionStore.getState().connectedConnectionIds).toEqual(['conn-1']);
    });

    it('reloads connection list without calling getSchemaTree when no databases are connected', async () => {
      vi.mocked(dbApi.getConnections).mockResolvedValue([mockConnection, secondConnection]);
      vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mockSchema);

      useConnectionStore.setState({
        connections: [mockConnection, secondConnection],
        connectedConnectionIds: [],
        activeConnectionId: null,
      });

      render(<ObjectBrowser />);

      const refreshAllBtn = screen.getByTestId('sidebar-refresh-all-btn');
      fireEvent.click(refreshAllBtn);

      await waitFor(() => {
        expect(dbApi.getConnections).toHaveBeenCalledTimes(1);
      });
      expect(dbApi.getSchemaTree).not.toHaveBeenCalled();
      expect(useConnectionStore.getState().connectedConnectionIds).toEqual([]);
    });
  });

  describe('Database & Schema Management Context Menus', () => {
    it('shows New Database... on MySQL connection and hides it on SQLite connection', async () => {
      const mysqlConn: ConnectionConfig = {
        id: 'conn-mysql',
        name: 'GCP',
        driver: 'mysql',
        database: '',
      };

      useConnectionStore.setState({
        connections: [mockConnection, mysqlConn],
        connectedConnectionIds: [],
        activeConnectionId: null,
      });

      render(<ObjectBrowser />);

      // SQLite connection should NOT show New Database...
      const sqliteNode = await screen.findByTestId('tree-node-Production SQLite');
      fireEvent.contextMenu(sqliteNode);
      expect(screen.queryByTestId('new-database-btn')).not.toBeInTheDocument();

      // MySQL connection SHOULD show New Database... and open CreateDatabaseModal
      const mysqlNode = await screen.findByTestId('tree-node-GCP');
      fireEvent.contextMenu(mysqlNode);
      const newDbBtn = screen.getByTestId('new-database-btn');
      fireEvent.click(newDbBtn);

      expect(await screen.findByTestId('new-database-name-input')).toBeInTheDocument();
    });

    it('hides Drop Database... for system databases and shows it for user databases', async () => {
      const mysqlConn: ConnectionConfig = {
        id: 'conn-mysql',
        name: 'GCP',
        driver: 'mysql',
        database: '',
      };
      const mysqlSchema: SchemaNode[] = [
        { name: 'information_schema', node_type: 'database', children: [] },
        { name: 'app_db', node_type: 'database', children: [] },
      ];
      vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mysqlSchema);

      useConnectionStore.setState({
        connections: [mysqlConn],
        connectedConnectionIds: ['conn-mysql'],
        activeConnectionId: 'conn-mysql',
      });

      render(<ObjectBrowser />);

      const sysDbNode = await screen.findByTestId('tree-node-information_schema');
      fireEvent.contextMenu(sysDbNode);
      expect(screen.queryByTestId('drop-database-btn')).not.toBeInTheDocument();

      const userDbNode = await screen.findByTestId('tree-node-app_db');
      fireEvent.contextMenu(userDbNode);
      const dropBtn = screen.getByTestId('drop-database-btn');
      fireEvent.click(dropBtn);

      expect(await screen.findByTestId('drop-database-confirm-input')).toBeInTheDocument();
    });

    it('shows New Schema... on PostgreSQL database node', async () => {
      const pgConn: ConnectionConfig = {
        id: 'conn-pg',
        name: 'Local PG',
        driver: 'postgres',
        database: 'analytics',
      };
      const pgSchema: SchemaNode[] = [
        {
          name: 'analytics',
          node_type: 'database',
          children: [{ name: 'public', node_type: 'schema', schema: 'public', children: [] }],
        },
      ];
      vi.mocked(dbApi.getSchemaTree).mockResolvedValue(pgSchema);

      useConnectionStore.setState({
        connections: [pgConn],
        connectedConnectionIds: ['conn-pg'],
        activeConnectionId: 'conn-pg',
      });

      render(<ObjectBrowser />);

      const dbNode = await screen.findByTestId('tree-node-analytics');
      fireEvent.contextMenu(dbNode);
      const newSchemaBtn = screen.getByTestId('new-schema-btn');
      fireEvent.click(newSchemaBtn);

      expect(await screen.findByTestId('new-schema-name-input')).toBeInTheDocument();
    });

    it('does not re-scroll to the active tab table when another connection connects and updates treeData', async () => {
      const gcpConn: ConnectionConfig = {
        id: 'conn-gcp',
        name: 'GCP',
        driver: 'mariadb',
        database: 'POS',
      };
      const posV1Conn: ConnectionConfig = {
        id: 'conn-pos-v1',
        name: 'POS V1',
        driver: 'postgres',
        database: 'postgres',
      };

      const scrollProto = HTMLElement.prototype.scrollIntoView;
      const scrollSpy = vi.fn();
      HTMLElement.prototype.scrollIntoView = scrollSpy;

      try {
        useConnectionStore.setState({
          connections: [posV1Conn, gcpConn],
          connectedConnectionIds: ['conn-gcp'],
          activeConnectionId: 'conn-gcp',
        });
        useSchemaStore.setState({
          schemaTrees: {
            'conn-gcp': [
              {
                name: 'POS',
                node_type: 'database',
                children: [
                  {
                    name: 'stock_movements',
                    node_type: 'table',
                    schema: 'POS',
                    children: [],
                  },
                ],
              },
            ],
          },
        });
        useTabStore.setState({
          tabs: [
            {
              id: 'tab-stock',
              connectionId: 'conn-gcp',
              type: 'table',
              title: 'stock_movements',
              tableName: 'stock_movements',
              schemaName: 'POS',
              autoCommit: true,
              queryContent: '',
            },
          ],
          activeTabId: 'tab-stock',
        });

        render(<ObjectBrowser />);
        await screen.findByTestId('tree-node-stock_movements');
        scrollSpy.mockClear();

        // Simulate POS V1 connecting & updating treeData
        act(() => {
          useConnectionStore.setState({
            connectedConnectionIds: ['conn-gcp', 'conn-pos-v1'],
          });
          useSchemaStore.setState((prev) => ({
            schemaTrees: {
              ...prev.schemaTrees,
              'conn-pos-v1': [
                {
                  name: 'postgres',
                  node_type: 'database',
                  children: [],
                },
              ],
            },
          }));
        });

        expect(scrollSpy).not.toHaveBeenCalled();
      } finally {
        HTMLElement.prototype.scrollIntoView = scrollProto;
      }
    });
  });

  it('duplicates connection and opens edit dialog when Duplicate Connection is clicked', async () => {
    const duplicatedConn: ConnectionConfig = {
      ...mockConnection,
      id: 'conn-copy-1',
      name: 'Production SQLite (Copy)',
    };
    vi.mocked(dbApi.duplicateConnection).mockResolvedValueOnce(duplicatedConn);
    const handleEdit = vi.fn();

    render(<ObjectBrowser onEditConnection={handleEdit} />);

    const connElement = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.contextMenu(connElement);

    const dupBtn = await screen.findByTestId('duplicate-connection-btn');
    fireEvent.click(dupBtn);

    await waitFor(() => {
      expect(dbApi.duplicateConnection).toHaveBeenCalledWith('conn-1', undefined);
      expect(useConnectionStore.getState().connections).toHaveLength(2);
      expect(handleEdit).toHaveBeenCalledWith(duplicatedConn);
    });
  });

  it('lazily fetches PostgreSQL database schema tree when expanding a lazy database node', async () => {
    const pgConn: ConnectionConfig = {
      id: 'conn-pg',
      name: 'POS V2',
      driver: 'postgres',
      database: 'postgres',
      host: 'localhost',
      port: 5432,
      user: 'postgres',
    };
    const initialTree: SchemaNode[] = [
      {
        name: 'postgres',
        node_type: 'database',
        children: [{ name: 'public', node_type: 'schema', children: [] }],
      },
      {
        name: 'employees',
        node_type: 'database',
        metadata: { lazy: 'true' },
        children: [],
      },
    ];
    const employeesChildren: SchemaNode[] = [
      {
        name: 'public',
        node_type: 'schema',
        children: [
          {
            name: 'employees',
            node_type: 'table',
            schema: 'public',
            children: [],
          },
        ],
      },
    ];

    useConnectionStore.setState({
      connections: [pgConn],
      connectedConnectionIds: ['conn-pg'],
    });
    useSchemaStore.setState({
      schemaTrees: { 'conn-pg': initialTree },
    });
    vi.mocked(dbApi.getConnections).mockResolvedValue([pgConn]);
    vi.mocked(dbApi.fetchDatabaseSchemaTree).mockResolvedValueOnce(employeesChildren);

    render(<ObjectBrowser />);

    const connNode = await screen.findByTestId('tree-node-POS V2');
    fireEvent.click(connNode);

    const employeesDbNode = await screen.findByTestId('tree-node-employees');
    fireEvent.click(employeesDbNode);

    await waitFor(() => {
      expect(dbApi.fetchDatabaseSchemaTree).toHaveBeenCalledWith('conn-pg', 'employees');
    });

    await waitFor(() => {
      expect(useSchemaStore.getState().schemaTrees['conn-pg'][1].children).toEqual(employeesChildren);
    });
  });

  it('renders all matching saved queries in an overscroll-contained scrollable list without 8-item truncation', async () => {
    const { useSnippetStore } = await import('../../stores/snippetStore');
    const snippets = Array.from({ length: 10 }, (_, idx) => ({
      id: `sq-${idx + 1}`,
      title: `Saved Query ${idx + 1}`,
      sql: `SELECT ${idx + 1};`,
      scope: 'global' as const,
      isPinned: false,
      runCount: 0,
      createdAt: 1000 + idx,
      updatedAt: 1000 + idx,
    }));
    useSnippetStore.setState({ snippets });

    render(<ObjectBrowser />);

    const listEl = await screen.findByTestId('sidebar-saved-queries-list');
    expect(listEl).toHaveClass('overflow-y-auto', 'overscroll-contain');
    expect(screen.getByTestId('sidebar-saved-query-sq-1')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-saved-query-sq-10')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-saved-queries-hub-btn')).toBeDisabled();
    expect(screen.getByTestId('sidebar-saved-query-run-sq-1')).toBeDisabled();
  });

  it('clears stale connection error and reloads schema when connection becomes connected externally', async () => {
    vi.mocked(dbApi.getConnections).mockResolvedValue([mockConnection]);
    vi.mocked(dbApi.getSchemaTree)
      .mockRejectedValueOnce(new Error('Connection refused (os error 61)'))
      .mockResolvedValueOnce(mockSchema);

    useConnectionStore.setState({
      connections: [mockConnection],
      connectedConnectionIds: [],
      activeConnectionId: null,
    });

    render(<ObjectBrowser />);

    const connNode = await screen.findByTestId('tree-node-Production SQLite');
    fireEvent.doubleClick(connNode);

    await waitFor(() => {
      expect(screen.getByText(/Connection refused \(os error 61\)/i)).toBeInTheDocument();
    });

    await act(async () => {
      useConnectionStore.getState().markConnected('conn-1');
    });

    await waitFor(() => {
      expect(screen.queryByText(/Connection refused \(os error 61\)/i)).not.toBeInTheDocument();
      expect(screen.getByTestId('tree-node-main')).toBeInTheDocument();
    });
  });

  it('supports Collapse All, object type quick filters, match counter, and empty search clear', async () => {
    vi.mocked(dbApi.getConnections).mockResolvedValue([mockConnection]);
    vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mockSchema);

    render(<ObjectBrowser />);

    await expandToTables();
    expect(screen.getByTestId('tree-node-users')).toBeInTheDocument();

    // Collapse All clears open state
    fireEvent.click(screen.getByTestId('sidebar-collapse-all-btn'));
    expect(useSchemaStore.getState().treeOpenState).toEqual({});

    // Quick Filter: Views
    fireEvent.click(screen.getByTestId('sidebar-type-filter-view'));
    expect(screen.getByTestId('sidebar-type-filter-view')).toHaveAttribute('aria-pressed', 'true');

    // Search with no matches shows empty search overlay and Clear filters resets both
    const filterInput = screen.getByPlaceholderText('Filter objects...');
    fireEvent.change(filterInput, { target: { value: 'nonexistent_xyz_999' } });

    await waitFor(() => {
      expect(screen.getByTestId('sidebar-filter-match-count')).toHaveTextContent('0');
      expect(screen.getByTestId('sidebar-empty-search')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('sidebar-empty-clear-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('sidebar-empty-search')).not.toBeInTheDocument();
      expect(screen.getByTestId('sidebar-type-filter-all')).toHaveAttribute('aria-pressed', 'true');
    });
  });

  it('loads table columns on toggle/expand and recovers from column load error via Retry', async () => {
    vi.mocked(dbApi.getConnections).mockResolvedValue([mockConnection]);
    vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mockSchema);
    vi.mocked(dbApi.executeMetadataQuery)
      .mockRejectedValueOnce(new Error('Column metadata timeout'))
      .mockResolvedValueOnce({
        columns: [
          { name: 'cid', data_type: 'integer', nullable: false },
          { name: 'name', data_type: 'text', nullable: false },
          { name: 'type', data_type: 'text', nullable: false },
          { name: 'notnull', data_type: 'integer', nullable: false },
          { name: 'dflt_value', data_type: 'text', nullable: true },
          { name: 'pk', data_type: 'integer', nullable: false },
        ],
        rows: [[0, 'id', 'INTEGER', 1, null, 1]],
        execution_time_ms: 2,
      });

    render(<ObjectBrowser />);

    await expandToTables();

    const usersRow = await screen.findByTestId('tree-node-users');
    const toggleColsBtn = usersRow.querySelector('[data-testid="btn-toggle-columns"]') as HTMLElement;
    fireEvent.click(toggleColsBtn);

    await waitFor(() => {
      expect(screen.getByTestId('btn-retry-node')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-retry-node'));

    await waitFor(() => {
      expect(screen.getByTestId('tree-node-id')).toBeInTheDocument();
    });
  });

  it('copies selected table name with Cmd/Ctrl+C', async () => {
    vi.mocked(dbApi.getConnections).mockResolvedValue([mockConnection]);
    vi.mocked(dbApi.getSchemaTree).mockResolvedValue(mockSchema);
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    render(<ObjectBrowser />);

    await expandToTables();

    const usersRow = await screen.findByTestId('tree-node-users');
    fireEvent.click(usersRow);

    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    expect(writeTextMock).toHaveBeenCalledWith('users');
  });
});
