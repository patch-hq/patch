// "Archive all" in a project's header (spec/15 ## Chats tab § Projects): archives
// every chat the card holds, by query, after the user has seen how many.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, findHost, byTestId, actSync, actAsync } from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { toastText } from './helpers/errorTitle';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { queryChatsSpy, bulkChatsSpy } = vi.hoisted(() => ({
  queryChatsSpy: vi.fn(),
  bulkChatsSpy: vi.fn(),
}));
vi.mock('../src/api/rest', async (orig) => ({
  ...(await orig<typeof import('../src/api/rest')>()),
  api: {
    queryChats: queryChatsSpy,
    bulkChats: bulkChatsSpy,
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
  },
}));

const QUERY = { section: 'active', filters: { folders: ['/work/forage'], hostIds: ['h1'] } };

beforeEach(() => {
  __clearAllMmkv();
  __clearLastAlert();
  queryChatsSpy.mockReset().mockResolvedValue({ chats: [], total: 12, nextCursor: null });
  bulkChatsSpy.mockReset().mockResolvedValue({ done: 12, skipped: [] });
  useUiStore.setState({ errors: [] });
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'One',
      folder: '/work/forage',
      hostId: 'h1',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      snoozedUntil: null,
    },
  ] as never);
  usePresenceStore.setState({
    connection: 'connected',
    daemon: 'online',
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

async function archiveAll(): Promise<void> {
  const r = renderRN(<ChatsScreen />);
  await actAsync(async () => {});
  actSync(() => findHost(r.root, byTestId('folder-archive-/work/forage')).props.onPress());
  await actAsync(async () => {});
}
const confirm = async (text: string): Promise<void> => {
  actSync(() => __getLastAlert()!.buttons!.find((b) => b.text === text)!.onPress!());
  await actAsync(async () => {});
};

describe('Archive all', () => {
  it('counts the project first, confirms the count, then archives by query', async () => {
    await archiveAll();
    expect(queryChatsSpy).toHaveBeenCalledWith({ query: QUERY, limit: 0 });
    expect(__getLastAlert()!.title).toBe('Archive 12 chats in forage?');
    expect(bulkChatsSpy).not.toHaveBeenCalled();
    await confirm('Archive');
    expect(bulkChatsSpy).toHaveBeenCalledWith({
      action: 'archive',
      target: { query: QUERY, except: [], expectedTotal: 12 },
    });
  });

  it('does nothing when the user cancels', async () => {
    await archiveAll();
    await confirm('Cancel');
    expect(bulkChatsSpy).not.toHaveBeenCalled();
  });

  it('says how many were skipped when the server skipped some', async () => {
    bulkChatsSpy.mockResolvedValue({
      done: 11,
      skipped: [{ chatId: 'c9', reason: 'not_applicable' }],
    });
    await archiveAll();
    await confirm('Archive');
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Archive failed: 1 of 12 chats skipped',
    );
  });
});
