// Settings search (spec/14 § `/settings` details → Search): results stand in for the page list, and
// picking one opens its page at that setting.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { usePresenceStore } from '@patch/client';
import { makeFetch, renderSettings, resetSettingsState, settingsPage } from './settingsHarness.js';
import { loadShared } from './sharedHelpers.js';

const scrolled: string[] = [];
beforeEach(() => {
  resetSettingsState();
  loadShared({});
  usePresenceStore.getState().setHostOnline('d1', true);
  vi.stubGlobal('fetch', makeFetch({}));
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute('data-setting') ?? '');
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const type = (value: string): void => {
  fireEvent.change(screen.getByTestId('settings-search'), { target: { value } });
};
const hit = (name: RegExp): HTMLElement =>
  within(screen.getByTestId('settings-search-results')).getByRole('button', { name });

describe('Settings search', () => {
  it('replaces the page list with matches, and gives it back when cleared', () => {
    renderSettings('/settings/agent');
    type('phone');
    expect(screen.queryByTestId('settings-nav-agent')).toBeNull();
    expect(hit(/Send to my phone after/)).toHaveTextContent('Notifications');
    expect(hit(/Send to my phone after/).querySelector('mark')).toHaveTextContent('phone');
    fireEvent.click(screen.getByTestId('settings-search-clear'));
    expect(screen.getByTestId('settings-nav-agent')).toBeInTheDocument();
    expect(screen.getByTestId('settings-search')).toHaveFocus();

    type('phone');
    fireEvent.keyDown(screen.getByTestId('settings-search'), { key: 'Escape' });
    expect(screen.getByTestId('settings-search')).toHaveValue('');
    expect(screen.getByTestId('settings-nav-agent')).toBeInTheDocument();
  });

  it('opens the page at the setting, keeps the results, and lands again when picked again', async () => {
    renderSettings('/settings/agent');
    type('phone');
    fireEvent.click(hit(/Send to my phone after/));
    await waitFor(() => expect(settingsPage()).toBe('notifications'));
    const entry = document.querySelector('[data-setting="send-to-phone-after"]');
    expect(entry).toHaveAttribute('aria-current', 'location');
    expect(scrolled).toEqual(['send-to-phone-after']);
    expect(hit(/Send to my phone after/)).toHaveAttribute('aria-current', 'location');

    fireEvent.click(hit(/Send to my phone after/));
    expect(scrolled).toEqual(['send-to-phone-after', 'send-to-phone-after']);
  });

  it('opens a page that matched without landing on a setting', async () => {
    renderSettings('/settings/agent');
    type('linked devices');
    fireEvent.click(hit(/^Linked devices/));
    await waitFor(() => expect(settingsPage()).toBe('devices'));
    expect(scrolled).toEqual([]);
  });

  it('finds a keyboard shortcut by its action', () => {
    renderSettings('/settings/agent');
    type('toggle sidebar');
    expect(hit(/Toggle sidebar/)).toHaveTextContent('Shortcuts');
  });

  it('says when nothing matches', () => {
    renderSettings('/settings/agent');
    type('zebra ');
    expect(screen.getByTestId('settings-search-none')).toHaveTextContent(
      'No setting matches “zebra”',
    );
  });
});
