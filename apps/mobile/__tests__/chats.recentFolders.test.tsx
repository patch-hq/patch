// Recent projects (spec/14 § Sidebar 4b, spec/15 ## Chats tab): folders with a chat but no
// card on the list — typically every chat in them archived — as entry points for a new chat.
// The roster holds only listed chats' folders, so the server's folder roster is asked
// again whenever that set changes.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  actSync,
  actAsync,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { toastText } from './helpers/errorTitle';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { foldersSpy } = vi.hoisted(() => ({ foldersSpy: vi.fn() }));
vi.mock('../src/api/rest', () => ({ api: { listChatFolders: foldersSpy } }));

type HydrateRow = Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number];
const row = (chatId: string, folder: string, extra: object = {}): HydrateRow =>
  ({
    chatId,
    name: chatId,
    folder,
    hostId: 'h1',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    lastUserActivity: 0,
    ...extra,
  }) as HydrateRow;

const folder = (path: string, lastUpdated: number, hostId = 'h1') => ({
  folder: path,
  hostId,
  lastUpdated,
});

beforeEach(() => {
  __clearAllMmkv();
  foldersSpy.mockReset().mockResolvedValue({ folders: [] });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({
    connection: 'connected',
    daemon: 'online',
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

const recents = (r: ReturnType<typeof renderRN>): string[] =>
  findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('recent-folder-')).map((n) =>
    String(n.props.testID).slice('recent-folder-'.length),
  );

describe('Recent projects', () => {
  it('lists the folders without a card, most recently active first, never one already shown', async () => {
    useChatStore.getState().hydrate([row('a', '/shown')]);
    foldersSpy.mockResolvedValue({
      folders: [folder('/shown', 9), folder('/old', 1), folder('/new', 5)],
    });
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(recents(r)).toEqual(['/new', '/old']);
    expect(hasText(findHost(r.root, byTestId('recent-folders')), 'Recent projects')).toBe(true);
  });

  it('is absent when every folder already has a card', async () => {
    useChatStore.getState().hydrate([row('a', '/shown')]);
    foldersSpy.mockResolvedValue({ folders: [folder('/shown', 9)] });
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(findAllHost(r.root, byTestId('recent-folders'))).toHaveLength(0);
  });

  it('tapping one starts a new chat in that folder, on its host', async () => {
    foldersSpy.mockResolvedValue({ folders: [folder('/archived-only', 5, 'h2')] });
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    actSync(() => findHost(r.root, byTestId('recent-folder-/archived-only')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/new-chat',
      params: { folder: '/archived-only', hostId: 'h2' },
    });
  });

  it('names a project by its folder, with the host only where another host has one of that name', async () => {
    foldersSpy.mockResolvedValue({
      folders: [
        folder('/home/a/portfolio', 3, 'h1'),
        folder('/home/b/portfolio', 2, 'h2'),
        folder('/home/c/other', 1),
      ],
    });
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    const text = findHost(r.root, byTestId('recent-folders'));
    expect(hasText(text, 'portfolio (h1)')).toBe(true);
    expect(hasText(text, 'portfolio (h2)')).toBe(true);
    expect(hasText(text, 'other')).toBe(true);
  });

  it('asks the server again when the roster’s folders change, and not when a row merely moves', async () => {
    useChatStore.getState().hydrate([row('a', '/one')]);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(foldersSpy).toHaveBeenCalledTimes(1);

    actSync(() =>
      useChatStore.getState().mergeRows([row('a', '/one', { lastUserActivity: 5 }) as never]),
    );
    expect(foldersSpy).toHaveBeenCalledTimes(1);

    actSync(() => useChatStore.getState().mergeRows([row('b', '/two') as never]));
    await actAsync(async () => {});
    expect(foldersSpy).toHaveBeenCalledTimes(2);
    expect(r).toBeDefined();
  });

  it('a failed load raises a toast rather than an empty list', async () => {
    foldersSpy.mockRejectedValue(new Error('boom'));
    renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Couldn’t load projects: boom',
    );
  });
});
