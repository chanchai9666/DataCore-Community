import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { EditorToolbar } from './EditorToolbar';

describe('EditorToolbar live elapsed timer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const baseProps = {
    isRunning: false,
    autoCommit: true,
    onRun: vi.fn(),
    onCancel: vi.fn(),
    onToggleAutoCommit: vi.fn(),
    onCommit: vi.fn(),
    onRollback: vi.fn(),
  };

  it('renders a live ticking elapsed timer in 0.0s format while running and cleans up on stop/unmount', () => {
    vi.useFakeTimers();
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    const { rerender, unmount } = render(<EditorToolbar {...baseProps} isRunning={true} />);

    expect(screen.getByTestId('running-spinner')).toBeInTheDocument();
    expect(screen.getByTestId('elapsed-timer')).toHaveTextContent('0.0s');

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.getByTestId('elapsed-timer')).toHaveTextContent('1.2s');

    rerender(<EditorToolbar {...baseProps} isRunning={false} />);
    expect(screen.queryByTestId('elapsed-timer')).not.toBeInTheDocument();
    expect(clearIntervalSpy).toHaveBeenCalled();

    rerender(<EditorToolbar {...baseProps} isRunning={true} />);
    expect(screen.getByTestId('elapsed-timer')).toHaveTextContent('0.0s');

    const callsBeforeUnmount = clearIntervalSpy.mock.calls.length;
    unmount();
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(callsBeforeUnmount);
  });

  it('uses bg-accent and text-accent-fg classes on Run button when connected so theme CSS rules apply', () => {
    render(<EditorToolbar {...baseProps} isConnected={true} isRunning={false} />);

    const runBtn = screen.getByTestId('run-query-btn');
    expect(runBtn).toHaveClass('bg-accent', 'text-accent-fg');
    expect(runBtn.style.backgroundColor).toBe('');
  });
});
