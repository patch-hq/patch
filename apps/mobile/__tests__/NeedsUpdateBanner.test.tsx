// A host the server cannot work with says so on the Chats tab, with one button (spec/15 § Needs-update banner).

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, byTestId, findHost, queryHost, textOf, actAsync } from './testUtils/render';
import { NeedsUpdateBanner } from '../src/components/NeedsUpdateBanner';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';
import { api } from '../src/api/rest';

const wsMock = { send: vi.fn() };
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));
vi.mock('../src/api/rest', () => ({ api: { updateAll: vi.fn(async () => ({ ok: true })) } }));

describe('NeedsUpdateBanner', () => {
  beforeEach(() => {
    resetHosts();
    vi.clearAllMocks();
  });

  it('shows nothing while the host is compatible', () => {
    reportHost('mac', { hostName: 'Work Mac', compat: { state: 'compatible' } });
    const r = renderRN(<NeedsUpdateBanner />);
    expect(queryHost(r.root, byTestId('needs-update-mac'))).toBeNull();
  });

  it('a host that is too old says so, and Update now sends host.update', async () => {
    reportHost('mac', {
      hostName: 'Work Mac',
      compat: {
        state: 'too_old',
        current: '1.1.3200',
        required: '1.1.3350',
        remedy: 'update_host',
      },
    });
    const r = renderRN(<NeedsUpdateBanner />);
    expect(textOf(findHost(r.root, byTestId('needs-update-mac')))).toContain(
      'The server has upgraded. Work Mac is on 1.1.3200 and needs 1.1.3350 or newer.',
    );
    await actAsync(() => findHost(r.root, byTestId('needs-update-mac-button')).props.onPress());
    expect(wsMock.send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'mac' });
  });

  it('a host ahead of the server says the server must update, and Update now updates it', async () => {
    reportHost('mac', {
      hostName: 'Work Mac',
      compat: {
        state: 'too_new',
        current: '1.1.3200',
        required: '1.1.3350',
        remedy: 'update_server',
      },
    });
    const r = renderRN(<NeedsUpdateBanner />);
    expect(textOf(findHost(r.root, byTestId('needs-update-mac')))).toContain(
      'Work Mac is ahead of the server. The server is on 1.1.3200 and needs 1.1.3350 or newer.',
    );
    await actAsync(() => findHost(r.root, byTestId('needs-update-mac-button')).props.onPress());
    expect(api.updateAll).toHaveBeenCalledTimes(1);
  });

  it('a host stuck on a rejected build says why, and Try again sends host.update', async () => {
    reportHost('mac', {
      hostName: 'Work Mac',
      compat: { state: 'compatible' },
      update: {
        wanted: '1.1.3500',
        stuck: true,
        since: 1,
        outcome: { result: 'rolled-back', code: 'probation', message: 'exit 1', at: 1 },
      },
    });
    const r = renderRN(<NeedsUpdateBanner />);
    const text = textOf(findHost(r.root, byTestId('needs-update-mac')));
    expect(text).toContain('Work Mac can’t update to 1.1.3500');
    expect(text).toContain('exit 1');
    expect(text).toContain('Try again');
    await actAsync(() => findHost(r.root, byTestId('needs-update-mac-button')).props.onPress());
    expect(wsMock.send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'mac' });
  });
});
