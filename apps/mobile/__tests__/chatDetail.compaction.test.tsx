// A compaction boundary is one quiet line in the shared rows, on mobile as on web.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, byTestId } from './testUtils/render';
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

beforeEach(async () => {
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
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
      chatStatus: { state: 'idle', since: 1 },
    } as never,
  ]);
});

describe('compaction line', () => {
  it('draws the host’s one-line record', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      role: 'system',
      content: 'Context compacted',
      compaction: { trigger: 'auto', preTokens: 120_000, postTokens: 9_000 },
      line: { type: 'compaction', trigger: 'auto', preTokens: 120_000, postTokens: 9_000 },
      seq: 2,
      createdAt: 2,
    } as never);
    const r = renderRN(<ChatDetailScreen />);
    expect(findHost(r.root, byTestId('line-compaction'))).toBeTruthy();
  });
});
