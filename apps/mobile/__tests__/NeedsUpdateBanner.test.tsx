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
});
