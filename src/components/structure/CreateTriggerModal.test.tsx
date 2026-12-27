import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CreateTriggerModal } from './CreateTriggerModal';
import { dbApi } from '../../api/db';

vi.mock('../../api/db', () => ({
  dbApi: {
    executeDirectQuery: vi.fn(),
  },
}));

vi.mock('../sidebar/tabHelpers', () => ({
  openQueryTab: vi.fn(),
}));

describe('CreateTriggerModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders dialog a11y attributes and closes on Escape', () => {
    const onClose = vi.fn();
    render(
      <CreateTriggerModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        availableTables={['users']}
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('submits CREATE TRIGGER SQL when valid', async () => {
    vi.mocked(dbApi.executeDirectQuery).mockResolvedValue({
      columns: [],
      rows: [],
      execution_time_ms: 2,
    });
    const onClose = vi.fn();
    const onSuccess = vi.fn();

    render(
      <CreateTriggerModal
        isOpen={true}
        connectionId="conn-1"
        schemaName="public"
        driver="postgres"
        availableTables={['users']}
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('create-trigger-name-input'), {
      target: { value: 'trg_audit' },
    });
    fireEvent.click(screen.getByTestId('create-trigger-submit-btn'));

    await waitFor(() => {
      expect(dbApi.executeDirectQuery).toHaveBeenCalledTimes(1);
      expect(onSuccess).toHaveBeenCalledWith('trg_audit');
      expect(onClose).toHaveBeenCalled();
    });
  });
});
