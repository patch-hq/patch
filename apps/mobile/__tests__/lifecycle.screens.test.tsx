// The Hidden, Deleted and Automations screens (spec/15 ## Lifecycle screens, spec/04
// § Hidden): chats the cold-start roster leaves out, paged from the server as the list
// is scrolled and kept live from there by `chat.state`. One shell for all three: each
// differs only by the query it pages and what keeps a row on it.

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
  touchRows,
} from './testUtils/render';
import LifecycleScreen from '../app/lifecycle/[kind]';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { toastText } from './helpers/errorTitle';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { listChatsPageSpy, hideChatSpy } = vi.hoisted(() => ({
  listChatsPageSpy: vi.fn(),
  hideChatSpy: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    listChatsPage: listChatsPageSpy,
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
    hideChat: hideChatSpy,
  },
}));

function entry(chatId: string, over: object = {}): object {
  return {
    chatId,
    name: `Chat ${chatId}`,
    hostId: 'd1',
    folder: '/jobs',
    chatStatus: { state: 'idle', since: 0 },
    permissionMode: 'default',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 5,
    pendingWake: null,
    snoozedUntil: null,
    ...over,
  };
}

const screen = (kind: string): ReturnType<typeof renderRN> => {
  __setLocalSearchParams({ kind });
  return renderRN(<LifecycleScreen />);
};

beforeEach(() => {
  __clearAllMmkv();
  listChatsPageSpy.mockReset().mockResolvedValue({ chats: [], nextCursor: null });
  hideChatSpy.mockReset().mockResolvedValue({ ok: true });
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

describe.each([
  ['hidden', 'hidden=only', 'Hidden', { hidden: true }],
  ['deleted', 'deleted=only', 'Deleted', { status: 'deleted' }],
  ['automations', 'automations=only', 'Automations', { jobId: 'job-1' }],
] as const)('%s screen', (kind, filter, title, belongs) => {
  it('is titled, and fetches its query: one page, none before it opens', async () => {
    expect(listChatsPageSpy).not.toHaveBeenCalled();
    const r = screen(kind);
    await actAsync(async () => {});
    expect(hasText(r.root, title)).toBe(true);
    expect(listChatsPageSpy).toHaveBeenCalledTimes(1);
    expect(listChatsPageSpy).toHaveBeenCalledWith(filter, { limit: 30 });
  });

  it('lists what the server returns, drawn once', async () => {
    listChatsPageSpy.mockResolvedValue({ chats: [entry('h1', belongs)], nextCursor: null });
    const r = screen(kind);
    await actAsync(async () => {});
    expect(
      findAllHost(r.root, (i) => i.props.accessibilityLabel === 'Open chat Chat h1'),
    ).toHaveLength(1);
  });

  it('says so when there is nothing on it', async () => {
    const r = screen(kind);
    await actAsync(async () => {});
    expect(findAllHost(r.root, byTestId('empty-state'))).toHaveLength(1);
  });

  it('a failed fetch raises a toast', async () => {
    listChatsPageSpy.mockRejectedValue(new Error('boom'));
    screen(kind);
    await actAsync(async () => {});
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Couldn’t load chats: boom',
    );
  });

  it('back returns to the Chats tab', async () => {
    const r = screen(kind);
    routerMock.canGoBack.mockReturnValue(false);
    actSync(() => findHost(r.root, (i) => i.props.accessibilityLabel === 'Back').props.onPress());
    expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });
});

describe('an unknown screen', () => {
  it('is an error, not an empty page', () => {
    __setLocalSearchParams({ kind: 'nope' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderRN(<LifecycleScreen />)).toThrow('unknown lifecycle screen: nope');
  });
});

describe('paging', () => {
  it('asks for the next page, by its cursor, only when scrolled near the end', async () => {
    listChatsPageSpy
      .mockResolvedValueOnce({ chats: [entry('h1', { hidden: true })], nextCursor: 'c1' })
      .mockResolvedValueOnce({ chats: [entry('h2', { hidden: true })], nextCursor: null });
    const r = screen('hidden');
    await actAsync(async () => {});
    expect(listChatsPageSpy).toHaveBeenCalledTimes(1);
    const list = findHost(r.root, byTestId('lifecycle-list-hidden'));
    actSync(() => list.props.onEndReached());
    await actAsync(async () => {});
    expect(listChatsPageSpy).toHaveBeenLastCalledWith('hidden=only', { limit: 30, cursor: 'c1' });
    expect(hasText(r.root, 'Chat h1')).toBe(true);
    expect(hasText(r.root, 'Chat h2')).toBe(true);
    actSync(() => list.props.onEndReached());
    await actAsync(async () => {});
    expect(listChatsPageSpy).toHaveBeenCalledTimes(2);
  });

  it('a page that says nothing about a next one is an error, not the end', async () => {
    listChatsPageSpy.mockResolvedValue({ chats: [entry('h1', { hidden: true })] });
    screen('hidden');
    await actAsync(async () => {});
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Couldn’t load chats: the server said nothing about a next page',
    );
  });
});

describe('hidden — rows stay live', () => {
  const state = (hidden: boolean): void =>
    actSync(() =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'h1',
        chatStatus: { state: 'running', since: 0 },
        permissionMode: 'default',
        lastUpdated: 10,
        hidden,
      } as never),
    );

  it('a chat shown elsewhere drops off the screen and appears on the Chats tab', async () => {
    listChatsPageSpy.mockResolvedValue({
      chats: [entry('h1', { hidden: true })],
      nextCursor: null,
    });
    const hiddenScreen = screen('hidden');
    await actAsync(async () => {});
    const tab = renderRN(<ChatsScreen />);
    expect(hasText(tab.root, 'Chat h1')).toBe(false);
    state(false);
    expect(hasText(hiddenScreen.root, 'Chat h1')).toBe(false);
    expect(hasText(tab.root, 'Chat h1')).toBe(true);
  });

  it('a hidden chat is on no list of the Chats tab', async () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'h1',
        name: 'Quiet job',
        folder: '/work',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: true,
        pinnedAt: 1,
        lastUpdated: 0,
        snoozedUntil: Date.now() + 3_600_000,
        hidden: true,
      },
    ] as never);
    const tab = renderRN(<ChatsScreen />);
    expect(hasText(tab.root, 'Quiet job')).toBe(false);
    expect(hasText(tab.root, 'Pinned')).toBe(false);
  });

  it('a chat.state that omits `hidden` leaves it hidden', () => {
    useChatStore.getState().mergeRows([entry('h1', { hidden: true }) as never]);
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'h1',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'default',
      lastUpdated: 10,
    } as never);
    expect(useChatStore.getState().chats['h1']?.hidden).toBe(true);
  });
});

describe('hidden — Show', () => {
  async function hiddenWithRow(): Promise<ReturnType<typeof renderRN>> {
    listChatsPageSpy.mockResolvedValue({
      chats: [entry('h1', { hidden: true })],
      nextCursor: null,
    });
    const r = screen('hidden');
    await actAsync(async () => {});
    touchRows(r.root);
    return r;
  }
  const press = (r: ReturnType<typeof renderRN>): void =>
    actSync(() =>
      findHost(
        findHost(r.root, byTestId('swipe-tray-left')),
        (i) => i.props['accessibilityLabel'] === 'Show chat',
      ).props['onPress'](),
    );

  it("is on the hidden row's tray in Pin's place, and takes the chat off the screen", async () => {
    const r = await hiddenWithRow();
    const tray = findHost(r.root, byTestId('swipe-tray-left'));
    expect(findAllHost(tray, (i) => i.props['accessibilityLabel'] === 'Pin chat')).toHaveLength(0);
    press(r);
    await actAsync(async () => {});
    expect(hideChatSpy).toHaveBeenCalledWith('h1', false);
    expect(hasText(r.root, 'Chat h1')).toBe(false);
  });

  it('a refused Show leaves the chat on the screen and raises a toast', async () => {
    hideChatSpy.mockRejectedValue(new Error('no such chat'));
    const r = await hiddenWithRow();
    press(r);
    await actAsync(async () => {});
    expect(hasText(r.root, 'Chat h1')).toBe(true);
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Show failed: no such chat',
    );
  });
});
