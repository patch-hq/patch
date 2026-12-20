// app/chats/[chatId].tsx — a chat id the roster does not hold is looked up by
// id: an archived chat opens as itself, an unknown id is "Chat not found" with
// no call button, and neither can fall through to another chat.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, flush } from './testUtils/render';
import { useChatStore } from '@patch/client';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __setLocalSearchParams } from './stubs/expo-router';

const getChat = vi.hoisted(() => vi.fn());
const startVoiceCall = vi.hoisted(() => vi.fn());
vi.mock('../src/api/rest', async (orig) => ({
  ...(await orig<typeof import('../src/api/rest')>()),
  api: {
    getChat,
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall, startDirectVoiceCall: vi.fn() }));

const entry = (over: Record<string, unknown>): Record<string, unknown> => ({
  chatId: 'arch1',
  name: 'Archived one',
  folder: '~/p',
  chatStatus: { state: 'idle', since: 0 },
  status: 'archived',
  pinned: false,
  pinnedAt: null,
  lastUpdated: 1,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  useChatStore.getState().hydrate([
    {
      chatId: 'other',
      name: 'Delivery Plan Review',
      folder: '~/p',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: true,
      pinnedAt: 1,
      lastUpdated: 1,
    },
  ]);
});

describe('a chat the roster does not hold', () => {
  it('an archived chat opens as itself', async () => {
    getChat.mockResolvedValue(entry({}));
    __setLocalSearchParams({ chatId: 'arch1' });
    useActiveChatStore.getState().setActiveChat('arch1');
    const Screen = (await import('../app/chats/[chatId]')).default;
    const view = renderRN(<Screen />);
    await flush();
    const text = JSON.stringify(view.toJSON());
    expect(getChat).toHaveBeenCalledWith('arch1');
    expect(text).toContain('Archived one');
    expect(text).not.toContain('Delivery Plan Review');
    expect(useChatStore.getState().chats['arch1']?.status).toBe('archived');
  });

  it('an unknown id says Chat not found and offers no call', async () => {
    const { ApiError } = await vi.importActual<typeof import('../src/api/rest')>('../src/api/rest');
    getChat.mockRejectedValue(new ApiError(404, 'not_found', null));
    __setLocalSearchParams({ chatId: 'nope' });
    useActiveChatStore.getState().setActiveChat('nope');
    const Screen = (await import('../app/chats/[chatId]')).default;
    const view = renderRN(<Screen />);
    await flush();
    const text = JSON.stringify(view.toJSON());
    expect(text).toContain('Chat not found');
    expect(text).not.toContain('Start voice call');
    expect(text).not.toContain('Delivery Plan Review');
    expect(startVoiceCall).not.toHaveBeenCalled();
  });
});
