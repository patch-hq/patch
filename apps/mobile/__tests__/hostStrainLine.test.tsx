// The warning a phone shows while the open chat's host is short of disk space, memory or CPU.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useChatStore, usePresenceStore, type ChatRow } from '@patch/client';
import { HostStrainLine } from '../src/components/HostStrainLine';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { renderRN, queryHost, findHost, byTestId, hasText } from './testUtils/render';
import { seedSettings } from './testUtils/settingsFixtures';

beforeEach(() => {
  seedSettings();
  usePresenceStore.setState({ hosts: {} });
  useChatStore.setState({ chats: { c1: { chatId: 'c1', hostId: 'h1' } as ChatRow } });
  useActiveChatStore.getState().setActiveChat('c1');
});

function strain(items: unknown): void {
  usePresenceStore.setState({
    hosts: { h1: { host: { hostName: 'Netcup', strain: items } } } as never,
  });
}

describe('HostStrainLine', () => {
  it('draws nothing when the host is not short of anything', () => {
    strain(undefined);
    const r = renderRN(<HostStrainLine />);
    expect(queryHost(r.root, byTestId('host-strain-line'))).toBeNull();
  });

  it('names the host and what it is short of', () => {
    strain([{ resource: 'disk', usedPercent: 94 }]);
    const r = renderRN(<HostStrainLine />);
    expect(
      hasText(
        findHost(r.root, byTestId('host-strain-line')),
        'Netcup is low on disk space. Disk 94% used.',
      ),
    ).toBe(true);
  });

  it('says messages wait when memory is critical', () => {
    strain([{ resource: 'memory', usedPercent: 98, critical: true }]);
    const r = renderRN(<HostStrainLine />);
    expect(
      hasText(
        findHost(r.root, byTestId('host-strain-line')),
        'New messages wait until memory frees up.',
      ),
    ).toBe(true);
  });
});
