import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AppErrorBoundary } from './AppErrorBoundary';

function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('Simulated render crash');
  }
  return <div data-testid="healthy-child">Healthy Content</div>;
}

describe('AppErrorBoundary', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('catches render errors, displays scope and error message, and recovers on Try Again', () => {
    let shouldThrow = true;
    const onReset = vi.fn(() => {
      shouldThrow = false;
    });

    const { rerender } = render(
      <AppErrorBoundary scopeLabel="users" onReset={onReset}>
        <ThrowingChild shouldThrow={shouldThrow} />
      </AppErrorBoundary>
    );

    expect(screen.getByTestId('app-error-boundary')).toBeInTheDocument();
    expect(screen.getByText(/users/)).toBeInTheDocument();
    expect(screen.getByText('Simulated render crash')).toBeInTheDocument();

    shouldThrow = false;
    rerender(
      <AppErrorBoundary scopeLabel="users" onReset={onReset}>
        <ThrowingChild shouldThrow={false} />
      </AppErrorBoundary>
    );

    fireEvent.click(screen.getByTestId('error-boundary-retry-btn'));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('healthy-child')).toBeInTheDocument();
  });
});
