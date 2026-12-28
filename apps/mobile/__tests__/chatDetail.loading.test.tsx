// app/chats/[chatId].tsx — while an opened chat's transcript is still on its
// way the empty area says it is loading, not "No messages yet".

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, actSync } from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'My Chat',
      folder: '~/p',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('empty chat while its transcript loads', () => {
  it('says Loading… while replaying, then No messages yet once the replay is over', async () => {
    const Screen = (await import('../app/chats/[chatId]')).default;
    actSync(() => useChatStore.getState().setReplaying('c1', true));
    const view = renderRN(<Screen />);
    expect(JSON.stringify(view.toJSON())).toContain('Loading…');
    expect(JSON.stringify(view.toJSON())).not.toContain('No messages yet');
    actSync(() => useChatStore.getState().setReplaying('c1', false));
    expect(JSON.stringify(view.toJSON())).toContain('No messages yet');
  });
});

describe('a chat whose first page has not come', () => {
  it('waits for the link rather than claiming the chat is empty, and fills in when it is back', async () => {
    const Screen = (await import('../app/chats/[chatId]')).default;
    actSync(() => usePresenceStore.getState().setConnection('offline'));
    const view = renderRN(<Screen />);
    expect(JSON.stringify(view.toJSON())).toContain("Opens when you're back online");
    expect(JSON.stringify(view.toJSON())).not.toContain('No messages yet');
    actSync(() => usePresenceStore.getState().setConnection('connected'));
    actSync(() => useChatStore.getState().setReplaying('c1', true));
    actSync(() => useChatStore.getState().setReplaying('c1', false));
    expect(JSON.stringify(view.toJSON())).toContain('No messages yet');
  });

  it('says why the server refused it, with a Retry', async () => {
    const Screen = (await import('../app/chats/[chatId]')).default;
    const view = renderRN(<Screen />);
    actSync(() => useChatStore.getState().noteHistoryFailed('c1', 'history unavailable'));
    expect(JSON.stringify(view.toJSON())).toContain('history unavailable');
    expect(JSON.stringify(view.toJSON())).toContain('Retry');
  });
});

describe('opening a chat does not raise the keyboard', () => {
  it('renders the composer input without autoFocus', async () => {
    const Screen = (await import('../app/chats/[chatId]')).default;
    const view = renderRN(<Screen />);
    const inputs = view.root.findAll((n) => typeof n.type === 'string' && n.type === 'TextInput');
    expect(inputs.length).toBeGreaterThan(0);
    for (const i of inputs) expect(i.props['autoFocus']).toBeFalsy();
  });
});
