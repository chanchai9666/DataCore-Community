import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { JsonTreeView } from './JsonTreeView';

describe('JsonTreeView', () => {
  it('renders JSON primitives correctly', () => {
    const data = {
      name: 'Alice',
      age: 28,
      isAdmin: true,
      bio: null,
    };

    render(<JsonTreeView data={data} />);

    expect(screen.getByText('"name":')).toBeInTheDocument();
    expect(screen.getByText('"Alice"')).toBeInTheDocument();
    expect(screen.getByText('"age":')).toBeInTheDocument();
    expect(screen.getByText('28')).toBeInTheDocument();
    expect(screen.getByText('"isAdmin":')).toBeInTheDocument();
    expect(screen.getByText('true')).toBeInTheDocument();
    expect(screen.getByText('null')).toBeInTheDocument();
  });

  it('allows collapsing and expanding nested objects', () => {
    const data = {
      user: {
        profile: {
          city: 'Bangkok',
        },
      },
    };

    render(<JsonTreeView data={data} />);

    expect(screen.getByText('"city":')).toBeInTheDocument();

    // Find collapse toggle button for "user"
    const toggleButtons = screen.getAllByRole('button', { name: /toggle-node/i });
    expect(toggleButtons.length).toBeGreaterThan(0);

    // Click collapse on top level
    fireEvent.click(toggleButtons[0]);
    // The inner city node should no longer be visible
    expect(screen.queryByText('"city":')).not.toBeInTheDocument();

    // Click expand again
    fireEvent.click(toggleButtons[0]);
    expect(screen.getByText('"city":')).toBeInTheDocument();
  });

  it('uses theme CSS variables instead of hardcoded dark background', () => {
    render(<JsonTreeView data={{ key: 'value' }} />);
    const container = screen.getByTestId('json-tree-view');
    expect(container.style.backgroundColor).toContain('var(--bg-card');
    expect(container.style.backgroundColor).not.toBe('rgb(15, 23, 42)');
  });

  it('paginates large arrays in chunks of 100 and collapses nodes at depth >= 3', () => {
    const bigArray = Array.from({ length: 250 }, (_, i) => `item-${i}`);
    const deep = { a: { b: { c: { hiddenKey: 'deep-val' } } } };

    const { rerender } = render(<JsonTreeView data={bigArray} />);
    expect(screen.getByText('"item-0"')).toBeInTheDocument();
    expect(screen.getByText('"item-99"')).toBeInTheDocument();
    expect(screen.queryByText('"item-100"')).not.toBeInTheDocument();

    const showMoreBtn = screen.getByTestId('json-tree-show-more');
    fireEvent.click(showMoreBtn);
    expect(screen.getByText('"item-100"')).toBeInTheDocument();
    expect(screen.getByText('"item-199"')).toBeInTheDocument();

    rerender(<JsonTreeView data={deep} />);
    expect(screen.queryByText('"hiddenKey":')).not.toBeInTheDocument();
  });
});
