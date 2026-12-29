// Settings → Chats → Cleanup → "Session history stored": the host's sizes, and "Clear…" with its confirm,
// result and error states (spec/02 § Session history).

import { usePresenceStore } from '@patch/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../api/rest.js';
import { SettingRows } from '../routes/settings/SettingsPageView.js';
import { SettingsFrame } from './helpers/settingsFrame.js';
import { clearHosts, reportHost } from './presenceHelpers.js';
import { loadShared } from './sharedHelpers.js';

const GB = 1024 ** 3;
const SIZES = { active: 11.2 * GB, archived: 4.7 * GB, errored: 0.3 * GB, unreadable: 0 };

function drawRow(): void {
  render(
    <SettingsFrame>
      <SettingRows ids={['session-history']} />
    </SettingsFrame>,
  );
}

beforeEach(() => {
  loadShared({});
  clearHosts();
});
afterEach(() => {
  cleanup();
  clearHosts();
  vi.restoreAllMocks();
});

function oneHost(): void {
  reportHost('h1', { hostName: 'Studio' });
  usePresenceStore.getState().setHostOnline('h1', true);
}

describe('session history row', () => {
  it('shows what the host stores, split by status', async () => {
    oneHost();
    vi.spyOn(api, 'sessionHistorySizes').mockResolvedValue({ hostId: 'h1', ...SIZES } as never);
    drawRow();
    const row = await screen.findByTestId('session-history-h1');
    await waitFor(() => expect(row).toHaveTextContent('On this host: 16.2 GB.'));
    expect(row).toHaveTextContent('Active chats 11.2 GB, archived 4.7 GB, errored 307.2 MB.');
    expect(row).toHaveTextContent('Session history stored');
    expect(api.sessionHistorySizes).toHaveBeenCalledWith('h1');
  });

  it('says so when the host cannot be read, with Retry, never zero bytes', async () => {
    oneHost();
    const read = vi
      .spyOn(api, 'sessionHistorySizes')
      .mockRejectedValueOnce(new Error('host is offline'))
      .mockResolvedValue({ hostId: 'h1', ...SIZES } as never);
    drawRow();
    expect(await screen.findByText(/Could not read it: host is offline/)).toBeTruthy();
    expect(screen.queryByTestId('session-history-clear-h1')).toBeNull();
    fireEvent.click(screen.getByText('Retry'));
    await screen.findByText(/On this host: 16.2 GB/);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('says there is nothing to ask when no host is online', () => {
    drawRow();
    expect(screen.getByTestId('session-history-no-host')).toBeTruthy();
  });

  it('clears the chosen scope after the confirm, then shows what was freed and what was skipped', async () => {
    oneHost();
    vi.spyOn(api, 'sessionHistorySizes').mockResolvedValue({ hostId: 'h1', ...SIZES } as never);
    const clear = vi.spyOn(api, 'clearSessionHistory').mockResolvedValue({
      hostId: 'h1',
      bytesFreed: 5.0 * GB,
      chatsCleared: 212,
      skipped: [{ chatId: 'c1', reason: 'in_use' }],
    } as never);
    drawRow();
    const open = await screen.findByTestId('session-history-clear-h1');
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);

    expect(screen.getByText('Clear session history')).toBeTruthy();
    expect(screen.getByText(/can't be continued with the provider's full memory/)).toBeTruthy();
    expect(screen.getByTestId('session-history-scope-archived')).toHaveTextContent('4.7 GB');
    expect(screen.getByTestId('session-history-scope-archived-and-errored')).toHaveTextContent(
      '5.0 GB',
    );
    expect(screen.getByTestId('session-history-scope-all-idle')).toHaveTextContent('16.2 GB');
    expect(screen.getByTestId('session-history-confirm')).toHaveTextContent('Clear 4.7 GB');

    fireEvent.click(
      screen.getByTestId('session-history-scope-archived-and-errored').querySelector('input')!,
    );
    expect(screen.getByTestId('session-history-confirm')).toHaveTextContent('Clear 5.0 GB');
    expect(clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('session-history-confirm'));

    await screen.findByText('Session history cleared');
    expect(clear).toHaveBeenCalledWith('h1', 'archived-and-errored');
    expect(screen.getByText(/Freed 5.0 GB across 212 chats\./)).toBeTruthy();
    expect(screen.getByText(/1 chat could not be cleared: 1 chat in use\./)).toBeTruthy();
    fireEvent.click(screen.getByTestId('session-history-done-ok'));
    expect(screen.queryByText('Session history cleared')).toBeNull();
  });

  it('Cancel clears nothing', async () => {
    oneHost();
    vi.spyOn(api, 'sessionHistorySizes').mockResolvedValue({ hostId: 'h1', ...SIZES } as never);
    const clear = vi.spyOn(api, 'clearSessionHistory');
    drawRow();
    const open = await screen.findByTestId('session-history-clear-h1');
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    fireEvent.click(screen.getByTestId('session-history-cancel'));
    expect(screen.queryByText('Clear session history')).toBeNull();
    expect(clear).not.toHaveBeenCalled();
  });

  it('a refused clear stays in the dialog and says why', async () => {
    oneHost();
    vi.spyOn(api, 'sessionHistorySizes').mockResolvedValue({ hostId: 'h1', ...SIZES } as never);
    vi.spyOn(api, 'clearSessionHistory').mockRejectedValue(new Error('the host is too old'));
    drawRow();
    const open = await screen.findByTestId('session-history-clear-h1');
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    fireEvent.click(screen.getByTestId('session-history-confirm'));
    expect((await screen.findByTestId('session-history-error')).textContent).toBe(
      'the host is too old',
    );
    expect(screen.queryByText('Session history cleared')).toBeNull();
  });

  it('names each host when the account has more than one', async () => {
    oneHost();
    reportHost('h2', { hostName: 'Laptop' });
    usePresenceStore.getState().setHostOnline('h2', true);
    vi.spyOn(api, 'sessionHistorySizes').mockResolvedValue({ hostId: 'x', ...SIZES } as never);
    drawRow();
    expect(await screen.findByTestId('session-history-h1')).toHaveTextContent(
      'Session history stored · Studio',
    );
    expect(screen.getByTestId('session-history-h2')).toHaveTextContent(
      'Session history stored · Laptop',
    );
  });
});
