import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SqlErrorCallout } from './SqlErrorCallout';

describe('SqlErrorCallout', () => {
  const sampleError = {
    errorType: 'Syntax Error',
    cleanMessage: 'syntax error at or near "FROM"',
    originalMessage: 'ERROR: syntax error at or near "FROM"',
    line: 2,
    column: 8,
  };

  it('uses dark error palette for midnight-cassette theme', () => {
    render(
      <SqlErrorCallout
        error={sampleError}
        theme="midnight-cassette"
        onDismiss={vi.fn()}
      />
    );

    const callout = screen.getByTestId('sql-error-callout');
    expect(callout.style.backgroundColor).toBe('rgb(43, 21, 23)');
  });

  it('uses light error palette for light theme', () => {
    render(
      <SqlErrorCallout
        error={sampleError}
        theme="light"
        onDismiss={vi.fn()}
      />
    );

    const callout = screen.getByTestId('sql-error-callout');
    expect(callout.style.backgroundColor).toBe('rgb(254, 242, 242)');
  });
});
