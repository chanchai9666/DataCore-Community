import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ConnectionDialog } from './ConnectionDialog';
import { useConnectionStore } from '../../stores/connectionStore';
import { dbApi } from '../../api/db';
import type { ConnectionConfig } from '../../types/db';
import * as dialogUtils from '../../utils/dialog';

vi.mock('../../utils/dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/dialog')>();
  return {
    ...actual,
    pickSqliteDatabaseFile: vi.fn(),
  };
});

vi.mock('../../api/db', () => ({
  dbApi: {
    testConnection: vi.fn(),
    saveConnection: vi.fn(),
    getConnections: vi.fn(),
    deleteConnection: vi.fn(),
    hasStoredPassword: vi.fn().mockResolvedValue(false),
    deleteStoredPassword: vi.fn().mockResolvedValue(undefined),
    setSessionPassword: vi.fn().mockResolvedValue(undefined),
    clearSessionPassword: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('ConnectionDialog', () => {
  const onClose = vi.fn();
  const onSaved = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [],
      activeConnectionId: null,
      loading: false,
      error: null,
    });
  });

  describe('Modal Rendering and Visibility', () => {
    it('does not render when isOpen is false', () => {
      render(<ConnectionDialog isOpen={false} onClose={onClose} />);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('renders dialog elements when isOpen is true', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText('New Connection')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /test connection/i })).toBeInTheDocument();
    });

    it('renders "Edit Connection" when initialConnection is provided', () => {
      const initial: ConnectionConfig = {
        id: 'conn-1',
        name: 'My Postgres',
        driver: 'postgres',
        host: '192.168.1.100',
        port: 5432,
        database: 'mydb',
        user: 'admin',
      };
      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);
      expect(screen.getByText('Edit Connection')).toBeInTheDocument();
      expect(screen.getByLabelText(/connection name/i)).toHaveValue('My Postgres');
      expect(screen.getByLabelText(/host/i)).toHaveValue('192.168.1.100');
      expect(screen.getByLabelText(/database/i)).toHaveValue('mydb');
      expect(screen.getByLabelText(/user/i)).toHaveValue('admin');
    });
  });

  describe('Driver Switching and Field Display', () => {
    it('defaults to SQLite driver with Database Path field and no Host/Port fields', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);
      expect(screen.getByLabelText(/database path/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/host/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/port/i)).not.toBeInTheDocument();
    });

    it('switches to PostgreSQL tab and displays Host, Port, User, Password, SSL Mode', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      // Switch to PostgreSQL
      const postgresTab = screen.getByRole('tab', { name: /postgres/i });
      fireEvent.click(postgresTab);

      expect(screen.queryByLabelText(/database path/i)).not.toBeInTheDocument();
      expect(screen.getByLabelText(/host/i)).toHaveValue('127.0.0.1');
      expect(screen.getByLabelText(/port/i)).toHaveValue(5432);
      expect(screen.getByLabelText(/user/i)).toHaveValue('postgres');
      expect(screen.getByLabelText(/database/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/remember password/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/remember password/i)).toBeChecked();
      expect(screen.queryByText(/ห้ามเข้าถึงพวงกุญแจ/i)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /show password/i })).toBeInTheDocument();
      expect(screen.getByLabelText(/ssl mode/i)).toBeInTheDocument();
    });

    it('switches to MySQL tab and defaults Host to 127.0.0.1, Port to 3306, and User to root', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      // Switch to MySQL
      const mysqlTab = screen.getByRole('tab', { name: /mysql/i });
      fireEvent.click(mysqlTab);

      expect(screen.getByLabelText(/host/i)).toHaveValue('127.0.0.1');
      expect(screen.getByLabelText(/port/i)).toHaveValue(3306);
      expect(screen.getByLabelText(/user/i)).toHaveValue('root');
      expect(screen.getByLabelText(/database/i)).toBeInTheDocument();
    });

    it('switches back to SQLite tab and restores SQLite-specific fields', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      // Switch to Postgres then back to SQLite
      fireEvent.click(screen.getByRole('tab', { name: /postgres/i }));
      expect(screen.getByLabelText(/host/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /sqlite/i }));
      expect(screen.getByLabelText(/database path/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/host/i)).not.toBeInTheDocument();
    });

    it('provides a Browse button that opens file picker and auto-fills database path and name', async () => {
      vi.mocked(dialogUtils.pickSqliteDatabaseFile).mockResolvedValue('/Users/alice/databases/chinook.db');

      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      const browseBtn = screen.getByRole('button', { name: /browse/i });
      expect(browseBtn).toBeInTheDocument();

      fireEvent.click(browseBtn);

      await waitFor(() => {
        expect(screen.getByLabelText(/database path/i)).toHaveValue('/Users/alice/databases/chinook.db');
      });

      // Name should be auto-suggested since it was empty
      expect(screen.getByLabelText(/connection name/i)).toHaveValue('chinook.db');
    });

    it('sets database path to :memory: when :memory: quick link is clicked', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      const memoryBtn = screen.getByRole('button', { name: /:memory:/i });
      fireEvent.click(memoryBtn);

      expect(screen.getByLabelText(/database path/i)).toHaveValue(':memory:');
    });
  });

  describe('Form Validation', () => {
    it('shows validation errors when saving with empty required fields in SQLite mode', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      const saveButton = screen.getByRole('button', { name: /save/i });
      fireEvent.click(saveButton);

      expect(await screen.findByText(/connection name is required/i)).toBeInTheDocument();
      expect(screen.getByText(/database path is required/i)).toBeInTheDocument();
      expect(dbApi.saveConnection).not.toHaveBeenCalled();
    });

    it('shows validation errors when saving with empty host and database in Postgres mode', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByRole('tab', { name: /postgres/i }));

      // Set name but clear host and leave database empty
      fireEvent.change(screen.getByLabelText(/connection name/i), { target: { value: 'Test PG' } });
      fireEvent.change(screen.getByLabelText(/host/i), { target: { value: '' } });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      expect(await screen.findByText(/host is required/i)).toBeInTheDocument();
      expect(screen.getByText(/database name is required/i)).toBeInTheDocument();
      expect(screen.queryByText(/connection name is required/i)).not.toBeInTheDocument();
      expect(dbApi.saveConnection).not.toHaveBeenCalled();
    });

    it('shows validation error if port is invalid', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByRole('tab', { name: /postgres/i }));
      fireEvent.change(screen.getByLabelText(/connection name/i), { target: { value: 'Test PG' } });
      fireEvent.change(screen.getByLabelText(/database/i), { target: { value: 'mydb' } });
      fireEvent.change(screen.getByLabelText(/port/i), { target: { value: '-1' } });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      expect(await screen.findByText(/port must be a valid positive integer/i)).toBeInTheDocument();
    });
  });

  describe('Test Connection', () => {
    it('validates fields before calling dbApi.testConnection', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      const testBtn = screen.getByRole('button', { name: /test connection/i });
      fireEvent.click(testBtn);

      expect(await screen.findByText(/database path is required/i)).toBeInTheDocument();
      expect(dbApi.testConnection).not.toHaveBeenCalled();
    });

    it('calls dbApi.testConnection and displays latency in green success badge on success', async () => {
      vi.mocked(dbApi.testConnection).mockResolvedValueOnce(14);

      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.change(screen.getByLabelText(/database path/i), {
        target: { value: '/tmp/test.db' },
      });

      const testBtn = screen.getByRole('button', { name: /test connection/i });
      fireEvent.click(testBtn);

      await waitFor(() => {
        expect(dbApi.testConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            driver: 'sqlite',
            database: '/tmp/test.db',
          }),
          ''
        );
      });

      expect(await screen.findByText(/success \(14ms\)/i)).toBeInTheDocument();
      const badge = screen.getByText(/success \(14ms\)/i);
      expect(badge.className).toMatch(/bg-emerald|bg-green|text-emerald|text-green/);
    });

    it('displays error message in red banner/badge on test connection failure', async () => {
      vi.mocked(dbApi.testConnection).mockRejectedValueOnce(new Error('Connection refused: 127.0.0.1:5432'));

      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByRole('tab', { name: /postgres/i }));
      fireEvent.change(screen.getByLabelText(/database/i), { target: { value: 'mydb' } });
      fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'secret123' } });

      const testBtn = screen.getByRole('button', { name: /test connection/i });
      fireEvent.click(testBtn);

      await waitFor(() => {
        expect(dbApi.testConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            driver: 'postgres',
            host: '127.0.0.1',
            port: 5432,
            database: 'mydb',
            user: 'postgres',
          }),
          'secret123'
        );
      });

      expect(await screen.findByText(/connection refused: 127\.0\.0\.1:5432/i)).toBeInTheDocument();
    });
  });

  describe('Save Connection and Store Integration', () => {
    it('saves a valid SQLite connection and closes the dialog', async () => {
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(<ConnectionDialog isOpen={true} onClose={onClose} onSaved={onSaved} />);

      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Local SQLite' },
      });
      fireEvent.change(screen.getByLabelText(/folder/i), {
        target: { value: 'Development' },
      });
      fireEvent.change(screen.getByLabelText(/database path/i), {
        target: { value: ':memory:' },
      });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Local SQLite',
            driver: 'sqlite',
            database: ':memory:',
            folder: 'Development',
          }),
          ''
        );
      });

      expect(useConnectionStore.getState().connections).toHaveLength(1);
      expect(useConnectionStore.getState().connections[0].name).toBe('Local SQLite');
      expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'Local SQLite' }), true);
      expect(onClose).toHaveBeenCalled();
    });

    it('passes autoConnect=false when "Connect immediately after saving" is unchecked', async () => {
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(<ConnectionDialog isOpen={true} onClose={onClose} onSaved={onSaved} />);

      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Manual SQLite' },
      });
      fireEvent.change(screen.getByLabelText(/database path/i), {
        target: { value: ':memory:' },
      });

      const autoConnectCheckbox = screen.getByLabelText(/connect immediately after saving/i);
      expect(autoConnectCheckbox).toBeChecked();
      fireEvent.click(autoConnectCheckbox);
      expect(autoConnectCheckbox).not.toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'Manual SQLite' }), false);
      });
    });

    it('saves PostgreSQL connection with password through connection store', async () => {
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByRole('tab', { name: /postgres/i }));

      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Production Postgres' },
      });
      fireEvent.change(screen.getByLabelText(/database/i), {
        target: { value: 'analytics' },
      });
      fireEvent.change(screen.getByLabelText(/^password$/i), {
        target: { value: 'pgpass' },
      });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Production Postgres',
            driver: 'postgres',
            host: '127.0.0.1',
            port: 5432,
            database: 'analytics',
            user: 'postgres',
            ssl_mode: 'require',
          }),
          'pgpass'
        );
      });

      expect(onClose).toHaveBeenCalled();
    });

    it('preserves and transmits custom sslMode when testing and saving connection', async () => {
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();
      vi.mocked(dbApi.testConnection).mockResolvedValueOnce(42);

      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByRole('tab', { name: /postgres/i }));
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Secure PG' },
      });
      fireEvent.change(screen.getByLabelText(/database/i), {
        target: { value: 'secure_db' },
      });
      fireEvent.click(screen.getByLabelText(/ssl mode/i));
      fireEvent.click(screen.getByRole('option', { name: /prefer/i }));

      // Test connection sends ssl_mode (canonical snake_case only, no duplicate camelCase alias)
      fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
      await waitFor(() => {
        expect(dbApi.testConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            ssl_mode: 'prefer',
          }),
          ''
        );
        const calls = vi.mocked(dbApi.testConnection).mock.calls;
        const sentConfig = calls[calls.length - 1]?.[0] as unknown as Record<string, unknown>;
        expect(sentConfig).not.toHaveProperty('sslMode');
        expect(sentConfig).not.toHaveProperty('autoReconnect');
        expect(sentConfig).not.toHaveProperty('readOnly');
      });

      // Save sends ssl_mode (canonical snake_case only)
      fireEvent.click(screen.getByRole('button', { name: /save/i }));
      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Secure PG',
            ssl_mode: 'prefer',
          }),
          ''
        );
      });
    });

    it('preserves existing keychain password (passes undefined) when editing without changing password', async () => {
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      const initial: ConnectionConfig = {
        id: 'conn-pg-1',
        name: 'Existing Postgres',
        driver: 'postgres',
        host: '10.0.0.1',
        port: 5432,
        database: 'proddb',
        user: 'produser',
      };

      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);

      // Modify the name, leave password blank
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Updated Postgres' },
      });

      await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'conn-pg-1',
            name: 'Updated Postgres',
            driver: 'postgres',
            database: 'proddb',
          }),
          undefined
        );
      });

      expect(onClose).toHaveBeenCalled();
    });

    it('passes new password when editing an existing connection with changed password', async () => {
      vi.mocked(dbApi.hasStoredPassword).mockResolvedValueOnce(true);
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      const initial: ConnectionConfig = {
        id: 'conn-pg-1',
        name: 'Existing Postgres',
        driver: 'postgres',
        host: '10.0.0.1',
        port: 5432,
        database: 'proddb',
        user: 'produser',
      };

      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);

      fireEvent.change(screen.getByLabelText(/^password$/i), {
        target: { value: 'new-secret-password' },
      });

      await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'conn-pg-1',
            name: 'Existing Postgres',
          }),
          'new-secret-password'
        );
      });

      expect(onClose).toHaveBeenCalled();
    });

    it('supports password visibility toggle and remembers password by default', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      // Switch to PostgreSQL
      fireEvent.click(screen.getByRole('tab', { name: /postgresql/i }));

      const passwordInput = screen.getByLabelText(/^password$/i) as HTMLInputElement;
      expect(passwordInput.type).toBe('password');

      // Toggle show password
      const toggleBtn = screen.getByRole('button', { name: /show password/i });
      fireEvent.click(toggleBtn);
      expect(passwordInput.type).toBe('text');

      fireEvent.change(passwordInput, { target: { value: 'manual-100-pass' } });
      expect(passwordInput.value).toBe('manual-100-pass');

      const rememberCheckbox = screen.getByLabelText(/remember password/i);
      expect(rememberCheckbox).toBeChecked();
    });

    it('deletes stored password from keychain when remember password checkbox is unchecked', async () => {
      vi.mocked(dbApi.hasStoredPassword).mockResolvedValueOnce(true);
      const initial: ConnectionConfig = {
        id: 'conn-pg-2',
        name: 'Postgres Without Saved Pass',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'testdb',
        user: 'postgres',
      };

      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);

      await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());
      const rememberCheckbox = screen.getByLabelText(/remember password/i);
      expect(rememberCheckbox).toBeChecked();

      fireEvent.click(rememberCheckbox);
      expect(rememberCheckbox).not.toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.deleteStoredPassword).toHaveBeenCalledWith('conn-pg-2');
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'conn-pg-2',
          }),
          undefined
        );
      });
    });

    it('aborts save and surfaces error when deleting stored password from vault fails', async () => {
      vi.mocked(dbApi.hasStoredPassword).mockResolvedValueOnce(true);
      vi.mocked(dbApi.deleteStoredPassword).mockRejectedValueOnce(new Error('Vault is locked'));
      const initial: ConnectionConfig = {
        id: 'conn-pg-del-fail',
        name: 'Postgres Vault Fail',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'testdb',
        user: 'postgres',
      };

      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);

      await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());
      const rememberCheckbox = screen.getByLabelText(/remember password/i);
      fireEvent.click(rememberCheckbox);

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.deleteStoredPassword).toHaveBeenCalledWith('conn-pg-del-fail');
        expect(dbApi.saveConnection).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByText(/Vault is locked/i)).toBeInTheDocument();
      });
    });

    it('stores password in session RAM memory when remember password is unchecked', async () => {
      vi.mocked(dbApi.hasStoredPassword).mockResolvedValueOnce(true);
      const initial: ConnectionConfig = {
        id: 'conn-pg-ram',
        name: 'Postgres RAM Session Only',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'testdb',
        user: 'postgres',
      };

      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);

      const passwordInput = screen.getByLabelText(/^password/i);
      fireEvent.change(passwordInput, { target: { value: 'ram-secret-pass' } });

      await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());
      const rememberCheckbox = screen.getByLabelText(/remember password/i);
      fireEvent.click(rememberCheckbox); // uncheck
      expect(rememberCheckbox).not.toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.deleteStoredPassword).toHaveBeenCalledWith('conn-pg-ram');
        expect(dbApi.setSessionPassword).toHaveBeenCalledWith('conn-pg-ram', 'ram-secret-pass');
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'conn-pg-ram' }),
          undefined
        );
      });
    });

    it('saves connection with timeout and auto-reconnect', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      // Switch to PostgreSQL
      fireEvent.click(screen.getByRole('tab', { name: /postgresql/i }));

      // Fill basic info
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Secure Prod PG' },
      });
      fireEvent.change(screen.getByLabelText(/database \*/i), {
        target: { value: 'secure_prod' },
      });

      // Switch to Advanced subtab
      fireEvent.click(screen.getByRole('tab', { name: /advanced/i }));
      fireEvent.change(screen.getByLabelText(/connection timeout/i), {
        target: { value: '30' },
      });

      // Save
      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Secure Prod PG',
            driver: 'postgres',
            database: 'secure_prod',
            timeout_seconds: 30,
            auto_reconnect: true,
          }),
          expect.anything()
        );
        const calls = vi.mocked(dbApi.saveConnection).mock.calls;
        const sentConfig = calls[calls.length - 1]?.[0] as unknown as Record<string, unknown>;
        expect(sentConfig).not.toHaveProperty('timeoutSeconds');
        expect(sentConfig).not.toHaveProperty('autoReconnect');
      });
    });
  });

  describe('Read-Only Mode', () => {
    it('renders Read-Only Mode checkbox', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);
      const readOnlyCheckbox = screen.getByLabelText(/read-only mode/i);

      expect(readOnlyCheckbox).toBeInTheDocument();
      expect(readOnlyCheckbox).not.toBeChecked();
    });

    it('populates read-only mode from initialConnection', () => {
      const initial: ConnectionConfig = {
        id: 'conn-prod',
        name: 'Production Main',
        driver: 'postgres',
        host: '10.0.0.1',
        port: 5432,
        database: 'prod_db',
        readOnly: true,
      };

      render(<ConnectionDialog isOpen={true} onClose={onClose} initialConnection={initial} />);
      const readOnlyCheckbox = screen.getByLabelText(/read-only mode/i) as HTMLInputElement;

      expect(readOnlyCheckbox.checked).toBe(true);
    });

    it('saves connection with read-only mode', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} onSaved={onSaved} />);

      // Fill basic required SQLite config
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'ReadOnly SQLite' },
      });
      fireEvent.change(screen.getByLabelText(/database path/i), {
        target: { value: ':memory:' },
      });

      fireEvent.click(screen.getByLabelText(/read-only mode/i));

      // Click save
      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'ReadOnly SQLite',
            driver: 'sqlite',
            database: ':memory:',
            read_only: true,
          }),
          expect.anything()
        );
      });
    });
  });

  describe('Close and Cancel Actions', () => {
    it('calls onClose when Cancel button is clicked', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);
      fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
      expect(onClose).toHaveBeenCalled();
    });

    it('calls onClose when Escape key is pressed', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });

    it('calls onClose when backdrop is clicked', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);
      const backdrop = screen.getByTestId('connection-dialog-backdrop');
      fireEvent.click(backdrop);
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('Optional Database (MySQL / MSSQL) and MariaDB Support', () => {
    it('switches to MariaDB tab with MySQL-compatible defaults and optional database label', () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      const mariaTab = screen.getByRole('tab', { name: /mariadb/i });
      fireEvent.click(mariaTab);

      expect(mariaTab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByLabelText(/host/i)).toHaveValue('127.0.0.1');
      expect(screen.getByLabelText(/port/i)).toHaveValue(3306);
      expect(screen.getByLabelText(/user/i)).toHaveValue('root');
      expect(screen.getByLabelText(/database \(optional\)/i)).toHaveValue('');
    });

    it('tests and saves MySQL connection without specifying a database name', async () => {
      vi.mocked(dbApi.testConnection).mockResolvedValueOnce(9);
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(<ConnectionDialog isOpen={true} onClose={onClose} onSaved={onSaved} />);

      fireEvent.click(screen.getByRole('tab', { name: /mysql/i }));
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'MySQL Server Root' },
      });

      fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
      await waitFor(() => {
        expect(dbApi.testConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            driver: 'mysql',
            host: '127.0.0.1',
            port: 3306,
            database: '',
            user: 'root',
          }),
          ''
        );
      });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));
      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'MySQL Server Root',
            driver: 'mysql',
            database: '',
          }),
          ''
        );
      });
      expect(onClose).toHaveBeenCalled();
    });

    it('tests and saves MariaDB connection without specifying a database name', async () => {
      vi.mocked(dbApi.testConnection).mockResolvedValueOnce(11);
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(<ConnectionDialog isOpen={true} onClose={onClose} onSaved={onSaved} />);

      fireEvent.click(screen.getByRole('tab', { name: /mariadb/i }));
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Local MariaDB' },
      });
      fireEvent.change(screen.getByLabelText(/^password$/i), {
        target: { value: 'mariapass' },
      });

      fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
      await waitFor(() => {
        expect(dbApi.testConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            driver: 'mariadb',
            host: '127.0.0.1',
            port: 3306,
            database: '',
            user: 'root',
          }),
          'mariapass'
        );
      });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));
      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Local MariaDB',
            driver: 'mariadb',
            database: '',
          }),
          'mariapass'
        );
      });
      expect(onClose).toHaveBeenCalled();
    });

    it('tests and saves MSSQL connection without specifying a database name', async () => {
      vi.mocked(dbApi.testConnection).mockResolvedValueOnce(18);
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(<ConnectionDialog isOpen={true} onClose={onClose} onSaved={onSaved} />);

      fireEvent.click(screen.getByRole('tab', { name: /mssql/i }));
      expect(screen.getByLabelText(/port/i)).toHaveValue(1433);
      expect(screen.getByLabelText(/user/i)).toHaveValue('sa');
      expect(screen.getByLabelText(/database \(optional\)/i)).toHaveValue('');

      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'MSSQL Instance' },
      });

      fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
      await waitFor(() => {
        expect(dbApi.testConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            driver: 'mssql',
            host: '127.0.0.1',
            port: 1433,
            database: '',
            user: 'sa',
          }),
          ''
        );
      });

      fireEvent.click(screen.getByRole('button', { name: /save/i }));
      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'MSSQL Instance',
            driver: 'mssql',
            database: '',
          }),
          ''
        );
      });
      expect(onClose).toHaveBeenCalled();
    });

    it('edits an existing MariaDB connection with empty database cleanly', async () => {
      vi.mocked(dbApi.hasStoredPassword).mockResolvedValueOnce(false);
      vi.mocked(dbApi.saveConnection).mockResolvedValueOnce();

      render(
        <ConnectionDialog
          isOpen={true}
          onClose={onClose}
          initialConnection={{
            id: 'maria-edit-1',
            name: 'Staging MariaDB',
            driver: 'mariadb',
            host: '10.0.0.10',
            port: 3307,
            database: '',
            user: 'admin',
            ssl_mode: 'require',
          }}
        />
      );

      expect(screen.getByRole('tab', { name: /mariadb/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByLabelText(/host/i)).toHaveValue('10.0.0.10');
      expect(screen.getByLabelText(/port/i)).toHaveValue(3307);
      expect(screen.getByLabelText(/database \(optional\)/i)).toHaveValue('');

      await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: /save/i }));
      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'maria-edit-1',
            driver: 'mariadb',
            database: '',
          }),
          undefined
        );
      });
    });

    it('supports compatibility preset, charset override, and SSL disabled security warning', async () => {
      render(<ConnectionDialog isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByRole('tab', { name: /mysql/i }));
      fireEvent.change(screen.getByLabelText(/connection name/i), {
        target: { value: 'Legacy MySQL 5.1' },
      });
      fireEvent.change(screen.getByLabelText(/host/i), { target: { value: '127.0.0.1' } });
      fireEvent.change(screen.getByLabelText(/username/i), { target: { value: 'root' } });

      // Opt-in SSL Disable shows security warning
      fireEvent.click(screen.getByLabelText(/ssl mode/i));
      fireEvent.click(screen.getByRole('option', { name: /disable \(plaintext/i }));
      expect(screen.getByTestId('ssl-disable-warning')).toBeInTheDocument();

      // Switch to Advanced tab and set Compatibility Mode + Charset
      fireEvent.click(screen.getByRole('tab', { name: /advanced/i }));
      fireEvent.click(screen.getByLabelText(/compatibility mode/i));
      fireEvent.click(screen.getByRole('option', { name: /mysql 5\.0/i }));
      fireEvent.click(screen.getByLabelText(/connection charset/i));
      fireEvent.click(screen.getByRole('option', { name: /^latin1$/i }));

      fireEvent.click(screen.getByRole('button', { name: /save/i }));
      await waitFor(() => {
        expect(dbApi.saveConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            driver: 'mysql',
            ssl_mode: 'disable',
            compatibility_preset: 'mysql_5_0',
            charset: 'latin1',
          }),
          ''
        );
      });
    });
  });
});
