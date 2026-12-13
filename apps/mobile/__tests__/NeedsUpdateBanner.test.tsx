// A failed or stuck update says so once on the Chats tab, with one button (spec/15 § Update notice).

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, byTestId, findHost, queryHost, textOf, actAsync } from './testUtils/render';
import { NeedsUpdateBanner } from '../src/components/NeedsUpdateBanner';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';
import { api } from '../src/api/rest';
import { useSettingsStore } from '../src/stores/settingsStore';

const wsMock = { send: vi.fn() };
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));
vi.mock('../src/api/rest', () => ({ api: { updateAll: vi.fn(async () => ({ ok: true })) } }));

const STUCK = {
  wanted: '1.1.3500',
  stuck: true,
  since: 1,
  outcome: { result: 'rolled-back', code: 'probation', message: 'exit 1', at: 1 },
} as const;
const TOO_NEW = {
  state: 'too_new',
  current: '1.1.3200',
  required: '1.1.3350',
  remedy: 'update_server',
} as const;

describe('NeedsUpdateBanner', () => {
  beforeEach(() => {
    resetHosts();
    vi.clearAllMocks();
    useSettingsStore.setState({ data: null });
  });

  it('shows nothing for a version gap while auto-update is on', () => {
    reportHost('mac', { hostName: 'Work Mac', compat: TOO_NEW });
    const r = renderRN(<NeedsUpdateBanner />);
    expect(queryHost(r.root, byTestId('needs-update'))).toBeNull();
  });

  it('one notice names both stuck hosts and what failed; Try again updates both', async () => {
    reportHost('mac', { hostName: 'Work Mac', compat: { state: 'compatible' }, update: STUCK });
    reportHost('pc', { hostName: 'Home PC', compat: { state: 'compatible' }, update: STUCK });
    const r = renderRN(<NeedsUpdateBanner />);
    const text = textOf(findHost(r.root, byTestId('needs-update')));
    expect(text).toContain('Work Mac can’t update to 1.1.3500');
    expect(text).toContain('Home PC can’t update to 1.1.3500');
    expect(text).toContain('exit 1');
    await actAsync(() => findHost(r.root, byTestId('needs-update-button')).props.onPress());
    expect(wsMock.send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'mac' });
    expect(wsMock.send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'pc' });
  });

  it('with auto-update off, a host ahead of the server is shown and Try again updates the server', async () => {
    useSettingsStore.setState({ data: { preferences: { autoUpdateHosts: false } } } as never);
    reportHost('mac', { hostName: 'Work Mac', compat: TOO_NEW });
    const r = renderRN(<NeedsUpdateBanner />);
    expect(textOf(findHost(r.root, byTestId('needs-update')))).toContain(
      'Work Mac is ahead of the server.',
    );
    await actAsync(() => findHost(r.root, byTestId('needs-update-button')).props.onPress());
    expect(api.updateAll).toHaveBeenCalledTimes(1);
  });
});
