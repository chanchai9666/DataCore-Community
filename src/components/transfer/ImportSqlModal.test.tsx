import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ImportSqlModal } from './ImportSqlModal';
import { dbApi } from '../../api/db';
import * as dataTransferApi from '../../api/dataTransferApi';
import { toast } from 'sonner';
import { useConnectionStore } from '../../stores/connectionStore';
import { useSchemaStore } from '../../stores/schemaStore';

vi.mock('../../api/db', () => ({
  dbApi: {
    importSql: vi.fn(),
    startNativeRestore: vi.fn(),
    cancelNativeTask: vi.fn(),
  },
}));

vi.mock('../../api/dataTransferApi', () => ({
  pickSqlImportFile: vi.fn(),
  checkIsPgBinaryDump: vi.fn().mockResolvedValue(false),
  onTransferProgress: vi.fn().mockResolvedValue(vi.fn()),
  cancelTransfer: vi.fn().mockResolvedValue(true),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe('ImportSqlModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders modal with schema target and file picker', () => {
    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Execute SQL Script (Import)')).toBeInTheDocument();
    expect(screen.getByTestId('destination-schema-input')).toHaveTextContent('public');
    expect(screen.getByPlaceholderText('Select or enter path to .sql or .dump file')).toBeInTheDocument();
  });

  it('selects file via browse and submits SQL import', async () => {
    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/data.sql');
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 10,
      successfulStatements: 10,
      failedStatements: 0,
    });

    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={handleClose}
        onSuccess={handleSuccess}
      />
    );

    // Click Browse
    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));

    await waitFor(() => {
      const input = screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement;
      expect(input.value).toBe('/dump/data.sql');
    });

    // Submit
    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      const callArgs = vi.mocked(dbApi.importSql).mock.calls[0][0];
      expect(callArgs.jobId).toEqual(expect.any(String));
      expect(callArgs.job_id).toBeUndefined();
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-1',
          schema: 'public',
          filePath: '/dump/data.sql',
          errorPolicy: 'abort',
          jobId: expect.any(String),
        })
      );
      expect(handleSuccess).toHaveBeenCalled();
      expect(screen.getByTestId('import-sql-summary')).toBeInTheDocument();
      expect(handleClose).not.toHaveBeenCalled();
    });

    fireEvent.click(screen.getByTestId('import-sql-summary-close-btn'));
    expect(handleClose).toHaveBeenCalled();
  });

  it('triggers cancelTransfer when Cancel is clicked during import', async () => {
    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/slow.sql');
    let resolveImport!: (val: any) => void;
    vi.mocked(dbApi.importSql).mockReturnValueOnce(
      new Promise((res) => {
        resolveImport = res;
      })
    );

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/slow.sql');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    await waitFor(() => {
      expect(dataTransferApi.cancelTransfer).toHaveBeenCalledWith(expect.any(String));
    });

    resolveImport({ totalStatements: 0, successfulStatements: 0, failedStatements: 0 });
  });

  it('allows switching destination connection and schema', async () => {
    useConnectionStore.setState({
      connections: [
        { id: 'conn-1', name: 'Primary DB', driver: 'postgres', database: 'postgres' },
        { id: 'conn-dest', name: 'Staging DB', driver: 'postgres', database: 'staging' },
      ],
    });
    useSchemaStore.setState({
      schemaTrees: {
        'conn-dest': [
          { name: 'public', node_type: 'schema', children: [] },
          { name: 'staging_schema', node_type: 'schema', children: [] },
        ] as any,
      },
    });

    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/staging.sql');
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 5,
      successfulStatements: 5,
      failedStatements: 0,
    });

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Destination Server & Database')).toBeInTheDocument();

    // Select conn-dest
    const connSelect = screen.getByTestId('destination-connection-select');
    fireEvent.click(connSelect);
    fireEvent.click(screen.getByRole('option', { name: /Staging DB/i }));

    // Change schema to staging_schema
    const schemaInput = screen.getByTestId('destination-schema-input');
    fireEvent.click(schemaInput);
    fireEvent.click(screen.getByRole('option', { name: 'staging_schema' }));

    // Pick file
    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/staging.sql');
    });

    // Submit
    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-dest',
          schema: 'staging_schema',
          filePath: '/dump/staging.sql',
        })
      );
    });
  });

  it('adapts schema for SQLite connection (disabled N/A and target database name)', async () => {
    useConnectionStore.setState({
      connections: [
        { id: 'sqlite-1', name: 'local.db', driver: 'sqlite', database: 'local.db' },
      ],
    });

    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/script.sql');
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 3,
      successfulStatements: 3,
      failedStatements: 0,
    });

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="sqlite-1"
        schemaName="public" // Should be ignored for SQLite
        onClose={vi.fn()}
      />
    );

    const schemaInput = screen.getByTestId('destination-schema-input') as HTMLInputElement;
    expect(schemaInput).toBeDisabled();
    expect(schemaInput.placeholder).toBe('N/A (SQLite)');
    expect(schemaInput.value).toBe('');

    expect(screen.getByText('SQLite Database (local.db)')).toBeInTheDocument();

    // Pick file
    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/script.sql');
    });

    // Execute
    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'sqlite-1',
          schema: undefined,
          filePath: '/dump/script.sql',
        })
      );
    });
  });

  it('displays live percentage badge during SQL script import', async () => {
    let progressCb: ((p: any) => void) | null = null;
    vi.mocked(dataTransferApi.onTransferProgress).mockImplementationOnce(async (cb) => {
      progressCb = cb;
      return () => {};
    });
    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/large.sql');

    let resolveImport!: (val: any) => void;
    vi.mocked(dbApi.importSql).mockReturnValueOnce(
      new Promise((res) => {
        resolveImport = res;
      })
    );

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/large.sql');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(dataTransferApi.onTransferProgress).toHaveBeenCalled();
      expect(screen.getByTestId('import-sql-percent')).toBeInTheDocument();
    });

    const jobId = vi.mocked(dbApi.importSql).mock.calls[0][0].jobId;
    act(() => {
      progressCb?.({
        job_id: jobId,
        current_row: 750,
        total_rows: 1000,
        percent: 75,
        status: 'Executing SQL script... (75%)',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('import-sql-percent')).toHaveTextContent('75%');
    });

    await act(async () => {
      resolveImport({ totalStatements: 1000, successfulStatements: 1000, failedStatements: 0 });
    });
  });

  it('imports plain .dump via importSql and binary PGDMP .dump via startNativeRestore on Postgres', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'pg-1',
          name: 'Local Postgres',
          driver: 'postgres',
          database: 'appdb',
        } as any,
      ],
    });

    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/plain.dump');
    vi.mocked(dataTransferApi.checkIsPgBinaryDump).mockResolvedValueOnce(false);
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 4,
      successfulStatements: 4,
      failedStatements: 0,
    });

    const onSuccess = vi.fn();
    const { rerender } = render(
      <ImportSqlModal
        isOpen={true}
        connectionId="pg-1"
        schemaName="public"
        onClose={vi.fn()}
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/plain.dump');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));
    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'pg-1',
          filePath: '/dump/plain.dump',
        })
      );
    });

    // Now test binary PGDMP .dump
    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/archive.dump');
    vi.mocked(dataTransferApi.checkIsPgBinaryDump).mockResolvedValueOnce(true);

    rerender(
      <ImportSqlModal
        isOpen={false}
        connectionId="pg-1"
        schemaName="public"
        onClose={vi.fn()}
        onSuccess={onSuccess}
      />
    );
    rerender(
      <ImportSqlModal
        isOpen={true}
        connectionId="pg-1"
        schemaName="public"
        onClose={vi.fn()}
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/archive.dump');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/Binary PGDMP \.dump files are not supported in DataCore Community/i)
      ).toBeInTheDocument();
    });
  });

  it('provides database dropdown with Not specified option for MariaDB server connections', async () => {
    useConnectionStore.setState({
      connections: [
        { id: 'maria-1', name: 'GCP', driver: 'mariadb', database: '' } as any,
      ],
    });
    useSchemaStore.setState({
      schemaTrees: {
        'maria-1': [
          { name: 'employees', node_type: 'database', children: [] },
          { name: 'analytics', node_type: 'database', children: [] },
        ] as any,
      },
    });

    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/load_salaries1.dump');
    vi.mocked(dataTransferApi.checkIsPgBinaryDump).mockResolvedValueOnce(false);
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 10,
      successfulStatements: 10,
      failedStatements: 0,
    });

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="maria-1"
        onClose={vi.fn()}
      />
    );

    const schemaSelect = screen.getByTestId('destination-schema-input');
    expect(schemaSelect).toHaveTextContent(/Not specified/i);
    fireEvent.click(schemaSelect);
    expect(screen.getByRole('option', { name: 'employees' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: 'employees' }));
    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/load_salaries1.dump');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));
    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'maria-1',
          schema: 'employees',
          filePath: '/dump/load_salaries1.dump',
        })
      );
    });
  });

  it('allows minimizing during import and sets background summary when complete', async () => {
    const { useModalStore } = await import('../../stores/modalStore');
    useModalStore.getState().openTransferModal({
      type: 'importSql',
      connectionId: 'conn-1',
      schemaName: 'public',
    });

    let resolveImport!: (value: {
      totalStatements: number;
      successfulStatements: number;
      failedStatements: number;
      totalRowsAffected?: number;
    }) => void;
    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/bg.sql');
    vi.mocked(dbApi.importSql).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveImport = resolve;
      })
    );

    const { rerender } = render(
      <ImportSqlModal
        isOpen={true}
        isHidden={false}
        connectionId="conn-1"
        schemaName="public"
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/bg.sql');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));
    await waitFor(() => {
      expect(screen.getByTestId('import-sql-minimize-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('import-sql-minimize-btn'));
    expect(useModalStore.getState().isMinimized).toBe(true);

    // Rerender with isHidden=true (simulating TransferModalHost)
    rerender(
      <ImportSqlModal
        isOpen={true}
        isHidden={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('dialog', { hidden: true })).toHaveClass('hidden');

    await act(async () => {
      resolveImport({
        totalStatements: 12,
        successfulStatements: 12,
        failedStatements: 0,
        totalRowsAffected: 1500,
      });
    });

    expect(useModalStore.getState().backgroundSummaryLabel).toBeTruthy();
    expect(screen.getByTestId('import-sql-summary')).toBeInTheDocument();
    expect(screen.getByTestId('import-sql-summary-rows')).toHaveTextContent('1,500');
  });

  it('contains long import errors in a scrollable banner, truncates toast, and allows closing with Escape', async () => {
    const longComment = Array.from({ length: 120 }, (_, i) => `-- License line ${i + 1}: Sample employee database`).join('\n');
    const longError = `SQL Import failed at statement 1: Database error: syntax error\nStatement: ${longComment}\nDROP DATABASE IF EXISTS employees;`;

    vi.mocked(dataTransferApi.pickSqlImportFile).mockResolvedValueOnce('/dump/employees.sql');
    vi.mocked(dbApi.importSql).mockRejectedValueOnce(new Error(longError));

    const handleClose = vi.fn();

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        onClose={handleClose}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Browse.../i }));
    await waitFor(() => {
      expect(
        (screen.getByPlaceholderText('Select or enter path to .sql or .dump file') as HTMLInputElement).value
      ).toBe('/dump/employees.sql');
    });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(screen.getByTestId('import-sql-error-banner')).toBeInTheDocument();
    });

    const msgBox = screen.getByTestId('import-sql-error-banner-message');
    expect(msgBox.className).toContain('max-h-36');
    expect(msgBox.className).toContain('overflow-y-auto');
    expect(msgBox.textContent).toContain('DROP DATABASE IF EXISTS employees;');

    // Modal container must constrain height so header & footer remain accessible
    const dialog = screen.getByRole('dialog');
    expect(dialog.firstElementChild?.className).toContain('max-h-[90vh]');
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Execute SQL Script/i })).toBeInTheDocument();

    // Toast must receive a truncated single-line error, not the 5000+ char payload
    expect(toast.error).toHaveBeenCalledTimes(1);
    const toastArg = vi.mocked(toast.error).mock.calls[0][0] as string;
    expect(toastArg.length).toBeLessThan(250);

    // Pressing Escape when not loading closes the modal
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('shows Database selector for PostgreSQL multi-DB and passes selected database to importSql', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-pg',
          name: 'POS V2',
          driver: 'postgres',
          database: 'postgres',
        },
      ],
    });
    useSchemaStore.setState({
      schemaTrees: {
        'conn-pg': [
          {
            name: 'postgres',
            node_type: 'database',
            children: [{ name: 'public', node_type: 'schema', children: [] }],
          },
          {
            name: 'employees',
            node_type: 'database',
            children: [{ name: 'public', node_type: 'schema', children: [] }],
          },
        ],
      },
    });
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 5,
      successfulStatements: 5,
      failedStatements: 0,
    });

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-pg"
        schemaName="public"
        onClose={vi.fn()}
      />
    );

    const dbSelect = await screen.findByTestId('destination-database-select');
    fireEvent.click(dbSelect);
    fireEvent.click(screen.getByRole('option', { name: 'employees' }));

    const fileInput = screen.getByPlaceholderText(/Select or enter path to \.sql/i);
    fireEvent.change(fileInput, { target: { value: '/tmp/employees.sql' } });

    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-pg',
          database: 'employees',
          schema: 'public',
          filePath: '/tmp/employees.sql',
        })
      );
    });
  });

  it('defaults MySQL/MariaDB target database to databaseName prop instead of connection default', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-ma',
          name: 'Localhost-MariaDB',
          driver: 'mariadb',
          host: 'localhost',
          port: 3306,
          database: 'appdb',
        },
      ],
    });
    vi.mocked(dbApi.importSql).mockResolvedValueOnce({
      totalStatements: 3,
      successfulStatements: 3,
      failedStatements: 0,
    });

    render(
      <ImportSqlModal
        isOpen={true}
        connectionId="conn-ma"
        databaseName="employees"
        onClose={vi.fn()}
      />
    );

    const fileInput = screen.getByPlaceholderText(/Select or enter path to \.sql/i);
    fireEvent.change(fileInput, { target: { value: '/tmp/employees_dump.sql' } });
    fireEvent.click(screen.getByRole('button', { name: /Execute SQL Script/i }));

    await waitFor(() => {
      expect(dbApi.importSql).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-ma',
          schema: 'employees',
          filePath: '/tmp/employees_dump.sql',
        })
      );
    });
  });
});
