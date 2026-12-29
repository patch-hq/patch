// Settings → Chats: the account, and the order of projects.
import { requirePreferences, useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SettingsPageFrame, spySave } from './helpers/settingsFrame.js';
import { loadShared } from './sharedHelpers.js';

describe('Settings → Chats → Account', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('offers Automatic and every Claude account by label, and writes the choice', () => {
    const spy = spySave();
    loadShared({
      settings: { backgroundAccount: 'auto' },
      secrets: {
        claude: [
          { id: 'a1', label: 'Personal', connected: true },
          { id: 'a2', label: 'Max', connected: true },
          {
            id: 'b1',
            label: 'Work Bedrock',
            connected: true,
            auto: false,
            bedrock: {
              hostId: 'd1',
              awsProfile: 'work-bedrock',
              awsRegion: 'eu-west-2',
              regionPrefix: 'auto',
              monthlyCapUsd: 100,
              spentUsd: 0,
              spentMonth: '2026-11',
            },
          },
        ],
      },
    });
    render(<SettingsPageFrame pageId="chats" />);
    const select = screen.getByTestId('background-account-select') as HTMLSelectElement;
    expect(screen.getByTestId('background-account')).toHaveTextContent('Account');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['auto', 'Automatic'],
      ['a1', 'Personal'],
      ['a2', 'Max'],
      ['b1', 'Work Bedrock'],
    ]);
    expect(select.value).toBe('auto');
    fireEvent.change(select, { target: { value: 'b1' } });
    expect(spy).toHaveBeenCalledWith({ backgroundAccount: 'b1' });
  });

  it('shows the account the setting names', () => {
    loadShared({
      settings: { backgroundAccount: 'a2' },
      secrets: {
        claude: [
          { id: 'a1', label: 'Personal', connected: true },
          { id: 'a2', label: 'Max', connected: true },
        ],
      },
    });
    expect(requirePreferences().backgroundAccount).toBe('a2');
    render(<SettingsPageFrame pageId="chats" />);
    expect((screen.getByTestId('background-account-select') as HTMLSelectElement).value).toBe('a2');
  });
});

describe('Settings → Chats → Order projects by', () => {
  beforeEach(() => {
    localStorage.clear();
    useListViewStore.setState({ chatSort: 'recent', groupSort: 'same-as-chats' });
  });
  afterEach(() => cleanup());

  it('defaults to following the chats and persists a change', () => {
    render(<SettingsPageFrame pageId="chats" />);
    const select = screen.getByTestId('group-sort-select') as HTMLSelectElement;
    expect(select.value).toBe('same-as-chats');
    fireEvent.change(select, { target: { value: 'name' } });
    expect(useListViewStore.getState().groupSort).toBe('name');
  });
});
