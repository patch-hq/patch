// A stuck host update is on the Chats tab until the host updates (spec/15 § Host update stuck).

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderRN, byTestId, findHost, queryHost, textOf, actAsync } from './testUtils/render';
import { HostUpdateStuckBanner } from '../src/components/HostUpdateStuckBanner';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';
import { routerMock, __resetRouterMock } from './stubs/expo-router';

describe('HostUpdateStuckBanner', () => {
  beforeEach(() => {
    resetHosts();
    __resetRouterMock();
  });

  it('shows nothing while no update is stuck', () => {
    reportHost('mac', { hostName: 'Mac', updateAvailable: true });
    const r = renderRN(<HostUpdateStuckBanner />);
    expect(queryHost(r.root, byTestId('host-stuck-banner-mac'))).toBeNull();
  });

  it('names the host, both versions and why, and opens the host', async () => {
    reportHost('mac', {
      hostName: 'Mac',
      hostVersion: '1.0.1',
      updateAvailable: true,
      updateStuck: { reason: 'install', latestVersion: '1.0.9', error: 'disk full', since: 1 },
    });
    const r = renderRN(<HostUpdateStuckBanner />);
    const banner = findHost(r.root, byTestId('host-stuck-banner-mac'));
    expect(textOf(banner)).toBe(
      'Mac: Can’t update to 1.0.9: Still on 1.0.1, the installer failed: disk full',
    );
    await actAsync(() => banner.props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'hosts', hostId: 'mac' },
    });
  });

  it('clears once the host reports it is no longer stuck', async () => {
    reportHost('mac', {
      hostName: 'Mac',
      updateStuck: { reason: 'call', since: 1 },
    });
    const r = renderRN(<HostUpdateStuckBanner />);
    expect(queryHost(r.root, byTestId('host-stuck-banner-mac'))).not.toBeNull();
    await actAsync(async () => reportHost('mac', { hostName: 'Mac' }));
    expect(queryHost(r.root, byTestId('host-stuck-banner-mac'))).toBeNull();
  });
});
