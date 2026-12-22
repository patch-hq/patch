// How older records still read on the phone: a chat switched in place before
// linked chats keeps its provider-switch divider and the linked-chat row. A
// failed switch no longer offers recoveries (spec/04 § Provider switches).

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, findAllHost, byTestId, hasText } from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __setLocalSearchParams, routerMock } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
  },
}));
const sendMock = vi.fn();
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: sendMock,
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Long chat',
      folder: '~/project',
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

const DIVIDER = 'Handed off to openai/gpt-6-astra — carried 120 of 4,100 entries';

describe('handoff on mobile', () => {
  it('the divider shows the host wording as one line of furniture', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 5,
      role: 'system',
      content: DIVIDER,
      line: {
        type: 'provider_switch',
        harness: 'codex',
        model: 'openai/gpt-6-astra',
        seededMessages: 120,
      },
      sessionChange: {
        harness: 'codex',
        model: 'openai/gpt-6-astra',
        seededMessages: 120,
        handoff: {
          carriedEntries: 120,
          totalEntries: 4100,
          omittedFromSeq: 0,
          omittedToSeq: 3979,
          estimatedTokens: 38000,
          availableTokens: 190000,
          summary: false,
        },
      },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findHost(r.root, byTestId('line-provider_switch'))).toBeTruthy();
    expect(hasText(r.root, 'Switched to openai/gpt-6-astra')).toBe(true);
    expect(hasText(r.root, '120 messages carried')).toBe(true);
  });

  it('a failed switch in an older record offers no in-chat recoveries', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.error',
      chatId: 'c1',
      seq: 6,
      error: { code: 'handoff_overflow', message: 'Too large even after re-planning.' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('handoff-retry'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('handoff-switch-back'))).toHaveLength(0);
  });

  it('an ordinary error offers none of them', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.error',
      chatId: 'c1',
      seq: 6,
      error: { code: 'no_model_catalogue', message: 'nope' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('handoff-retry'))).toHaveLength(0);
  });

  it('the linked-chat row opens the new chat', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 7,
      role: 'system',
      content: 'Continued in a linked fresh chat',
      handoffLink: { chatId: 'c2' },
      line: { type: 'linked_chat', chatId: 'c2' },
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(findHost(r.root, byTestId('line-linked_chat'))).toBeTruthy();
    findHost(r.root, byTestId('linked-chat-open')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c2');
  });
});
