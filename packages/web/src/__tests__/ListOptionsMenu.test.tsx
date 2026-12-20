// ListOptionsMenu — grouping and sort as one menu beside the filter.

import { usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ListOptionsMenu } from '../components/sidebar/ListOptionsMenu.js';
import { SidebarViewMenu } from '../components/SidebarViewMenu.js';
import { useUiStore } from '../stores/uiStore.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

function openMenu(): void {
  fireEvent.click(screen.getByTestId('list-options-trigger'));
}

describe('ListOptionsMenu', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    localStorage.clear();
    useUiStore.setState({ chatSort: 'recent', groupSort: 'same-as-chats', grouping: 'project' });
  });
  afterEach(() => cleanup());

  it('is not part of the filter dropdown', () => {
    render(<SidebarViewMenu />);
    fireEvent.click(screen.getByTestId('sidebar-view-trigger'));
    expect(screen.queryByTestId('list-options-trigger')).toBeNull();
  });

  it('names the current grouping and sort on the trigger', () => {
    render(<ListOptionsMenu />);
    expect(screen.getByTestId('list-options-trigger')).toHaveTextContent('Project · Recent');
  });

  it('lists every order with the current one checked, and persists a pick', () => {
    render(<ListOptionsMenu />);
    openMenu();
    expect(screen.getByTestId('sidebar-chat-sort-recent')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('sidebar-chat-sort-created')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidebar-chat-sort-name'));
    expect(useUiStore.getState().chatSort).toBe('name');
    expect(localStorage.getItem('patch.sidebar.chatSort')).toBe('name');
    expect(useUiStore.getState().groupSort).toBe('same-as-chats');
  });

  it('switches the grouping and persists it', () => {
    render(<ListOptionsMenu />);
    openMenu();
    expect(screen.getByTestId('sidebar-grouping-project')).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByTestId('sidebar-grouping-status'));
    expect(useUiStore.getState().grouping).toBe('status');
    expect(localStorage.getItem('patch.sidebar.grouping')).toBe('status');
  });

  it('closes on Escape', () => {
    render(<ListOptionsMenu />);
    openMenu();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('sidebar-chat-sort-name')).toBeNull();
  });
});
