import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { IdleDisconnectModal } from './IdleDisconnectModal';
import * as dbApi from '../../api/db';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: string | { defaultValue?: string }) =>
      typeof opts === 'string' ? opts : opts?.defaultValue ?? _key,
  }),
}));

describe('IdleDisconnectModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders current minutes and saves preset selection via IPC', async () => {
    const spy = vi.spyOn(dbApi, 'setIdleDisconnectMinutes').mockResolvedValue(15);
    const onUpdated = vi.fn();
    const onClose = vi.fn();

    render(
      <IdleDisconnectModal
        isOpen={true}
        currentMinutes={0}
        onClose={onClose}
        onUpdated={onUpdated}
      />
    );

    const input = screen.getByTestId('idle-disconnect-minutes-input') as HTMLInputElement;
    expect(input.value).toBe('0');

    fireEvent.click(screen.getByTestId('idle-preset-15'));
    expect(input.value).toBe('15');

    fireEvent.click(screen.getByTestId('idle-disconnect-save-btn'));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith(15);
      expect(onUpdated).toHaveBeenCalledWith(15);
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('disables save when value exceeds 1440 minutes', () => {
    render(
      <IdleDisconnectModal
        isOpen={true}
        currentMinutes={30}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
      />
    );

    const input = screen.getByTestId('idle-disconnect-minutes-input');
    fireEvent.change(input, { target: { value: '2000' } });

    const saveBtn = screen.getByTestId('idle-disconnect-save-btn') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });

  it('closes on Escape when idle, blocks Escape while saving, and traps Tab focus', async () => {
    let resolveSave!: (val: number) => void;
    vi.spyOn(dbApi, 'setIdleDisconnectMinutes').mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolveSave = resolve;
        })
    );
    const onClose = vi.fn();

    render(
      <IdleDisconnectModal
        isOpen={true}
        currentMinutes={15}
        onClose={onClose}
        onUpdated={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog');
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    const saveBtn = screen.getByTestId('idle-disconnect-save-btn');
    const origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get() {
        return document.body;
      },
    });

    try {
      saveBtn.focus();
      fireEvent.keyDown(document, { key: 'Tab' });
      expect(document.activeElement).toBe(closeBtn);

      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(saveBtn);

      // Escape closes when not saving
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);

      // Trigger saving state and verify Escape is blocked
      fireEvent.click(saveBtn);
      await waitFor(() => expect((saveBtn as HTMLButtonElement).disabled).toBe(true));

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);

      resolveSave(15);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      expect(dialog).toBeDefined();
    } finally {
      if (origOffsetParent) {
        Object.defineProperty(HTMLElement.prototype, 'offsetParent', origOffsetParent);
      } else {
        delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
      }
    }
  });
});
