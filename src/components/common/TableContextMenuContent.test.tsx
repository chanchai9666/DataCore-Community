import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  TableContextMenuContent,
  type TableContextMenuContentProps,
} from './TableContextMenuContent';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, defaultOrOpts?: string | Record<string, unknown>, opts?: Record<string, unknown>) => {
      let str = typeof defaultOrOpts === 'string' ? defaultOrOpts : _key;
      const vars = typeof defaultOrOpts === 'object' ? defaultOrOpts : opts;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          str = str.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
        }
      }
      return str;
    },
  }),
}));

function makeProps(overrides: Partial<TableContextMenuContentProps> = {}): TableContextMenuContentProps {
  return {
    tableName: 'users',
    selectedTables: ['users'],
    isReadOnly: false,
    theme: 'dark',
    openSubmenu: null,
    setOpenSubmenu: vi.fn(),
    onClose: vi.fn(),
    onRefresh: vi.fn(),
    onOpenData: vi.fn(),
    onOpenStructure: vi.fn(),
    onOpenSelectedTables: vi.fn(),
    onEditSelectedStructures: vi.fn(),
    onQueryTable: vi.fn(),
    onQuerySelectedTables: vi.fn(),
    onViewObjectDdl: vi.fn(),
    onViewSelectedDdl: vi.fn(),
    onTriggerImportData: vi.fn(),
    onTriggerExportData: vi.fn(),
    onTriggerExportSql: vi.fn(),
    onTriggerExportSelectedSql: vi.fn(),
    onTriggerImportSql: vi.fn(),
    onTriggerRenameTable: vi.fn(),
    onTriggerMaintenance: vi.fn(),
    onTriggerTruncateTable: vi.fn(),
    onTriggerDropTable: vi.fn(),
    onTriggerDropSelectedTables: vi.fn(),
    ...overrides,
  };
}

describe('TableContextMenuContent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders single-table items including Run SQL Script and Refresh', () => {
    render(<TableContextMenuContent {...makeProps({ openSubmenu: 'manage' })} />);

    expect(screen.getByTestId('ctx-open-table')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-design-table')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-refresh-tables')).toBeInTheDocument();
  });

  it('disables write actions in single-table mode when isReadOnly is true', () => {
    const { rerender } = render(
      <TableContextMenuContent {...makeProps({ isReadOnly: true, openSubmenu: 'transfer' })} />
    );
    expect(screen.getByTestId('ctx-import-data')).toBeDisabled();
    expect(screen.getByTestId('ctx-import-sql')).toBeDisabled();
    expect(screen.getByTestId('ctx-export-data')).not.toBeDisabled();

    rerender(<TableContextMenuContent {...makeProps({ isReadOnly: true, openSubmenu: 'manage' })} />);
    expect(screen.getByTestId('ctx-rename-table')).toBeDisabled();
    expect(screen.getByTestId('ctx-maintenance-table')).toBeDisabled();
  });

  it('renders multi-table items and invokes callbacks', () => {
    const onTriggerExportSelectedSql = vi.fn();
    const onTriggerDropSelectedTables = vi.fn();

    render(
      <TableContextMenuContent
        {...makeProps({
          selectedTables: ['users', 'orders'],
          openSubmenu: 'transfer',
          onTriggerExportSelectedSql,
          onTriggerDropSelectedTables,
        })}
      />
    );

    expect(screen.getByTestId('ctx-open-selected-tables')).toHaveTextContent('Open 2 Selected Tables');
    expect(screen.getByTestId('ctx-design-selected-tables')).toHaveTextContent('Edit Structure (2 Tables)');

    fireEvent.click(screen.getByTestId('ctx-export-selected-sql'));
    expect(onTriggerExportSelectedSql).toHaveBeenCalledWith(['users', 'orders']);

    fireEvent.click(screen.getByTestId('ctx-drop-selected-tables'));
    expect(onTriggerDropSelectedTables).toHaveBeenCalledWith(['users', 'orders']);
  });
});
