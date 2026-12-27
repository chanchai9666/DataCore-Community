import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ConnectionTreeNode, ObjectBrowserContext, type BrowserTreeNode } from './ConnectionTreeNode';
import type { NodeRendererProps } from 'react-arborist';

function createMockNode(data: BrowserTreeNode, isSelected = false): NodeRendererProps<BrowserTreeNode>['node'] {
  return {
    id: data.id,
    data,
    level: 0,
    rowIndex: 0,
    isOpen: false,
    isClosed: true,
    isLeaf: false,
    isSelected,
    isHovered: false,
    isFocused: false,
    isDragging: false,
    isWillReceiveFocus: false,
    state: {} as any,
    tree: {} as any,
    childIndex: 0,
    parent: null,
    children: [],
    select: vi.fn(),
    deselect: vi.fn(),
    selectMulti: vi.fn(),
    selectContiguous: vi.fn(),
    toggle: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    edit: vi.fn(),
    submit: vi.fn(),
    reset: vi.fn(),
    focus: vi.fn(),
  } as unknown as NodeRendererProps<BrowserTreeNode>['node'];
}

describe('ConnectionTreeNode Badges', () => {
  it('renders RO badge when readOnly is true', () => {
    const data: BrowserTreeNode = {
      id: 'conn-prod',
      name: 'Prod Database',
      nodeType: 'connection',
      connectionId: 'conn-prod',
      driver: 'postgres',
      readOnly: true,
    };

    const node = createMockNode(data);
    render(<ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />);

    const roBadge = screen.getByTestId('badge-readonly');
    expect(roBadge).toBeInTheDocument();
    expect(roBadge).toHaveTextContent('RO');
  });

  it('does not render RO badge when readOnly is false', () => {
    const data: BrowserTreeNode = {
      id: 'conn-stg',
      name: 'Staging Database',
      nodeType: 'connection',
      connectionId: 'conn-stg',
      driver: 'mysql',
      readOnly: false,
    };

    const node = createMockNode(data);
    render(<ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />);

    expect(screen.queryByTestId('badge-readonly')).not.toBeInTheDocument();
  });

  it('renders Show Columns button on table node and calls onLoadTableColumns and toggle on click', () => {
    const onLoadTableColumns = vi.fn();
    const data: BrowserTreeNode = {
      id: 'table-users',
      name: 'users',
      nodeType: 'table',
      connectionId: 'conn-1',
      tableName: 'users',
      driver: 'sqlite',
    };

    const node = createMockNode(data);
    render(
      <ObjectBrowserContext.Provider value={{ onLoadTableColumns }}>
        <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      </ObjectBrowserContext.Provider>
    );

    const toggleColsBtn = screen.getByTestId('btn-toggle-columns');
    expect(toggleColsBtn).toBeInTheDocument();
    expect(toggleColsBtn).toHaveAttribute('title', 'Show Columns');

    fireEvent.click(toggleColsBtn);
    expect(onLoadTableColumns).toHaveBeenCalledWith(data);
    expect(node.toggle).toHaveBeenCalled();
  });

  it('does not toggle or load columns when table row is clicked', () => {
    const onLoadTableColumns = vi.fn();
    const data: BrowserTreeNode = {
      id: 'table-users',
      name: 'users',
      nodeType: 'table',
      connectionId: 'conn-1',
      tableName: 'users',
      driver: 'sqlite',
    };

    const node = createMockNode(data);
    render(
      <ObjectBrowserContext.Provider value={{ onLoadTableColumns }}>
        <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      </ObjectBrowserContext.Provider>
    );

    const tableName = screen.getByText('users');
    fireEvent.click(tableName);

    expect(node.select).toHaveBeenCalled();
    expect(node.toggle).not.toHaveBeenCalled();
    expect(onLoadTableColumns).not.toHaveBeenCalled();
  });

  it('renders luminous active indicator symbol for active connection and table', () => {
    const connData: BrowserTreeNode = {
      id: 'conn-pg',
      name: 'POS V2',
      nodeType: 'connection',
      connectionId: 'conn-pg',
      driver: 'postgres',
      isConnected: true,
    };

    const connNode = createMockNode(connData);
    const { rerender } = render(
      <ObjectBrowserContext.Provider value={{ activeConnectionId: 'conn-pg' }}>
        <ConnectionTreeNode node={connNode} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      </ObjectBrowserContext.Provider>
    );

    const connIndicator = screen.getByTestId('indicator-active-connection');
    expect(connIndicator).toBeInTheDocument();
    expect(connIndicator.className).toContain('bg-emerald-500');
    expect(connIndicator.className).toContain('mr-2.5');

    // When connection is disconnected, indicator-active-connection should NOT be rendered
    const disconnectedConnData: BrowserTreeNode = {
      ...connData,
      isConnected: false,
    };
    const disconnectedConnNode = createMockNode(disconnectedConnData);
    rerender(
      <ObjectBrowserContext.Provider value={{ activeConnectionId: 'conn-pg' }}>
        <ConnectionTreeNode node={disconnectedConnNode} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      </ObjectBrowserContext.Provider>
    );
    expect(screen.queryByTestId('indicator-active-connection')).toBeNull();

    const tableData: BrowserTreeNode = {
      id: 'table-credit',
      name: 'credit_accounts',
      nodeType: 'table',
      connectionId: 'conn-pg',
      tableName: 'credit_accounts',
      driver: 'postgres',
    };

    const tableNode = createMockNode(tableData);
    rerender(
      <ObjectBrowserContext.Provider value={{ activeConnectionId: 'conn-pg', activeTableName: 'credit_accounts' }}>
        <ConnectionTreeNode node={tableNode} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      </ObjectBrowserContext.Provider>
    );

    const tableIndicator = screen.getByTestId('indicator-active-table');
    expect(tableIndicator).toBeInTheDocument();
    expect(tableIndicator.className).toContain('bg-emerald-500');
  });

  describe('Multi-Selection and Context Menu for Columns', () => {
    it('supports Cmd/Ctrl+click to multi-select or deselect column', () => {
      const colData: BrowserTreeNode = {
        id: 'col-id',
        name: 'id',
        nodeType: 'column',
        connectionId: 'conn-1',
        tableName: 'users',
        dataType: 'varchar',
      };

      const node = createMockNode(colData);
      const { rerender } = render(
        <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      );

      const colElement = screen.getByText('id');
      // Cmd/Ctrl+Click when unselected -> selectMulti
      fireEvent.click(colElement, { metaKey: true });
      expect(node.selectMulti).toHaveBeenCalledTimes(1);

      // Cmd/Ctrl+Click when selected -> deselect
      const selectedNode = createMockNode(colData, true);
      rerender(
        <ConnectionTreeNode node={selectedNode} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      );
      fireEvent.click(colElement, { metaKey: true });
      expect(selectedNode.deselect).toHaveBeenCalledTimes(1);
    });

    it('supports Shift+click to select contiguous range of nodes', () => {
      const colData: BrowserTreeNode = {
        id: 'col-name',
        name: 'name',
        nodeType: 'column',
        connectionId: 'conn-1',
        tableName: 'users',
        dataType: 'varchar',
      };

      const node = createMockNode(colData);
      render(<ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />);

      const colElement = screen.getByText('name');
      fireEvent.click(colElement, { shiftKey: true });
      expect(node.selectContiguous).toHaveBeenCalledTimes(1);
    });

    it('preserves multi-selection on context menu when node is already selected', () => {
      const colData: BrowserTreeNode = {
        id: 'col-email',
        name: 'email',
        nodeType: 'column',
        connectionId: 'conn-1',
        tableName: 'users',
        dataType: 'varchar',
      };

      const onContextMenuNode = vi.fn();
      const node = createMockNode(colData, true); // Already selected as part of multi-select

      render(
        <ObjectBrowserContext.Provider value={{ onContextMenuNode }}>
          <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );

      const colElement = screen.getByText('email');
      fireEvent.contextMenu(colElement);

      // Should not call node.select() to avoid blowing away other selected nodes
      expect(node.select).not.toHaveBeenCalled();
      expect(onContextMenuNode).toHaveBeenCalledWith(expect.anything(), colData);
    });

    it('selects unselected node on context menu', () => {
      const colData: BrowserTreeNode = {
        id: 'col-phone',
        name: 'phone',
        nodeType: 'column',
        connectionId: 'conn-1',
        tableName: 'users',
        dataType: 'varchar',
      };

      const onContextMenuNode = vi.fn();
      const node = createMockNode(colData, false);

      render(
        <ObjectBrowserContext.Provider value={{ onContextMenuNode }}>
          <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );

      const colElement = screen.getByText('phone');
      fireEvent.contextMenu(colElement);

      expect(node.select).toHaveBeenCalledTimes(1);
      expect(onContextMenuNode).toHaveBeenCalledWith(expect.anything(), colData);
    });

    it('does not toggle tree on right-click, trailing synthetic click, or modifier clicks', () => {
      const folderData: BrowserTreeNode = {
        id: 'folder-tables',
        name: 'Tables (42)',
        nodeType: 'folder',
        connectionId: 'conn-1',
        schemaName: 'POS',
      };

      const onContextMenuNode = vi.fn();
      const onCloseContextMenu = vi.fn();
      const node = createMockNode(folderData, false);

      const { container } = render(
        <ObjectBrowserContext.Provider value={{ onContextMenuNode, onCloseContextMenu }}>
          <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );

      const row = screen.getByTestId('tree-node-Tables (42)');
      // Non-primary click (button: 2) must not toggle
      fireEvent.click(row, { button: 2 });
      expect(node.toggle).not.toHaveBeenCalled();

      // Context menu followed immediately by a synthetic left click must not toggle or close menu
      fireEvent.contextMenu(container.firstChild as HTMLElement);
      expect(onContextMenuNode).toHaveBeenCalledTimes(1);
      fireEvent.click(row, { button: 0 });
      expect(node.toggle).not.toHaveBeenCalled();
      expect(onCloseContextMenu).not.toHaveBeenCalled();

      // Modifier clicks (Cmd/Ctrl/Shift) must select without toggling
      fireEvent.click(row, { button: 0, metaKey: true });
      fireEvent.click(row, { button: 0, ctrlKey: true });
      fireEvent.click(row, { button: 0, shiftKey: true });
      expect(node.toggle).not.toHaveBeenCalled();
    });

    it('updates activeContextByConnection in schemaStore when clicking a folder under a database', async () => {
      const { useSchemaStore } = await import('../../stores/schemaStore');
      useSchemaStore.setState({ activeContextByConnection: {} });

      const folderData: BrowserTreeNode = {
        id: 'conn-ma-employees-folder-tables',
        name: 'Tables (6)',
        nodeType: 'folder',
        connectionId: 'conn-ma',
        databaseName: 'employees',
        schemaName: 'employees',
        driver: 'mariadb',
        children: [],
      };
      const node = createMockNode(folderData);

      render(
        <ObjectBrowserContext.Provider value={{}}>
          <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );

      fireEvent.click(screen.getByTestId('tree-node-Tables (6)'), { button: 0 });

      expect(useSchemaStore.getState().activeContextByConnection['conn-ma']).toEqual({
        databaseName: 'employees',
        schemaName: 'employees',
        source: 'explorer',
      });
    });

    it('renders tree expander as a button with aria-expanded and toggles without propagating to row click', () => {
      const folderData: BrowserTreeNode = {
        id: 'folder-views',
        name: 'Views (3)',
        nodeType: 'folder',
        connectionId: 'conn-1',
        children: [{ id: 'v1', name: 'v_users', nodeType: 'view', connectionId: 'conn-1' }],
      };
      const node = createMockNode(folderData, false);

      render(
        <ObjectBrowserContext.Provider value={{}}>
          <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );

      const expanderBtn = screen.getByRole('button', { name: /expand/i });
      expect(expanderBtn.tagName).toBe('BUTTON');
      expect(expanderBtn).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(expanderBtn);
      expect(node.toggle).toHaveBeenCalledTimes(1);
      expect(node.select).not.toHaveBeenCalled();
    });

    it('renders data.name for empty nodes instead of hardcoded fallback text', () => {
      const emptyData: BrowserTreeNode = {
        id: 'empty-folder-test',
        name: '(Empty folder)',
        nodeType: 'empty',
        connectionId: '',
      };
      const node = createMockNode(emptyData, false);

      render(
        <ObjectBrowserContext.Provider value={{}}>
          <ConnectionTreeNode node={node} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );

      expect(screen.getByText('(Empty folder)')).toBeInTheDocument();
      expect(screen.queryByText('(No tables or views found)')).not.toBeInTheDocument();
    });

    it('renders actual loading label, view expander arrow, retry button on column error, and search highlight', () => {
      const loadingData: BrowserTreeNode = {
        id: 'loading-cols',
        name: 'Loading columns...',
        nodeType: 'loading',
        connectionId: 'conn-1',
      };
      const { rerender } = render(
        <ConnectionTreeNode node={createMockNode(loadingData)} style={{}} dragHandle={vi.fn()} tree={{} as any} />
      );
      expect(screen.getByText('Loading columns...')).toBeInTheDocument();

      const onRetryNode = vi.fn();
      const colErrorData: BrowserTreeNode = {
        id: 'err-cols',
        name: 'Column fetch failed',
        nodeType: 'error',
        connectionId: 'conn-1',
        tableName: 'users',
        retryTarget: 'columns',
      };
      rerender(
        <ObjectBrowserContext.Provider value={{ onRetryNode }}>
          <ConnectionTreeNode node={createMockNode(colErrorData)} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );
      expect(screen.queryByTitle('Edit Connection Settings')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('btn-retry-node'));
      expect(onRetryNode).toHaveBeenCalledWith(colErrorData);

      const viewData: BrowserTreeNode = {
        id: 'view-active',
        name: 'active_users',
        nodeType: 'view',
        connectionId: 'conn-1',
        tableName: 'active_users',
      };
      const viewNode = createMockNode(viewData);
      (viewNode as any).isLeaf = true;
      (viewNode as any).level = 2;
      rerender(
        <ObjectBrowserContext.Provider value={{ searchTerm: 'active' }}>
          <ConnectionTreeNode node={viewNode} style={{}} dragHandle={vi.fn()} tree={{} as any} />
        </ObjectBrowserContext.Provider>
      );
      expect(screen.getByRole('button', { name: /expand/i })).toBeInTheDocument();
      expect(screen.getByTestId('search-highlight')).toHaveTextContent('active');
      expect(screen.getAllByTestId('tree-indent-guide')).toHaveLength(2);
    });
  });
});
