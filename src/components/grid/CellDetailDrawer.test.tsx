import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CellDetailDrawer } from './CellDetailDrawer';
import * as cellDetailHelpers from './cellDetailHelpers';

describe('CellDetailDrawer', () => {
  const baseCellInfo = {
    columnName: 'sale_id',
    dataType: 'UUID',
    value: { Text: 'f701e9aa-c29b-44cd-a412-82a3986b1afb' } as any,
    rowIndex: 11,
  };

  it('uses theme CSS variables instead of hardcoded dark-only backgrounds', () => {
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={baseCellInfo}
        onSaveValue={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.style.backgroundColor).toContain('var(--bg-panel');
    expect(dialog.style.backgroundColor).not.toContain('#181818');

    const metaColumnName = screen.getByText('sale_id');
    const metaBar = metaColumnName.closest('div')?.parentElement;
    expect(metaBar?.style.backgroundColor).toContain('var(--bg-sidebar');
    expect(metaBar?.style.backgroundColor).not.toContain('#1f1f1f');

    // View mode toggle button should not hardcode dark #334155
    const viewBtn = screen.getByTitle('View mode');
    fireEvent.click(viewBtn);
    expect(viewBtn.style.backgroundColor).not.toBe('rgb(51, 65, 85)');
    expect(viewBtn.className).toContain('bg-accent');

    // Content area uses theme token instead of #141414
    const pre = screen.getByText('f701e9aa-c29b-44cd-a412-82a3986b1afb');
    const contentArea = pre.parentElement;
    expect(contentArea?.style.backgroundColor).toContain('var(--bg-grid');
    expect(contentArea?.style.backgroundColor).not.toContain('#141414');
  });

  it('uses theme CSS variables in edit mode textarea and cancel button', () => {
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={baseCellInfo}
        onSaveValue={vi.fn()}
      />
    );

    const textarea = screen.getByPlaceholderText('Enter value...');
    expect(textarea.style.backgroundColor).toContain('var(--bg-input');
    expect(textarea.style.color).toContain('var(--text');
    expect(textarea.style.backgroundColor).not.toBe('rgb(30, 41, 59)');

    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    expect(cancelBtn.style.backgroundColor).toContain('var(--btn-bg');
    expect(cancelBtn.style.color).toContain('var(--text');
  });

  it('uses theme CSS variables for Date & Time Intelligence banner', () => {
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'created_at',
          dataType: 'TIMESTAMPTZ',
          value: { Text: '2026-01-15T10:30:00Z' } as any,
          rowIndex: 0,
        }}
      />
    );

    const banner = screen.getByTestId('datetime-intelligence');
    expect(banner.style.backgroundColor).toContain('var(--bg-card');
    expect(banner.style.backgroundColor).not.toBe('rgb(30, 41, 59)');
  });

  it('guards huge JSON/LONGTEXT cells (> 512 KB) with preview and manual Parse JSON button', () => {
    const hugeJson = JSON.stringify({ items: Array.from({ length: 30000 }, (_, i) => `val-${i}-${'x'.repeat(12)}`) });
    expect(hugeJson.length).toBeGreaterThan(512 * 1024);

    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'payload',
          dataType: 'LONGTEXT',
          value: { Text: hugeJson } as any,
          rowIndex: 0,
        }}
        onSaveValue={vi.fn()}
      />
    );

    expect(screen.getByTestId('large-cell-guard-banner')).toBeInTheDocument();
    expect(screen.getByTestId('parse-large-json-btn')).toBeInTheDocument();
    expect(screen.getByTestId('show-full-large-cell-btn')).toBeInTheDocument();
    expect(screen.getByTestId('save-large-cell-btn')).toBeInTheDocument();
  });

  it('loads text/JSON from file in edit mode for non-BLOB columns and saves it', async () => {
    const spy = vi.spyOn(cellDetailHelpers, 'pickAndReadTextFile').mockResolvedValueOnce({
      filePath: '/tmp/large_data.json',
      text: '{"loaded":123}',
    });
    const onSaveValue = vi.fn();

    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: '{}' } as any,
          rowIndex: 0,
        }}
        onSaveValue={onSaveValue}
      />
    );

    const loadBtn = screen.getByTestId('cell-load-file-btn');
    fireEvent.click(loadBtn);

    await waitFor(() => {
      expect(screen.getByPlaceholderText('Enter value...')).toHaveValue('{"loaded":123}');
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
    expect(onSaveValue).toHaveBeenCalledWith('{"loaded":123}');
    spy.mockRestore();
  });

  it('allows changing max file size limit via cell-file-limit-input', () => {
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: '{}' } as any,
          rowIndex: 0,
        }}
        onSaveValue={vi.fn()}
      />
    );

    const input = screen.getByTestId('cell-file-limit-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '50' } });
    expect(input.value).toBe('50');
  });

  it('uses virtualized CodeMirror editor when editing text larger than 32KB', async () => {
    const largeText = 'a'.repeat(40_000);
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: largeText } as any,
          rowIndex: 0,
        }}
        onSaveValue={vi.fn()}
      />
    );

    expect(await screen.findByTestId('large-cell-codemirror-wrapper')).toBeInTheDocument();
  });

  it('defaults large JSON (> 32KB) to Raw plain text and skips JSON.parse until Formatted is clicked', () => {
    const parseSpy = vi.spyOn(JSON, 'parse');
    const medLargeJson = JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => `val-${i}-${'x'.repeat(12)}`) });
    expect(medLargeJson.length).toBeGreaterThan(32_768);
    expect(medLargeJson.length).toBeLessThan(512 * 1024);

    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: medLargeJson } as any,
          rowIndex: 0,
        }}
      />
    );

    expect(parseSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Formatted/i }));
    expect(parseSpy).toHaveBeenCalledTimes(1);
    parseSpy.mockRestore();
  });

  it('supports searching in edit mode without rendering virtualized hint banner', () => {
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: 'alpha beta alpha gamma' } as any,
          rowIndex: 0,
        }}
        onSaveValue={vi.fn()}
      />
    );

    expect(screen.queryByText(/Virtualized Editor/i)).not.toBeInTheDocument();

    const searchInput = screen.getByTestId('cell-search-input');
    fireEvent.change(searchInput, { target: { value: 'alpha' } });
    expect(screen.getByTestId('cell-search-count')).toHaveTextContent('1 / 2');

    fireEvent.click(screen.getByTestId('cell-search-next'));
    expect(screen.getByTestId('cell-search-count')).toHaveTextContent('2 / 2');

    fireEvent.click(screen.getByTestId('cell-search-prev'));
    expect(screen.getByTestId('cell-search-count')).toHaveTextContent('1 / 2');
  });

  it('uses read-only virtualized CodeMirror with search when Show Full is clicked on huge cell', async () => {
    const hugeJson = JSON.stringify({ items: Array.from({ length: 30000 }, (_, i) => `val-${i}-${'x'.repeat(12)}`) });
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'LONGTEXT',
          value: { Text: hugeJson } as any,
          rowIndex: 0,
        }}
      />
    );

    fireEvent.click(screen.getByTestId('show-full-large-cell-btn'));
    expect(await screen.findByTestId('large-cell-readonly-codemirror')).toBeInTheDocument();

    const searchInput = screen.getByTestId('cell-search-input');
    fireEvent.change(searchInput, { target: { value: 'val-10-' } });
    expect(screen.getByTestId('cell-search-count')).toHaveTextContent('1 / 1');
  });

  it('allows partial text selection (user-select: text) on preview content', () => {
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: 'selectable partial text' } as any,
          rowIndex: 0,
        }}
      />
    );

    const pre = screen.getByTestId('cell-detail-preview-pre');
    expect(pre.style.userSelect).toBe('text');
  });

  it('does not preventDefault on Cmd+C inside CellDetailDrawer so native partial copy works', () => {
    const parentKeyDown = vi.fn();
    render(
      <div onKeyDown={parentKeyDown}>
        <CellDetailDrawer
          isOpen={true}
          onClose={vi.fn()}
          cellInfo={{
            columnName: 'Data',
            dataType: 'TEXT',
            value: { Text: 'selectable partial text' } as any,
            rowIndex: 0,
          }}
        />
      </div>
    );

    const pre = screen.getByTestId('cell-detail-preview-pre');
    const cancelled = !fireEvent.keyDown(pre, { key: 'c', metaKey: true });
    expect(cancelled).toBe(false);
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it('locks editing for truncated cells until Load Full Cell succeeds', async () => {
    const onLoadFullCell = vi.fn().mockResolvedValueOnce({ Text: 'full un-truncated value' });
    render(
      <CellDetailDrawer
        isOpen={true}
        onClose={vi.fn()}
        cellInfo={{
          columnName: 'Data',
          dataType: 'TEXT',
          value: { Text: 'short… [truncated 100000 bytes]' } as any,
          rowIndex: 0,
        }}
        onSaveValue={vi.fn()}
        onLoadFullCell={onLoadFullCell}
      />
    );

    expect(screen.getByTestId('truncated-cell-warning-banner')).toBeInTheDocument();
    const editBtn = screen.getByRole('button', { name: /Edit/i });
    expect(editBtn).toBeDisabled();

    fireEvent.click(screen.getByTestId('load-full-cell-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('truncated-cell-warning-banner')).not.toBeInTheDocument();
    });
    expect(editBtn).toBeEnabled();
    expect(screen.getByTestId('cell-detail-preview-pre')).toHaveTextContent('full un-truncated value');
  });

  it('preserves 64-bit BIGINT and high-precision DECIMAL strings when saving', () => {
    const onSaveValue = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <CellDetailDrawer
        isOpen={true}
        onClose={onClose}
        cellInfo={{
          columnName: 'big_id',
          dataType: 'BIGINT',
          value: { Integer: '9007199254740993' } as any,
          rowIndex: 0,
        }}
        onSaveValue={onSaveValue}
      />
    );

    const textarea = screen.getByPlaceholderText('Enter value...');
    fireEvent.change(textarea, { target: { value: '9007199254740995' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(onSaveValue).toHaveBeenCalledWith('9007199254740995');
    expect(onClose).toHaveBeenCalled();

    onSaveValue.mockClear();
    onClose.mockClear();
    rerender(
      <CellDetailDrawer
        isOpen={true}
        onClose={onClose}
        cellInfo={{
          columnName: 'amount',
          dataType: 'DECIMAL(30,6)',
          value: { Text: '12345678901234567890.123456' } as any,
          rowIndex: 0,
        }}
        onSaveValue={onSaveValue}
      />
    );

    const decTextarea = screen.getByPlaceholderText('Enter value...');
    fireEvent.change(decTextarea, { target: { value: '12345678901234567890.654321' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(onSaveValue).toHaveBeenCalledWith('12345678901234567890.654321');
    expect(onClose).toHaveBeenCalled();
  });

  it('rejects trailing garbage like "123abc" on numeric columns without saving or closing', () => {
    const onSaveValue = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <CellDetailDrawer
        isOpen={true}
        onClose={onClose}
        cellInfo={{
          columnName: 'count',
          dataType: 'INTEGER',
          value: { Integer: 10 },
          rowIndex: 0,
        }}
        onSaveValue={onSaveValue}
      />
    );

    const textarea = screen.getByPlaceholderText('Enter value...');
    fireEvent.change(textarea, { target: { value: '123abc' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(onSaveValue).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <CellDetailDrawer
        isOpen={true}
        onClose={onClose}
        cellInfo={{
          columnName: 'price',
          dataType: 'DECIMAL(10,2)',
          value: { Float: 12.5 },
          rowIndex: 0,
        }}
        onSaveValue={onSaveValue}
      />
    );

    fireEvent.change(screen.getByPlaceholderText('Enter value...'), { target: { value: '12.34xyz' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(onSaveValue).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
