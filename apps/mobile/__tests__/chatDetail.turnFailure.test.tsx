// app/chats/[chatId].tsx — spec/12 § How a turn ends: a failed turn is one
// headline under its message, the provider's words behind Details, and the
// newest failure of an idle chat offers Continue.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, hasText } from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams } from './stubs/expo-router';

const sendMock = vi.fn();
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: sendMock,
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

const seed = (state: string, error: Record<string, unknown>): void => {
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
      chatStatus: { state, since: 1 },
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
    causeSeq: 1,
    error: { message: '', ...error },
  } as never);
};

beforeEach(async () => {
  vi.clearAllMocks();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('turn failure', () => {
  it('says the provider returned an error, with its words behind Details', () => {
    seed('failed', {
      code: 'sdk_error',
      provider: { name: 'claude', status: 529, type: 'overloaded_error', text: 'Overloaded' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'Claude returned an error')).toBe(true);
    expect(hasText(r.root, 'Overloaded')).toBe(false);
    findHost(r.root, byTestId('turn-failure-details')).props.onPress();
    expect(hasText(r.root, '529 · overloaded_error')).toBe(true);
    expect(hasText(r.root, 'Overloaded')).toBe(true);
  });

  it('offers Continue on the newest failure and sends chat.continue_request', async () => {
    seed('failed', { code: 'turn_stopped' });
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(r.root, 'stopped mid-reply')).toBe(true);
    expect(queryHost(r.root, byTestId('turn-failure-details'))).toBeFalsy();
    findHost(r.root, byTestId('turn-failure-continue')).props.onPress();
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith({ type: 'chat.continue_request', chatId: 'c1' }),
    );
  });

  it('offers no actions while the chat is running', () => {
    seed('running', { code: 'turn_stopped' });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('turn-failure'))).toBeTruthy();
    expect(queryHost(r.root, byTestId('turn-failure-continue'))).toBeFalsy();
  });
});
