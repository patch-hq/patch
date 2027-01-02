// Settings → Updates, the hosts (spec/02 § Self-update holds for calls): an update a call holds back
// names the device the call is on and can be let go by ending the call there and then.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallRecord } from '@patch/wire';
import { useChatStore } from '@patch/client';
import { byTestId, findHost, queryHost, renderRN, textOf } from './testUtils/render';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';
import { useVoiceStore } from '../src/stores/voiceStore';

const { endVoiceCall, endRemoteCall } = vi.hoisted(() => ({
  endVoiceCall: vi.fn(),
  endRemoteCall: vi.fn(),
}));
vi.mock('../src/lib/callControls', () => ({ endVoiceCall, endRemoteCall }));
vi.mock('../src/lib/callSurface', () => ({ mySurfaceId: () => 'me' }));

import { UpdatesHosts } from '../src/components/settings/UpdatesHosts';

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'k1',
  kind: 'direct',
  chatId: 'c1',
  state: 'connecting',
  surfaceId: 'other',
  surfaceKind: 'voice-app',
  sessionId: null,
  startedAt: 1,
  rev: 1,
  ...over,
});
const row = (r: ReturnType<typeof renderRN>, host: string): string =>
  textOf(findHost(r.root, byTestId(`version-host-${host}`)));

describe('a host whose update waits for a call', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHosts();
    reportHost('laptop', { updateWaitingForCalls: true });
    reportHost('server');
    useChatStore.setState({ chats: { c1: { chatId: 'c1', hostId: 'laptop' } as never } });
    useVoiceStore.getState().setCallSet([], 'me');
  });

  it('names the other device and ends the call it holds', () => {
    useVoiceStore.getState().setCallSet([record()], 'me');
    const r = renderRN(<UpdatesHosts />);
    expect(row(r, 'laptop')).toContain('Waiting for the call on Patch Voice');
    expect(queryHost(r.root, byTestId('version-host-server-end-call'))).toBeNull();
    findHost(r.root, byTestId('version-host-laptop-end-call')).props.onPress();
    expect(endRemoteCall).toHaveBeenCalledWith('k1');
  });

  it('ends this phone’s own call the way its strip does', () => {
    useVoiceStore.getState().setCallSet([record({ surfaceId: 'me', surfaceKind: 'mobile' })], 'me');
    const r = renderRN(<UpdatesHosts />);
    expect(row(r, 'laptop')).toContain('Waiting for the call on this phone');
    findHost(r.root, byTestId('version-host-laptop-end-call')).props.onPress();
    expect(endVoiceCall).toHaveBeenCalledTimes(1);
  });

  it('offers no End for a paused call, which holds nothing back, nor for another host’s call', () => {
    useChatStore.setState({
      chats: {
        c1: { chatId: 'c1', hostId: 'laptop' } as never,
        c2: { chatId: 'c2', hostId: 'server' } as never,
      },
    });
    useVoiceStore
      .getState()
      .setCallSet(
        [
          record({ state: 'paused', pauseReason: 'button' }),
          record({ callId: 'k2', chatId: 'c2' }),
        ],
        'me',
      );
    const r = renderRN(<UpdatesHosts />);
    expect(row(r, 'laptop')).toContain('Update waits for the call to end');
    expect(queryHost(r.root, byTestId('version-host-laptop-end-call'))).toBeNull();
  });
});
