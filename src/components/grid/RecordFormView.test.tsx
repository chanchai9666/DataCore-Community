import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RecordFormView } from './RecordFormView';
import type { ColumnMeta, CellValue } from '../../types/db';

const columns: ColumnMeta[] = [
  { name: 'id', data_type: 'integer', is_primary_key: true, nullable: false },
  { name: 'username', data_type: 'varchar', is_primary_key: false, nullable: false },
  { name: 'bio', data_type: 'text', is_primary_key: false, nullable: true },
  { name: 'org_id', data_type: 'integer', is_primary_key: false, nullable: true },
];

const rows: CellValue[][] = [
  [{ Int: 1 }, { Text: 'alice' }, { Null: null } as unknown as CellValue, { Int: 10 }],
  [{ Int: 2 }, { Text: 'bob' }, { Text: 'Engineer' }, { Int: 20 }],
];

describe('RecordFormView', () => {
  it('renders fields for selected row and supports Next/Prev record navigation', () => {
    const onSelectRowIndex = vi.fn();
    const { rerender } = render(
      <RecordFormView
        columns={columns}
        rows={rows}
        selectedRowIndex={0}
        onSelectRowIndex={onSelectRowIndex}
      />
    );

    expect(screen.getByTestId('form-record-indicator')).toHaveTextContent('Record 1 of 2');
    expect((screen.getByTestId('form-input-username') as HTMLInputElement).value).toBe('alice');
    expect(screen.getByText('PK')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('form-next-record-btn'));
    expect(onSelectRowIndex).toHaveBeenCalledWith(1);

    rerender(
      <RecordFormView
        columns={columns}
        rows={rows}
        selectedRowIndex={1}
        onSelectRowIndex={onSelectRowIndex}
      />
    );
    expect(screen.getByTestId('form-record-indicator')).toHaveTextContent('Record 2 of 2');
    expect((screen.getByTestId('form-input-username') as HTMLInputElement).value).toBe('bob');
  });

  it('filters columns and triggers onEditField / Set NULL when editable', () => {
    const onEditField = vi.fn();
    render(
      <RecordFormView
        columns={columns}
        rows={rows}
        selectedRowIndex={1}
        onSelectRowIndex={vi.fn()}
        onEditField={onEditField}
      />
    );

    fireEvent.change(screen.getByTestId('form-input-username'), { target: { value: 'bobby' } });
    // Draft state: should not emit on every keystroke
    expect(onEditField).not.toHaveBeenCalled();

    fireEvent.blur(screen.getByTestId('form-input-username'));
    expect(onEditField).toHaveBeenCalledWith(1, 1, 'bobby');

    fireEvent.click(screen.getByTestId('form-null-btn-bio'));
    expect(onEditField).toHaveBeenCalledWith(1, 2, null);

    fireEvent.change(screen.getByTestId('form-column-filter'), { target: { value: 'bio' } });
    expect(screen.getByTestId('form-field-row-bio')).toBeInTheDocument();
    expect(screen.queryByTestId('form-field-row-username')).not.toBeInTheDocument();
  });

  it('commits draft on Enter key and renders stagedValues', () => {
    const onEditField = vi.fn();
    render(
      <RecordFormView
        columns={columns}
        rows={rows}
        selectedRowIndex={1}
        onSelectRowIndex={vi.fn()}
        stagedValues={{ '1:2': 'Senior Engineer' }}
        onEditField={onEditField}
      />
    );

    expect((screen.getByTestId('form-input-bio') as HTMLInputElement).value).toBe('Senior Engineer');

    const usernameInput = screen.getByTestId('form-input-username') as HTMLInputElement;
    fireEvent.change(usernameInput, { target: { value: 'robert' } });
    expect(onEditField).not.toHaveBeenCalled();

    fireEvent.keyDown(usernameInput, { key: 'Enter' });
    expect(onEditField).toHaveBeenCalledWith(1, 1, 'robert');
  });

  it('disables editing and hides NULL button in read-only mode', () => {
    render(
      <RecordFormView
        columns={columns}
        rows={rows}
        selectedRowIndex={0}
        onSelectRowIndex={vi.fn()}
        isReadOnly={true}
        onEditField={vi.fn()}
      />
    );

    expect(screen.getByTestId('form-input-username')).toHaveAttribute('readonly');
    expect(screen.queryByTestId('form-null-btn-username')).not.toBeInTheDocument();
  });

  it('shows filtered-empty state with Clear button when column search matches nothing', () => {
    render(
      <RecordFormView
        columns={columns}
        rows={rows}
        selectedRowIndex={0}
        onSelectRowIndex={vi.fn()}
        onEditField={vi.fn()}
      />
    );

    const searchInput = screen.getByPlaceholderText(/filter columns/i);
    fireEvent.change(searchInput, { target: { value: 'does_not_exist' } });

    expect(screen.getByTestId('form-view-empty-filter')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('form-view-clear-filter-btn'));
    expect(screen.getByTestId('form-input-username')).toBeInTheDocument();
  });
});
