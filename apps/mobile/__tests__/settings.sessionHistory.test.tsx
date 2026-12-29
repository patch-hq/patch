// Settings → Chats → Cleanup → "Session history stored": the host's sizes, and "Clear…" with its confirm,
// result and error states (spec/02 § Session history).

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { reportHost, resetHosts, seedSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

const GB = 1024 ** 3;
const SIZES = { active: 11.2 * GB, archived: 4.7 * GB, errored: 0.3 * GB, unreadable: 0 };

mockClientApi({ sessionHistorySizes: vi.fn(), clearSessionHistory: vi.fn() });

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  resetHosts();
  seedSettings();
  reportHost('h1', { hostName: 'Studio' });
  vi.mocked(api.sessionHistorySizes).mockResolvedValue({ hostId: 'h1', ...SIZES } as never);
});

async function drawPage(): Promise<ReactTestRenderer> {
  const r = renderRN(<SettingsPageView pageId="chats" />);
  mounted.push(r);
  await flush();
  return r;
}

const get = (r: ReactTestRenderer, id: string) => findHost(r.root, byTestId(id));

describe('mobile session history row', () => {
  it('shows what the host stores, split by status', async () => {
    const r = await drawPage();
    const text = textOf(get(r, 'session-history-h1'));
    expect(text).toContain('Session history stored');
    expect(text).toContain('On this host: 16.2 GB.');
    expect(text).toContain('Active chats 11.2 GB, archived 4.7 GB, errored 307.2 MB.');
    expect(api.sessionHistorySizes).toHaveBeenCalledWith('h1');
  });

  it('says so when the host cannot be read, and offers Retry rather than Clear', async () => {
    vi.mocked(api.sessionHistorySizes).mockRejectedValueOnce(new Error('host is offline'));
    const r = await drawPage();
    expect(textOf(get(r, 'session-history-h1'))).toContain('Could not read it: host is offline');
    expect(queryHost(r.root, byTestId('session-history-clear-h1'))).toBeNull();
    await actAsync(() => get(r, 'session-history-retry-h1').props.onPress());
    await flush();
    expect(textOf(get(r, 'session-history-h1'))).toContain('On this host: 16.2 GB.');
  });

  it('clears the chosen scope after the confirm, then shows what was freed and what was skipped', async () => {
    vi.mocked(api.clearSessionHistory).mockResolvedValue({
      hostId: 'h1',
      bytesFreed: 5.0 * GB,
      chatsCleared: 212,
      skipped: [{ chatId: 'c1', reason: 'in_use' }],
    } as never);
    const r = await drawPage();
    await actAsync(() => get(r, 'session-history-clear-h1').props.onPress());

    const dialog = textOf(get(r, 'session-history-dialog-h1'));
    expect(dialog).toContain("Chats stay readable but can't be continued");
    expect(textOf(get(r, 'session-history-scope-archived'))).toContain('4.7 GB');
    expect(textOf(get(r, 'session-history-scope-archived-and-errored'))).toContain('5.0 GB');
    expect(textOf(get(r, 'session-history-scope-all-idle'))).toContain('16.2 GB');
    expect(textOf(get(r, 'session-history-confirm'))).toContain('Clear 4.7 GB');

    await actAsync(() => get(r, 'session-history-scope-archived-and-errored').props.onPress());
    expect(textOf(get(r, 'session-history-confirm'))).toContain('Clear 5.0 GB');
    expect(api.clearSessionHistory).not.toHaveBeenCalled();
    await actAsync(async () => {
      get(r, 'session-history-confirm').props.onPress();
      await flush();
    });

    expect(api.clearSessionHistory).toHaveBeenCalledWith('h1', 'archived-and-errored');
    const done = textOf(get(r, 'session-history-done'));
    expect(done).toContain('Session history cleared');
    expect(done).toContain('Freed 5.0 GB across 212 chats.');
    expect(done).toContain('1 chat could not be cleared: 1 chat in use.');
    await actAsync(() => get(r, 'session-history-done-ok').props.onPress());
    expect(queryHost(r.root, byTestId('session-history-done'))).toBeNull();
  });

  it('Cancel clears nothing', async () => {
    const r = await drawPage();
    await actAsync(() => get(r, 'session-history-clear-h1').props.onPress());
    await actAsync(() => get(r, 'session-history-cancel').props.onPress());
    expect(api.clearSessionHistory).not.toHaveBeenCalled();
    expect(queryHost(r.root, byTestId('session-history-confirm'))).toBeNull();
  });

  it('a refused clear stays in the dialog and says why', async () => {
    vi.mocked(api.clearSessionHistory).mockRejectedValue(new Error('the host is too old'));
    const r = await drawPage();
    await actAsync(() => get(r, 'session-history-clear-h1').props.onPress());
    await actAsync(async () => {
      get(r, 'session-history-confirm').props.onPress();
      await flush();
    });
    expect(textOf(get(r, 'session-history-error'))).toContain('the host is too old');
    expect(queryHost(r.root, byTestId('session-history-done'))).toBeNull();
  });
});
