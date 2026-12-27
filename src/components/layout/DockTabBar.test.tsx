import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DockTabBar } from './DockTabBar';
import type { Tab } from '../../types/db';

const makeTabs = (): Tab[] => [
  { id: 'tab-1', title: 'Query 1', type: 'query', connectionId: 'conn-1', autoCommit: true, queryContent: '' },
  { id: 'tab-2', title: 'users', type: 'table', connectionId: 'conn-1', isLoaded: true, autoCommit: true, queryContent: '' },
  { id: 'tab-3', title: 'orders', type: 'table', connectionId: 'conn-1', isLoaded: true, autoCommit: true, queryContent: '' },
];

describe('DockTabBar', () => {
  const baseProps = {
    tabs: makeTabs(),
    activeTabId: 'tab-1',
    connections: [{ id: 'conn-1', name: 'Local DB', driver: 'sqlite' as const, database: 'app.db' }],
    connectedConnectionIds: ['conn-1'],
    hasConnectedDatabase: true,
    sidebarCollapsed: false,
    theme: 'dark' as const,
    onExpandSidebar: vi.fn(),
    onSelectTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseTabs: vi.fn(),
    onTogglePinTab: vi.fn(),
    onReorderTabs: vi.fn(),
    onAddNewQueryTab: vi.fn(),
  };

  it('sets roving tabIndex (0 on active tab, -1 on others) and navigates with ArrowRight/ArrowLeft/Home/End', () => {
    const onSelectTab = vi.fn();
    render(<DockTabBar {...baseProps} onSelectTab={onSelectTab} />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    expect(tabs[2]).toHaveAttribute('tabindex', '-1');

    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(onSelectTab).toHaveBeenCalledWith('tab-2');
    expect(document.activeElement).toBe(tabs[1]);

    fireEvent.keyDown(tabs[1], { key: 'End' });
    expect(onSelectTab).toHaveBeenCalledWith('tab-3');
    expect(document.activeElement).toBe(tabs[2]);

    fireEvent.keyDown(tabs[2], { key: 'ArrowLeft' });
    expect(onSelectTab).toHaveBeenCalledWith('tab-2');
    expect(document.activeElement).toBe(tabs[1]);

    fireEvent.keyDown(tabs[1], { key: 'Home' });
    expect(onSelectTab).toHaveBeenCalledWith('tab-1');
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('exposes aria-expanded on tab switcher button and renders switcher items as buttons', () => {
    const onSelectTab = vi.fn();
    render(<DockTabBar {...baseProps} onSelectTab={onSelectTab} />);

    const switcherBtn = screen.getByTestId('open-tabs-switcher-btn');
    expect(switcherBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(switcherBtn);
    expect(switcherBtn).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByTestId('open-tabs-switcher-menu');
    expect(menu.className).toContain('shadow-[var(--shadow-popover)]');

    const usersOptionBtn = screen.getByRole('button', { name: /users/i });
    expect(usersOptionBtn.tagName).toBe('BUTTON');
    fireEvent.click(usersOptionBtn);
    expect(onSelectTab).toHaveBeenCalledWith('tab-2');
    expect(screen.queryByTestId('open-tabs-switcher-menu')).not.toBeInTheDocument();
  });

  it('uses --pill-active-bg and --pill-active-text for active tab in warm-paper theme instead of bg-accent', () => {
    render(<DockTabBar {...baseProps} theme="warm-paper" />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs[0]).toHaveAttribute('data-active', 'true');
    expect(tabs[0]).toHaveClass('rounded', 'bg-[var(--pill-active-bg)]', 'text-[var(--pill-active-text)]');
    expect(tabs[0]).not.toHaveClass('bg-accent', 'rounded-full');
    expect(tabs[1]).toHaveClass('rounded');
    expect(tabs[1]).not.toHaveClass('rounded-full');
  });
});
