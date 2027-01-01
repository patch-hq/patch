// app/chats/[chatId].tsx and the transcript — decision cards (spec/15 § Decision cards, § Status): a chat opened on a
// card, the hardware back folding it, and what the scroll-to-bottom button says of a request out of view.

import React from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  actSync,
  byTestId,
  findHost,
  hasText,
  queryHost,
  renderRN,
  update,
} from './testUtils/render';
import { shownCards, useChatStore, useDeckStore, usePresenceStore } from '@patch/client';
import { __pressBack } from './stubs/react-native';
import { __setLocalSearchParams } from './stubs/expo-router';
import { ScrollButtons } from '../src/components/chat/TranscriptParts';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    settleDecision: vi.fn(),
    skills: vi.fn(async () => ({ skills: [] })),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({ send: vi.fn(), safeSend: vi.fn(), requestHistory: vi.fn() }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;
const mounted: ReactTestRenderer[] = [];

beforeEach(async () => {
  useChatStore.getState()._reset();
  useDeckStore.setState({ decks: {} });
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
});
afterEach(() => {
  actSync(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
});

function seed(chatId: string): void {
  useChatStore.getState().show(chatId);
  useChatStore.getState().mergeChats([
    {
      chatId,
      name: 'Chat',
      folder: '~/a',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      decisions: [
        { id: 'a', kind: 'yesno', title: 'First?', createdAt: 1 },
        { id: 'b', kind: 'yesno', title: 'Second?', createdAt: 2 },
      ],
    },
  ]);
  useDeckStore.getState().received(chatId, shownCards(chatId), false);
}

describe('a chat with cards open', () => {
  it('opens folded, and on the card its route names', () => {
    seed('cd1');
    __setLocalSearchParams({ chatId: 'cd1' });
    let r = renderRN(<ChatDetailScreen />);
    mounted.push(r);
    expect(queryHost(r.root, byTestId('decision-fold-line'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('decision-card'))).toBeNull();

    seed('cd2');
    __setLocalSearchParams({ chatId: 'cd2', card: 'b' });
    r = renderRN(<ChatDetailScreen />);
    mounted.push(r);
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Second?')).toBe(true);
  });

  it('the same link followed again opens the card again after it was folded', async () => {
    const { routerMock } = await import('./stubs/expo-router');
    seed('cd4');
    __setLocalSearchParams({ chatId: 'cd4', card: 'a' });
    const r = renderRN(<ChatDetailScreen />);
    mounted.push(r);
    expect(queryHost(r.root, byTestId('decision-card'))).not.toBeNull();
    // The screen took the param, so the router is told to drop it.
    expect(routerMock.setParams).toHaveBeenCalledWith({ card: undefined });
    actSync(() => useDeckStore.getState().fold('cd4'));
    expect(queryHost(r.root, byTestId('decision-card'))).toBeNull();

    __setLocalSearchParams({ chatId: 'cd4' });
    update(r, <ChatDetailScreen />);
    __setLocalSearchParams({ chatId: 'cd4', card: 'a' });
    update(r, <ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('decision-card'))).not.toBeNull();
  });

  it('takes half the room at most while a question waits, and all of it otherwise', () => {
    seed('cd5');
    __setLocalSearchParams({ chatId: 'cd5', card: 'a' });
    const r = renderRN(<ChatDetailScreen />);
    mounted.push(r);
    const most = (): unknown =>
      findHost(r.root, byTestId('decision-card')).props['style']['maxHeight'];
    expect(most()).toBeUndefined();
    actSync(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.permission_request',
        chatId: 'cd5',
        seq: 1,
        requestId: 'r1',
        request: { tool: 'AskUserQuestion', args: { questions: [] } },
      } as never);
      useChatStore.setState((s) => ({
        chats: {
          ...s.chats,
          cd5: {
            ...s.chats['cd5']!,
            chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' },
          },
        },
      }));
    });
    expect(most()).toBe('50%');
  });

  it('the hardware back folds an open card before it leaves the chat', () => {
    seed('cd3');
    __setLocalSearchParams({ chatId: 'cd3', card: 'a' });
    const r = renderRN(<ChatDetailScreen />);
    mounted.push(r);
    expect(queryHost(r.root, byTestId('decision-card'))).not.toBeNull();
    actSync(() => {
      expect(__pressBack()).toBe(true);
    });
    expect(queryHost(r.root, byTestId('decision-card'))).toBeNull();
    expect(queryHost(r.root, byTestId('decision-fold-line'))).not.toBeNull();
    expect(useDeckStore.getState().decks['cd3']?.open).toBe(false);
  });
});

describe('the scroll-to-bottom button', () => {
  const draw = (request: string | null): ReturnType<typeof renderRN> =>
    renderRN(
      <ScrollButtons
        showDown
        showUp={false}
        callOn={false}
        request={request}
        waitingAt={null}
        onDown={() => {}}
        onWaiting={() => {}}
        onUp={() => {}}
      />,
    );

  it('carries the words of a request that is out of view, in its label too', () => {
    const r = draw('Needs your approval');
    const button = findHost(r.root, byTestId('scroll-to-bottom'));
    expect(hasText(button, 'Needs your approval')).toBe(true);
    expect(button.props.accessibilityLabel).toBe('Needs your approval. Scroll to latest message');
  });

  it('is only the chevron when nothing waits', () => {
    const r = draw(null);
    const button = findHost(r.root, byTestId('scroll-to-bottom'));
    expect(hasText(button, 'Needs')).toBe(false);
    expect(button.props.accessibilityLabel).toBe('Scroll to latest message');
  });
});
