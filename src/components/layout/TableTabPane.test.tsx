import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TableTabPane } from './TableTabPane';
import type { ConnectionConfig, Tab } from '../../types/db';

vi.mock('../grid/DataGrid', () => ({
  DataGrid: () => <div data-testid="mock-data-grid" />,
}));

describe('TableTabPane error banner', () => {
  const baseTab: Tab = {
    id: 'tab-1',
    type: 'table',
    title: 'users',
    connectionId: 'conn-1',
    tableName: 'users',
    isLoaded: true,
    autoCommit: true,
    queryContent: '',
    filterState: {
      enabled: false,
      conjunction: 'AND',
      conditions: [],
    },
  };

  const connection: ConnectionConfig = {
    id: 'conn-1',
    name: 'Local PG',
    driver: 'postgres',
    database: 'app_db',
  };

  const baseProps = {
    activeTab: baseTab,
    connection,
    isConnected: true,
    isConnecting: false,
    theme: 'light' as const,
    currentMode: 'data' as const,
    statusMessage: undefined,
    onModeChange: vi.fn(),
    onConnectTab: vi.fn(),
    onCloseTab: vi.fn(),
    onLoadTableData: vi.fn(),
    onExactCount: vi.fn(),
    onLoadKeysetPage: vi.fn(),
    onLoadMoreLazyRows: vi.fn(),
    onToggleLazyAll: vi.fn(),
    onTogglePaginationMode: vi.fn(),
    onCellEdited: vi.fn(),
    onRowDelete: vi.fn(),
    onRowsDelete: vi.fn(),
    onAddRow: vi.fn(),
    onCommitChanges: vi.fn(),
    onUpdateTab: vi.fn(),
  };

  it('renders role="alert" error banner with Retry for non-404 tableError', () => {
    const onLoadTableData = vi.fn();
    render(
      <TableTabPane
        {...baseProps}
        onLoadTableData={onLoadTableData}
        tableState={{
          data: null,
          loading: false,
          error: 'permission denied for table users',
          page: 1,
          pageSize: 100,
          totalRows: 0,
        }}
      />
    );

    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent('permission denied for table users');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onLoadTableData).toHaveBeenCalledWith(baseTab, 1, 100);
    expect(screen.queryByRole('button', { name: 'Clear Filter' })).not.toBeInTheDocument();
  });

  it('renders Clear Filter button when activeTab.filterState.enabled is true', () => {
    const onLoadTableData = vi.fn();
    const onUpdateTab = vi.fn();
    const filteredTab: Tab = {
      ...baseTab,
      filterState: {
        enabled: true,
        conjunction: 'AND',
        conditions: [{ id: 'c1', column: 'id', operator: '=', value: 'bad' }],
      },
    };

    render(
      <TableTabPane
        {...baseProps}
        activeTab={filteredTab}
        onLoadTableData={onLoadTableData}
        onUpdateTab={onUpdateTab}
        tableState={{
          data: null,
          loading: false,
          error: 'invalid input syntax for type integer',
          page: 1,
          pageSize: 100,
          totalRows: 0,
        }}
      />
    );

    const clearBtn = screen.getByRole('button', { name: 'Clear Filter' });
    fireEvent.click(clearBtn);
    expect(onUpdateTab).toHaveBeenCalledWith(
      'tab-1',
      expect.objectContaining({
        filterState: expect.objectContaining({ enabled: false }),
      })
    );
    expect(onLoadTableData).toHaveBeenCalled();
  });
});
