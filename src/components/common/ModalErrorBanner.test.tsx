import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModalErrorBanner, truncateErrorForToast } from './ModalErrorBanner';
import { toast } from 'sonner';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe('truncateErrorForToast', () => {
  it('returns short single-line message unchanged', () => {
    expect(truncateErrorForToast('Connection refused')).toBe('Connection refused');
  });

  it('truncates multi-line message to the first line with ellipsis', () => {
    const msg = 'SQL Import failed at statement 1: syntax error\nStatement: -- long comment\nDROP DATABASE foo';
    expect(truncateErrorForToast(msg)).toBe('SQL Import failed at statement 1: syntax error…');
  });

  it('truncates very long single-line message at maxLength', () => {
    const longMsg = 'A'.repeat(300);
    const result = truncateErrorForToast(longMsg, 100);
    expect(result.length).toBe(101);
    expect(result.endsWith('…')).toBe(true);
  });
});

describe('ModalErrorBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when error is null or empty', () => {
    const { container: c1 } = render(<ModalErrorBanner error={null} />);
    expect(c1.firstChild).toBeNull();

    const { container: c2 } = render(<ModalErrorBanner error="" />);
    expect(c2.firstChild).toBeNull();
  });

  it('renders long error inside a bounded scrollable container with copy button', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    const longError = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}: syntax error`).join('\n');
    render(<ModalErrorBanner error={longError} copyButtonTestId="copy-err-btn" />);

    const messageBox = screen.getByTestId('modal-error-banner-message');
    expect(messageBox.className).toContain('w-full');
    expect(messageBox.className).toContain('max-h-36');
    expect(messageBox.className).toContain('overflow-y-auto');
    expect(messageBox.className).toContain('break-words');
    expect(screen.getByText('Error')).toBeInTheDocument();
    expect(messageBox.textContent).toContain('Line 1: syntax error');
    expect(messageBox.textContent).toContain('Line 80: syntax error');

    fireEvent.click(screen.getByTestId('copy-err-btn'));
    expect(writeText).toHaveBeenCalledWith(longError);
    expect(toast.success).toHaveBeenCalled();
  });

  it('calls onDismiss when dismiss button is provided and clicked', () => {
    const onDismiss = vi.fn();
    render(<ModalErrorBanner error="Something failed" onDismiss={onDismiss} />);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
