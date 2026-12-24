// app/chats/[chatId].tsx — a usage limit is said once: by the card under the last message, which
// replaces the trailing error lines that say the same.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, hasText, textOf } from './testUtils/render';
import { reportHost } from './testUtils/settingsFixtures';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams } from './stubs/expo-router';

vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
  },
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;

function seed(chatStatus: Record<string, unknown>, extra: Record<string, unknown> = {}): void {
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'My Chat',
      folder: '~/project',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      chatStatus,
      ...extra,
    } as never,
  ]);
  const s = useChatStore.getState();
  s.applyEvent({
    type: 'chat.message',
    chatId: 'c1',
    role: 'user',
    content: 'go',
    seq: 1,
  } as never);
  s.applyEvent({
    type: 'chat.error',
    chatId: 'c1',
    seq: 2,
    error: { message: 'You have hit your session limit' },
  } as never);
}

beforeEach(async () => {
  vi.clearAllMocks();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('usage limit in the transcript', () => {
  it('the card stands in for the trailing error line saying the same', () => {
    seed({
      state: 'paused',
      since: 1,
      limit: { scope: 'session', message: '', next: 'resume_at_reset' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('rate-limit-card'))).not.toBeNull();
    expect(hasText(r.root, 'You have hit your session limit')).toBe(false);
  });

  it('without a limit the error line is drawn and there is no card', () => {
    seed({ state: 'failed', since: 1 });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('rate-limit-card'))).toBeNull();
    expect(
      hasText(findHost(r.root, byTestId('chat-surface')), 'You have hit your session limit'),
    ).toBe(true);
  });

  it('a turn held for its host to wake shows under the last message', () => {
    reportHost('d1', { hostName: 'Mac' });
    seed({ state: 'idle', since: 1 }, { hostId: 'd1' });
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      state: 'idle',
      waitingForWakeSince: 5,
    } as never);
    const r = renderRN(<ChatDetailScreen />);
    expect(textOf(findHost(r.root, byTestId('wake-hold-bar')))).toContain(
      'Waiting for Mac to wake',
    );
  });
});
