// app/chats/[chatId].tsx — spec/14 § Attempt pager: a re-sent turn is one bubble whose attempts are
// paged under it, and the replies of the attempts not shown are left out.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, hasText, actSync } from './testUtils/render';
import { useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';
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

function apply(event: Record<string, unknown>): void {
  useChatStore.getState().applyEvent({ chatId: 'c1', ...event } as never);
}

/** A turn that failed, then was re-sent and answered. */
function seedRetried(): void {
  useChatStore.getState()._reset();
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
  apply({ type: 'chat.message', role: 'user', content: 'go', seq: 1 });
  apply({ type: 'chat.error', seq: 2, causeSeq: 1, error: { message: '', code: 'turn_stopped' } });
  apply({ type: 'chat.message', role: 'user', content: 'go', seq: 3, retryOfSeq: 1 });
  apply({ type: 'chat.message', role: 'assistant', content: 'second try worked', seq: 4 });
}

beforeEach(async () => {
  vi.clearAllMocks();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('attempt pager', () => {
  it('rests on the newest attempt of a re-sent turn, with the earlier ones a tap away', () => {
    seedRetried();
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('attempt-pager')), '2 of 2')).toBe(true);
    expect(hasText(r.root, 'second try worked')).toBe(true);
    expect(findHost(r.root, byTestId('attempt-pager-next')).props.disabled).toBe(true);
  });

  it('paging back shows the earlier attempt and hides the replies of the one left', () => {
    seedRetried();
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findHost(r.root, byTestId('attempt-pager-previous')).props.onPress());
    expect(hasText(findHost(r.root, byTestId('attempt-pager')), '1 of 2')).toBe(true);
    expect(hasText(r.root, 'second try worked')).toBe(false);
    actSync(() => findHost(r.root, byTestId('attempt-pager-next')).props.onPress());
    expect(hasText(r.root, 'second try worked')).toBe(true);
  });

  it('a page chosen is dropped when a newer attempt arrives, so the new run shows', () => {
    seedRetried();
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findHost(r.root, byTestId('attempt-pager-previous')).props.onPress());
    actSync(() => {
      apply({ type: 'chat.message', role: 'user', content: 'go', seq: 5, retryOfSeq: 1 });
      apply({ type: 'chat.message', role: 'assistant', content: 'third try', seq: 6 });
    });
    expect(hasText(findHost(r.root, byTestId('attempt-pager')), '3 of 3')).toBe(true);
    expect(hasText(r.root, 'third try')).toBe(true);
  });

  it('a turn that ran once has no pager', () => {
    seedRetried();
    useChatStore.getState()._reset();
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
    apply({ type: 'chat.message', role: 'user', content: 'once', seq: 1 });
    apply({ type: 'chat.message', role: 'assistant', content: 'done', seq: 2 });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('attempt-pager'))).toBeNull();
  });
});
