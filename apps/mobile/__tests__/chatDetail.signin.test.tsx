// app/chats/[chatId].tsx — the sign-in card for a browser hand-off (spec/15 § Chat detail).

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, actSync, findHost, findAllHost, byTestId } from './testUtils/render';
import { useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { useBrowserHandoffStore } from '../src/stores/browserHandoffStore';
import { clearComposerDraft } from '../src/lib/composerDraft';
import { __setLocalSearchParams } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    getChat: vi.fn(async () => ({ chatId: 'c1' })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
  },
}));
const sendMock = vi.fn();
const safeSend = vi.fn();
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: sendMock,
    safeSend,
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
  useBrowserHandoffStore.getState().reset();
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

const handoff = {
  handoffId: 'h1',
  tabId: 't1',
  reason: 'Needs your login to see the open orders',
  startedAt: 1,
};
const open = (): void =>
  actSync(() =>
    useBrowserHandoffStore.setState({
      handoffs: { c1: handoff },
      status: {
        c1: {
          active: false,
          tabs: [{ tabId: 't1', url: 'https://www.portal.acme.com/x' }],
          since: 1,
        } as never,
      },
    }),
  );

describe('the sign-in card on the chat screen', () => {
  it('draws no card without a hand-off', () => {
    expect(findAllHost(renderRN(<ChatDetailScreen />).root, byTestId('signin-card'))).toHaveLength(
      0,
    );
  });

  it('shows the site and the reason, with Open browser and Done', () => {
    open();
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('signin-site')).map((n) => n.props.children)).toEqual([
      'portal.acme.com',
    ]);
    expect(findAllHost(r.root, byTestId('signin-reason')).map((n) => n.props.children)).toEqual([
      handoff.reason,
    ]);
    // The card is the only prompt: no status line repeats it.
    expect(findAllHost(r.root, byTestId('browser-status'))).toHaveLength(0);
    const setView = vi.fn();
    actSync(() => useBrowserHandoffStore.setState({ setView }));
    actSync(() => findHost(r.root, byTestId('signin-open')).props.onPress());
    expect(setView).toHaveBeenCalledWith('c1', 'open');
    actSync(() => findHost(r.root, byTestId('signin-done')).props.onPress());
    expect(safeSend).toHaveBeenCalledWith({
      type: 'patch.browser_handoff.control',
      chatId: 'c1',
      handoffId: 'h1',
      action: 'done',
    });
  });
});
