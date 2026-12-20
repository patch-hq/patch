// app/chats/[chatId].tsx — the line under a turn a person ended, and the goal hold (spec/15 § Chat detail).

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, actSync, findAllHost, byTestId } from './testUtils/render';
import { useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { clearComposerDraft } from '../src/lib/composerDraft';
import { __setLocalSearchParams } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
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
const apply = (e: Parameters<ReturnType<typeof useChatStore.getState>['applyEvent']>[0]): void =>
  actSync(() => useChatStore.getState().applyEvent(e));

beforeEach(async () => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useUiStore.setState({ errors: [] });
  clearComposerDraft('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'My Chat',
      folder: '~/p',
      chatStatus: { state: 'running', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  apply({ type: 'chat.message', chatId: 'c1', seq: 1, role: 'user', content: 'running turn' });
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

const status = (state: string, extra: Record<string, unknown> = {}): void =>
  apply({
    type: 'chat.state',
    chatId: 'c1',
    permissionMode: 'bypassPermissions',
    lastUpdated: Date.now() + 5000,
    chatStatus: { state, since: 1, ...extra },
  } as never);
const lines = (r: ReturnType<typeof renderRN>): unknown[] =>
  findAllHost(r.root, byTestId('turn-end')).map((l) => l.props.children);

describe('turn-end lines on the chat screen', () => {
  it('says "Stopped" after a stop, from the server cause', () => {
    apply({ type: 'chat.message', chatId: 'c1', seq: 2, role: 'assistant', content: 'partial' });
    apply({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'user-stop',
      turnId: 't1',
      cause: 'stopped',
    });
    status('idle', { lastEnd: { turnId: 't1', cause: 'stopped' } });
    const r = renderRN(<ChatDetailScreen />);
    expect(lines(r)).toEqual(['Stopped']);
    // One divider: the label, a rule, and Continue on the right.
    expect(findAllHost(r.root, byTestId('turn-end-divider'))).toHaveLength(1);
  });

  it('draws nothing for an interruption', () => {
    apply({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'interrupted',
      turnId: 't1',
      cause: 'interrupted',
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(lines(r)).toEqual([]);
  });

  it('draws a stop the status states on a reloaded chat; a later completed turn adds no line', () => {
    status('idle', { lastEnd: { turnId: 't9', cause: 'stopped' } });
    expect(lines(renderRN(<ChatDetailScreen />))).toEqual(['Stopped']);
    status('idle', { lastEnd: { turnId: 't10', cause: 'completed' } });
    expect(lines(renderRN(<ChatDetailScreen />))).toEqual(['Stopped']);
  });

  it('offers Continue on the newest stop, and it sends "Continue" as a message', async () => {
    status('idle', { lastEnd: { turnId: 't1', cause: 'stopped' } });
    apply({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'user-stop',
      turnId: 't1',
      cause: 'stopped',
    });
    const r = renderRN(<ChatDetailScreen />);
    const btn = findAllHost(r.root, byTestId('turn-end-continue'));
    expect(btn).toHaveLength(1);
    actSync(() => btn[0]!.props.onPress());
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'chat.input', chatId: 'c1', message: 'Continue' }),
      ),
    );
  });

  it('offers no Continue on an interruption, or on a stop that a later end replaced', () => {
    status('idle', { lastEnd: { turnId: 't1', cause: 'interrupted' } });
    apply({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'interrupted',
      turnId: 't1',
      cause: 'interrupted',
    });
    expect(
      findAllHost(renderRN(<ChatDetailScreen />).root, byTestId('turn-end-continue')),
    ).toHaveLength(0);
    apply({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'user-stop',
      turnId: 't2',
      cause: 'stopped',
    });
    status('idle', { lastEnd: { turnId: 't3', cause: 'completed' } });
    expect(
      findAllHost(renderRN(<ChatDetailScreen />).root, byTestId('turn-end-continue')),
    ).toHaveLength(0);
  });
});
