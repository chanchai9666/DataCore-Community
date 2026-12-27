import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import * as Dialog from '@radix-ui/react-dialog';
import { AppSelect, type AppSelectOption } from './AppSelect';

const OPTIONS: AppSelectOption[] = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma', disabled: true },
  { value: 'd', label: 'Delta' },
];

describe('AppSelect', () => {
  it('renders selected option label and opens listbox on click', () => {
    const onChange = vi.fn();
    render(
      <AppSelect
        aria-label="Test Select"
        value="a"
        onChange={onChange}
        options={OPTIONS}
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Test Select' });
    expect(trigger).toHaveTextContent('Alpha');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    const listbox = screen.getByRole('listbox', { name: 'Test Select' });
    expect(listbox).toBeInTheDocument();

    const optA = screen.getByRole('option', { name: 'Alpha' });
    const optB = screen.getByRole('option', { name: 'Beta' });
    expect(optA).toHaveAttribute('aria-selected', 'true');
    expect(optB).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(optB);
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('ignores clicks on disabled options', () => {
    const onChange = vi.fn();
    render(
      <AppSelect
        aria-label="Test Select"
        value="a"
        onChange={onChange}
        options={OPTIONS}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Test Select' }));
    const disabledOpt = screen.getByRole('option', { name: 'Gamma' });
    expect(disabledOpt).toBeDisabled();
    fireEvent.click(disabledOpt);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('supports keyboard navigation skipping disabled options and Escape to close', () => {
    const onChange = vi.fn();
    render(
      <AppSelect
        aria-label="Test Select"
        value="b"
        onChange={onChange}
        options={OPTIONS}
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Test Select' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    // From 'b' (index 1), ArrowDown skips disabled 'c' (index 2) and lands on 'd' (index 3)
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('d');

    // Re-open and press Escape to close
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('supports searchable mode and group headers', () => {
    const onChange = vi.fn();
    const grouped: AppSelectOption[] = [
      { value: 'pg', label: 'PostgreSQL', group: 'SQL' },
      { value: 'mysql', label: 'MySQL', group: 'SQL' },
      { value: 'duck', label: 'DuckDB', group: 'Analytics' },
    ];
    render(
      <AppSelect
        aria-label="Driver"
        value="pg"
        onChange={onChange}
        options={grouped}
        searchable
        searchPlaceholder="Find driver..."
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Driver' }));
    expect(screen.getByText('SQL')).toBeInTheDocument();
    expect(screen.getByText('Analytics')).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText('Find driver...');
    fireEvent.change(searchInput, { target: { value: 'duck' } });
    expect(screen.queryByRole('option', { name: 'PostgreSQL' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'DuckDB' }));
    expect(onChange).toHaveBeenCalledWith('duck');
  });

  it('portals popover inside Radix Dialog so search input remains focusable and usable', () => {
    const onChange = vi.fn();
    render(
      <Dialog.Root open={true}>
        <Dialog.Portal>
          <Dialog.Content aria-label="Modal">
            <Dialog.Title>Modal</Dialog.Title>
            <Dialog.Description>Test</Dialog.Description>
            <AppSelect
              aria-label="Type"
              value="INT"
              onChange={onChange}
              searchable
              searchPlaceholder="Search type..."
              options={[
                { value: 'INT', label: 'INT' },
                { value: 'INTEGER', label: 'INTEGER' },
                { value: 'TEXT', label: 'TEXT' },
              ]}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );

    const trigger = screen.getByRole('combobox', { name: 'Type' });
    fireEvent.click(trigger);

    const dialogEl = screen.getByRole('dialog');
    const listbox = screen.getByRole('listbox', { name: 'Type' });
    expect(dialogEl.contains(listbox)).toBe(true);

    const searchInput = screen.getByPlaceholderText('Search type...');
    fireEvent.change(searchInput, { target: { value: 'text' } });
    expect(screen.queryByRole('option', { name: 'INT' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'TEXT' }));
    expect(onChange).toHaveBeenCalledWith('TEXT');
  });

  it('renders optional leftIcon inside trigger and uses text-xs options for compact sizes', () => {
    const onChange = vi.fn();
    render(
      <AppSelect
        aria-label="Jump"
        size="sm"
        leftIcon={<span data-testid="left-icon">*</span>}
        value="a"
        onChange={onChange}
        options={OPTIONS}
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Jump' });
    const icon = screen.getByTestId('left-icon');
    expect(trigger.contains(icon)).toBe(true);

    fireEvent.click(trigger);
    const optA = screen.getByRole('option', { name: 'Alpha' });
    expect(optA.className).toContain('text-xs');
    expect(optA.className).not.toContain('text-[13px]');
  });
});
