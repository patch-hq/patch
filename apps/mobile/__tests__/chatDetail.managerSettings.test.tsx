// app/chats/[chatId].tsx — the Manager's ⋯ menu carries Manager settings, which
// opens Settings → Manager, and the reach switch (spec/15 § Voice tab (Manager));
// no other chat has them.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { renderRN, findHost, queryHost, byLabel, byTestId, actSync } from './testUtils/render';
import { seedSettings } from './testUtils/settingsFixtures';
import { useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __setLocalSearchParams, routerMock } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
  },
}));
const wsMock = {
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
};
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));
const toggleReachMock = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/reach', () => ({ toggleReach: toggleReachMock }));

let ChatDetailScreen: React.ComponentType;

beforeEach(async () => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
});

function seed(chatId: string): void {
  useChatStore.getState().hydrate([
    {
      chatId,
      name: 'Chat',
      hostId: 'd1',
      folder: '~/p',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'default',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
}

const openMenu = (r: ReturnType<typeof renderRN>): void =>
  actSync(() => findHost(r.root, byLabel('More')).props.onPress());

describe('chat-detail — Manager settings and reach in the ⋯ menu', () => {
  it('a regular chat has neither', () => {
    seed('c1');
    __setLocalSearchParams({ chatId: 'c1' });
    useActiveChatStore.getState().setActiveChat('c1');
    const r = renderRN(<ChatDetailScreen />);
    openMenu(r);
    expect(queryHost(r.root, byTestId('chat-manager-settings'))).toBeNull();
    expect(queryHost(r.root, byTestId('reach-switch'))).toBeNull();
  });

  it('the header itself never carries them, even on the Manager', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    useActiveChatStore.getState().setActiveChat(SPECIAL_THREAD_IDS.manager);
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('chat-manager-settings'))).toBeNull();
    expect(queryHost(r.root, byTestId('reach-switch'))).toBeNull();
  });

  it('the Manager’s menu shows reach as ticked only when auto-notify', () => {
    seedSettings();
    seed(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    useActiveChatStore.getState().setActiveChat(SPECIAL_THREAD_IDS.manager);
    const r = renderRN(<ChatDetailScreen />);
    openMenu(r);
    expect(findHost(r.root, byTestId('reach-switch')).props.accessibilityState).toMatchObject({
      selected: false,
    });
  });

  it('tapping reach flips it', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    useActiveChatStore.getState().setActiveChat(SPECIAL_THREAD_IDS.manager);
    const r = renderRN(<ChatDetailScreen />);
    openMenu(r);
    actSync(() => findHost(r.root, byTestId('reach-switch')).props.onPress());
    expect(toggleReachMock).toHaveBeenCalledTimes(1);
  });

  it('the Manager settings item opens Settings → Manager', () => {
    seed(SPECIAL_THREAD_IDS.manager);
    __setLocalSearchParams({ chatId: SPECIAL_THREAD_IDS.manager });
    useActiveChatStore.getState().setActiveChat(SPECIAL_THREAD_IDS.manager);
    const r = renderRN(<ChatDetailScreen />);
    openMenu(r);
    actSync(() => findHost(r.root, byTestId('chat-manager-settings')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/settings/manager');
  });
});
