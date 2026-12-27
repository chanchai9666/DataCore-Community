import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ExecuteProcedureModal } from './ExecuteProcedureModal';
import { dbApi } from '../../api/db';
import { useConnectionStore } from '../../stores/connectionStore';
import { openQueryTab } from '../sidebar/tabHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: string | { defaultValue?: string }) =>
      typeof opts === 'string' ? opts : opts?.defaultValue ?? _key,
  }),
}));

vi.mock('../../api/db', () => ({
  dbApi: {
    getRoutineParameters: vi.fn(),
  },
}));

vi.mock('../sidebar/tabHelpers', () => ({
  openQueryTab: vi.fn(),
}));

describe('ExecuteProcedureModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-1',
          name: 'MySQL Local',
          driver: 'mysql',
          database: 'employess',
          readOnly: false,
        },
      ],
    });
  });

  it('loads parameters, builds live SQL preview, and opens auto-run tab on Execute', async () => {
    vi.mocked(dbApi.getRoutineParameters).mockResolvedValueOnce([
      { name: 'p_id', dataType: 'int', mode: 'IN', ordinalPosition: 1 },
      { name: 'p_out', dataType: 'varchar(50)', mode: 'OUT', ordinalPosition: 2 },
    ]);

    const onClose = vi.fn();
    render(
      <ExecuteProcedureModal
        isOpen={true}
        connectionId="conn-1"
        procedureName="get_emp"
        databaseName="employess"
        driver="mysql"
        onClose={onClose}
      />
    );

    const input = await screen.findByTestId('proc-param-input-p_id');
    fireEvent.change(input, { target: { value: '1001' } });

    const preview = screen.getByTestId('execute-procedure-sql-preview');
    expect(preview.textContent).toContain('CALL `employess`.`get_emp`(1001, @p_out);');
    expect(preview.textContent).toContain('SELECT @p_out AS `p_out`;');

    fireEvent.click(screen.getByTestId('execute-procedure-submit-btn'));
    expect(openQueryTab).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'conn-1',
        databaseName: 'employess',
        driver: 'mysql',
        autoRun: true,
      })
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('disables Execute button in read-only mode while allowing Open in Editor', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-ro',
          name: 'ReadOnly MySQL',
          driver: 'mysql',
          database: 'employess',
          readOnly: true,
        },
      ],
    });
    vi.mocked(dbApi.getRoutineParameters).mockResolvedValueOnce([]);

    const onClose = vi.fn();
    render(
      <ExecuteProcedureModal
        isOpen={true}
        connectionId="conn-ro"
        procedureName="list_emp"
        databaseName="employess"
        driver="mysql"
        onClose={onClose}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('execute-procedure-readonly-warning')).toBeInTheDocument();
    });
    expect(screen.getByTestId('execute-procedure-submit-btn')).toBeDisabled();

    fireEvent.click(screen.getByTestId('execute-procedure-open-editor-btn'));
    expect(openQueryTab).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'conn-ro',
        initialQuery: 'CALL `employess`.`list_emp`();',
      })
    );
  });
});
