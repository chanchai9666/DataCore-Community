import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CreateTableModal } from './CreateTableModal';
import { dbApi } from '../../api/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeQuery: vi.fn(),
    executeDirectQuery: vi.fn().mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 25,
    }),
  },
}));

describe('CreateTableModal', () => {
  const onClose = vi.fn();
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <CreateTableModal
        isOpen={false}
        connectionId="conn-1"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders modal with initial columns and previews SQL live', () => {
    render(
      <CreateTableModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    expect(screen.getByRole('heading', { name: /create new table/i })).toBeInTheDocument();

    const nameInput = screen.getByTestId('create-table-name-input');
    fireEvent.change(nameInput, { target: { value: 'articles' } });

    const preview = screen.getByTestId('create-table-sql-preview');
    expect(preview.textContent).toContain('CREATE TABLE "public"."articles" (');
    expect(preview.textContent).toContain('"id" SERIAL PRIMARY KEY');
  });

  it('allows adding columns and adding timestamps', () => {
    render(
      <CreateTableModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const addColBtn = screen.getByTestId('add-column-row-btn');
    fireEvent.click(addColBtn);

    const colNameInput = screen.getByTestId('column-name-input-2');
    fireEvent.change(colNameInput, { target: { value: 'title' } });

    // Add Timestamps
    const tsBtn = screen.getByRole('button', { name: /\+ timestamps/i });
    fireEvent.click(tsBtn);

    const nameInput = screen.getByTestId('create-table-name-input');
    fireEvent.change(nameInput, { target: { value: 'posts' } });

    const preview = screen.getByTestId('create-table-sql-preview');
    expect(preview.textContent).toContain('"title" VARCHAR(255)');
    expect(preview.textContent).toContain('"created_at" TIMESTAMPTZ NOT NULL DEFAULT now()');
    expect(preview.textContent).toContain('"updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()');
  });

  it('supports configuring indexes and previews CREATE INDEX in SQL', () => {
    render(
      <CreateTableModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const nameInput = screen.getByTestId('create-table-name-input');
    fireEvent.change(nameInput, { target: { value: 'users' } });

    // Switch to Indexes tab
    const indexesTab = screen.getByTestId('tab-indexes-btn');
    fireEvent.click(indexesTab);

    // Click Add Index
    const addIndexBtn = screen.getByTestId('add-index-btn');
    fireEvent.click(addIndexBtn);

    // Edit Index Name
    const indexNameInput = screen.getByTestId('index-name-input-0');
    fireEvent.change(indexNameInput, { target: { value: 'idx_users_name' } });

    // Toggle Unique
    const uniqueCheckbox = screen.getByTestId('index-unique-checkbox-0');
    fireEvent.click(uniqueCheckbox);

    // Verify SQL Preview includes CREATE UNIQUE INDEX
    const preview = screen.getByTestId('create-table-sql-preview');
    expect(preview.textContent).toContain('CREATE TABLE "public"."users" (');
    expect(preview.textContent).toContain('CREATE UNIQUE INDEX "idx_users_name" ON "public"."users" ("id");');
  });

  it('submits successfully and calls dbApi.executeDirectQuery', async () => {
    render(
      <CreateTableModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const nameInput = screen.getByTestId('create-table-name-input');
    fireEvent.change(nameInput, { target: { value: 'categories' } });

    const submitBtn = screen.getByTestId('submit-create-table-btn');
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledWith(
        'conn-1',
        expect.stringContaining('CREATE TABLE "public"."categories"')
      );
      expect(onSuccess).toHaveBeenCalledWith('categories', 'public');
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('shows Storage Engine selector (Server Default, InnoDB, MyISAM) for MySQL/MariaDB and updates SQL preview', () => {
    render(
      <CreateTableModal
        isOpen={true}
        connectionId="conn-mariadb"
        schemaName="POS"
        driver="mariadb"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    const engineSelect = screen.getByTestId('create-table-engine-select');
    fireEvent.click(engineSelect);
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Server Default', 'InnoDB', 'MyISAM']);

    fireEvent.change(screen.getByTestId('create-table-name-input'), {
      target: { value: 'audit_logs' },
    });
    fireEvent.click(screen.getByRole('option', { name: 'MyISAM' }));

    expect(screen.getByTestId('create-table-sql-preview').textContent).toContain(') ENGINE=MyISAM;');
  });

  it('supports SQLite INTEGER default type, AUTOINCREMENT toggle, and searchable type dropdown', () => {
    render(
      <CreateTableModal
        isOpen={true}
        connectionId="conn-sqlite"
        driver="sqlite"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    // Initial id column should show INTEGER (not placeholder '—') and AI checked
    const typeSelect0 = screen.getByTestId('column-type-select-0');
    expect(typeSelect0).toHaveTextContent('INTEGER');
    const aiCheckbox0 = screen.getByTestId('column-ai-checkbox-0') as HTMLInputElement;
    expect(aiCheckbox0).toBeEnabled();
    expect(aiCheckbox0).toBeChecked();

    fireEvent.change(screen.getByTestId('create-table-name-input'), {
      target: { value: 'tasks' },
    });

    const preview = screen.getByTestId('create-table-sql-preview');
    expect(preview.textContent).toContain('"id" INTEGER PRIMARY KEY AUTOINCREMENT');

    // Uncheck AI -> removes AUTOINCREMENT
    fireEvent.click(aiCheckbox0);
    expect(aiCheckbox0).not.toBeChecked();
    expect(preview.textContent).toContain('"id" INTEGER PRIMARY KEY,');
    expect(preview.textContent).not.toContain('AUTOINCREMENT');

    // Re-check AI -> restores AUTOINCREMENT
    fireEvent.click(aiCheckbox0);
    expect(aiCheckbox0).toBeChecked();
    expect(preview.textContent).toContain('"id" INTEGER PRIMARY KEY AUTOINCREMENT');

    // Search and change type of second column ('name') from VARCHAR to TEXT
    const typeSelect1 = screen.getByTestId('column-type-select-1');
    fireEvent.click(typeSelect1);
    const searchInput = screen.getByPlaceholderText('Search...');
    fireEvent.change(searchInput, { target: { value: 'TEXT' } });
    fireEvent.click(screen.getByRole('option', { name: 'TEXT' }));
    expect(typeSelect1).toHaveTextContent('TEXT');

    // Non-PK / non-INTEGER column cannot enable AI in SQLite
    const aiCheckbox1 = screen.getByTestId('column-ai-checkbox-1') as HTMLInputElement;
    expect(aiCheckbox1).toBeDisabled();

    // Unchecking PK on id disables and clears AI
    const pkCheckbox0 = screen.getByTestId('column-pk-checkbox-0') as HTMLInputElement;
    fireEvent.click(pkCheckbox0);
    expect(aiCheckbox0).toBeDisabled();
    expect(aiCheckbox0).not.toBeChecked();
  });
});
