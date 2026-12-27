import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContextSubmenu } from './ContextSubmenu';

describe('ContextSubmenu', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 768 });
  });

  it('keeps children mounted and toggles open state on hover and click', () => {
    const onOpenChange = vi.fn();
    render(
      <ContextSubmenu
        icon={<span>I</span>}
        label="Query & DDL"
        testId="submenu-trigger"
        isOpen={false}
        onOpenChange={onOpenChange}
      >
        <button type="button" data-testid="submenu-child">
          Query Table
        </button>
      </ContextSubmenu>
    );

    expect(screen.getByTestId('submenu-child')).toBeInTheDocument();

    const trigger = screen.getByTestId('submenu-trigger');
    fireEvent.mouseEnter(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(true);

    fireEvent.mouseLeave(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('flips left and up when near right and bottom viewport edges', () => {
    const onOpenChange = vi.fn();
    const { container } = render(
      <ContextSubmenu
        icon={<span>I</span>}
        label="Danger Zone"
        testId="submenu-trigger"
        isOpen={true}
        onOpenChange={onOpenChange}
      >
        <button type="button">Drop Table</button>
      </ContextSubmenu>
    );

    const wrapper = container.firstChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 780,
      right: 980,
      top: 700,
      bottom: 730,
      width: 200,
      height: 30,
      x: 780,
      y: 700,
      toJSON: () => {},
    });

    fireEvent.mouseEnter(wrapper);

    const panel = screen.getByRole('menu');
    expect(panel).toHaveAttribute('data-flip-left', 'true');
    expect(panel).toHaveAttribute('data-flip-up', 'true');
  });

  it('opens to right and down when there is plenty of viewport space', () => {
    const onOpenChange = vi.fn();
    const { container } = render(
      <ContextSubmenu
        icon={<span>I</span>}
        label="Manage Table"
        testId="submenu-trigger"
        isOpen={true}
        onOpenChange={onOpenChange}
      >
        <button type="button">Rename Table</button>
      </ContextSubmenu>
    );

    const wrapper = container.firstChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      right: 250,
      top: 100,
      bottom: 130,
      width: 200,
      height: 30,
      x: 50,
      y: 100,
      toJSON: () => {},
    });

    fireEvent.mouseEnter(wrapper);

    const panel = screen.getByRole('menu');
    expect(panel).toHaveAttribute('data-flip-left', 'false');
    expect(panel).toHaveAttribute('data-flip-up', 'false');
    expect(panel.className).toContain('w-max');
    expect(panel.className).toContain('whitespace-nowrap');
  });
});
