// app/chats/[chatId].tsx — spec/04 § Branching: an edited turn is a fork point, and the track
// switcher under it pages between the tracks, each a different conversation.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, hasText, actSync } from './testUtils/render';
import { useChatStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __setLocalSearchParams } from './stubs/expo-router';

const ws = vi.hoisted(() => ({
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
  restartHistory: vi.fn(),
}));
vi.mock('../src/api/ws', () => ({ getWs: () => ws }));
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

const apply = (event: Record<string, unknown>): void =>
  useChatStore.getState().applyEvent({ chatId: 'c1', ...event } as never);

/** Turn 2 was edited: the main track and one edit fork hang off it. */
function seedForked(): void {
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
  apply({ type: 'chat.message', role: 'user', content: 'first draft', seq: 2 });
  apply({ type: 'chat.message', role: 'assistant', content: 'a reply', seq: 3 });
  apply({
    type: 'chat.branches',
    activeBranchId: 'b0',
    branches: [
      { branchId: 'b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 0 },
      { branchId: 'b1', parentBranchId: 'b0', forkFromSeq: 2, label: 'edit 1', createdAt: 1 },
    ],
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  useUiStore.setState({ errors: [] });
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
  __setLocalSearchParams({ chatId: 'c1' });
  useActiveChatStore.getState().setActiveChat('c1');
});

describe('track switcher', () => {
  it('sits under the forked turn and says which track is shown', () => {
    seedForked();
    const r = renderRN(<ChatDetailScreen />);
    expect(hasText(findHost(r.root, byTestId('track-switcher')), '1 of 2')).toBe(true);
    expect(findHost(r.root, byTestId('track-switcher-previous')).props.disabled).toBe(true);
  });

  it('switching asks the host for the track, then replays the chat', () => {
    seedForked();
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findHost(r.root, byTestId('track-switcher-next')).props.onPress());
    expect(ws.send).toHaveBeenCalledWith({
      type: 'chat.branch_switch_request',
      chatId: 'c1',
      branchId: 'b1',
    });
    expect(ws.restartHistory).toHaveBeenCalledWith('c1');
  });

  it('a refused switch is said out loud', () => {
    seedForked();
    ws.send.mockImplementationOnce(() => {
      throw new Error('socket closed');
    });
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findHost(r.root, byTestId('track-switcher-next')).props.onPress());
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(ws.restartHistory).not.toHaveBeenCalled();
  });

  it('a chat that was never forked has none', () => {
    seedForked();
    apply({
      type: 'chat.branches',
      activeBranchId: 'b0',
      branches: [
        { branchId: 'b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 0 },
      ],
    });
    const r = renderRN(<ChatDetailScreen />);
    expect(queryHost(r.root, byTestId('track-switcher'))).toBeNull();
  });
});
