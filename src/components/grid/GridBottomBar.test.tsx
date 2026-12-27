import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GridBottomBar, computeSelectionTelemetry } from './GridBottomBar';
import { createCellContent } from './gridUtils';

describe('GridBottomBar Component', () => {
  it('renders pagination and row count', () => {
    render(<GridBottomBar page={2} pageSize={100} totalRows={350} />);
    expect(screen.getByText('Page 2 of 4')).toBeInTheDocument();
    expect(screen.getByText('350 rows')).toBeInTheDocument();
  });

  it('triggers onPageChange when navigation buttons are clicked', () => {
    const onPageChange = vi.fn();
    render(<GridBottomBar page={2} pageSize={100} totalRows={400} onPageChange={onPageChange} />);

    fireEvent.click(screen.getByRole('button', { name: /previous page/i }));
    expect(onPageChange).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(onPageChange).toHaveBeenCalledWith(3);
  });

  it('disables Commit and Discard when hasPendingChanges is false', () => {
    render(<GridBottomBar hasPendingChanges={false} onCommit={vi.fn()} onDiscard={vi.fn()} />);
    expect(screen.getByRole('button', { name: /commit changes/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /discard changes/i })).toBeDisabled();
  });

  it('hides Commit and Discard when onCommit and onDiscard are omitted', () => {
    render(<GridBottomBar hasPendingChanges={false} />);
    expect(screen.queryByRole('button', { name: /commit changes/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /discard changes/i })).not.toBeInTheDocument();
  });

  it('enables Commit and Discard when hasPendingChanges is true', () => {
    const onCommit = vi.fn();
    const onDiscard = vi.fn();
    render(
      <GridBottomBar
        hasPendingChanges={true}
        pendingCount={3}
        onCommit={onCommit}
        onDiscard={onDiscard}
      />
    );

    const commitBtn = screen.getByRole('button', { name: /commit changes/i });
    expect(commitBtn).not.toBeDisabled();
    expect(commitBtn).toHaveTextContent('Commit (3)');

    fireEvent.click(commitBtn);
    expect(onCommit).toHaveBeenCalledTimes(1);

    const discardBtn = screen.getByRole('button', { name: /discard changes/i });
    fireEvent.click(discardBtn);
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('triggers onAddRow and onDeleteRow callbacks', () => {
    const onAddRow = vi.fn();
    const onDeleteRow = vi.fn();
    render(<GridBottomBar onAddRow={onAddRow} onDeleteRow={onDeleteRow} canDelete={true} />);

    fireEvent.click(screen.getByRole('button', { name: /add row/i }));
    expect(onAddRow).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /delete selected row/i }));
    expect(onDeleteRow).toHaveBeenCalledTimes(1);
  });

  it('renders auto-commit toggle and fires callback when clicked', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <GridBottomBar isAutoCommit={true} onToggleAutoCommit={onToggle} />
    );

    const toggleBtn = screen.getByRole('button', { name: /toggle auto-commit mode/i });
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveTextContent(/auto-commit/i);

    fireEvent.click(toggleBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    // Re-render in staging mode
    rerender(<GridBottomBar isAutoCommit={false} onToggleAutoCommit={onToggle} />);
    expect(toggleBtn).toHaveTextContent(/staging mode/i);
  });

  it('disables inline cell overlay and marks all cell types readonly', () => {
    const textCol = { name: 'name', data_type: 'VARCHAR', nullable: true, is_primary_key: false };
    const numCol = { name: 'price', data_type: 'NUMERIC', nullable: true, is_primary_key: false };
    const boolCol = { name: 'active', data_type: 'BOOLEAN', nullable: true, is_primary_key: false };

    const textCell = createCellContent({ Text: 'Alice' }, textCol);
    expect(textCell.allowOverlay).toBe(false);
    expect((textCell as { readonly?: boolean }).readonly).toBe(true);

    const numCell = createCellContent({ Integer: 42 }, numCol);
    expect(numCell.allowOverlay).toBe(false);
    expect((numCell as { readonly?: boolean }).readonly).toBe(true);

    const nullCell = createCellContent(null, textCol);
    expect(nullCell.allowOverlay).toBe(false);
    expect((nullCell as { readonly?: boolean }).readonly).toBe(true);

    const boolCell = createCellContent({ Boolean: true }, boolCol);
    expect(boolCell.allowOverlay).toBe(false);
    expect((boolCell as { readonly?: boolean }).readonly).toBe(true);
  });
});

describe('GridBottomBar custom page size and lazy all mode', () => {
  it('allows entering a custom page size clamped to 1..50000', () => {
    const onPageSizeChange = vi.fn();
    render(
      <GridBottomBar
        page={1}
        pageSize={100}
        totalRows={5000}
        onPageSizeChange={onPageSizeChange}
      />
    );

    const select = screen.getByLabelText('Rows per page');
    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'Custom...' }));

    const input = screen.getByTestId('custom-page-size-input');
    fireEvent.change(input, { target: { value: '250' } });
    fireEvent.click(screen.getByTestId('custom-page-size-apply'));

    expect(onPageSizeChange).toHaveBeenCalledWith(250);
  });

  it('toggles Lazy All mode and triggers Load more', () => {
    const onToggleLazyAll = vi.fn();
    const onLoadMoreLazy = vi.fn();
    const { rerender } = render(
      <GridBottomBar
        page={1}
        pageSize={100}
        totalRows={10000}
        onPageSizeChange={vi.fn()}
        onToggleLazyAll={onToggleLazyAll}
        onLoadMoreLazy={onLoadMoreLazy}
      />
    );

    const select = screen.getByLabelText('Rows per page');
    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'All (Lazy)' }));
    expect(onToggleLazyAll).toHaveBeenCalledWith(true);

    rerender(
      <GridBottomBar
        page={1}
        pageSize={500}
        totalRows={10000}
        isLazyAll={true}
        loadedRowsCount={500}
        hasMoreLazy={true}
        onPageSizeChange={vi.fn()}
        onToggleLazyAll={onToggleLazyAll}
        onLoadMoreLazy={onLoadMoreLazy}
      />
    );

    expect(screen.getByTestId('lazy-all-status')).toHaveTextContent('500');
    fireEvent.click(screen.getByTestId('lazy-load-more-btn'));
    expect(onLoadMoreLazy).toHaveBeenCalledTimes(1);
  });

  it('renders multi-cell selection telemetry when selectionTelemetry has > 1 cell', () => {
    render(
      <GridBottomBar
        page={1}
        pageSize={100}
        totalRows={10}
        selectionTelemetry={{
          cellCount: 4,
          numericCount: 2,
          sum: 1250,
          avg: 625,
        }}
      />
    );

    const telemetry = screen.getByTestId('grid-selection-telemetry');
    expect(telemetry).toHaveTextContent('4 cells');
    expect(telemetry).toHaveTextContent('SUM 1,250');
    expect(telemetry).toHaveTextContent('AVG 625');
  });

  it('hides selection telemetry when selectionTelemetry is null or single cell', () => {
    const { rerender } = render(<GridBottomBar page={1} pageSize={100} totalRows={10} selectionTelemetry={null} />);
    expect(screen.queryByTestId('grid-selection-telemetry')).not.toBeInTheDocument();

    rerender(
      <GridBottomBar
        page={1}
        pageSize={100}
        totalRows={10}
        selectionTelemetry={{ cellCount: 1, numericCount: 1, sum: 10, avg: 10 }}
      />
    );
    expect(screen.queryByTestId('grid-selection-telemetry')).not.toBeInTheDocument();
  });
});

describe('computeSelectionTelemetry', () => {
  it('returns null for 0 or 1 cells', () => {
    expect(computeSelectionTelemetry([])).toBeNull();
    expect(computeSelectionTelemetry([42])).toBeNull();
  });

  it('computes cellCount, numericCount, sum, and avg ignoring non-numeric values', () => {
    expect(computeSelectionTelemetry([100, '250', null, 'abc', true, 900])).toEqual({
      cellCount: 6,
      numericCount: 3,
      sum: 1250,
      avg: 1250 / 3,
    });
  });

  it('returns null sum and avg when no numeric values are selected', () => {
    expect(computeSelectionTelemetry(['alice', 'bob', null])).toEqual({
      cellCount: 3,
      numericCount: 0,
      sum: null,
      avg: null,
    });
  });
});
