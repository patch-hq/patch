// Archiving a conversation on the phone, end to end (spec/04 § Lifecycle): the
// row's swipe tray archives it and it leaves the Chats tab, the tray on the
// Archived screen unarchives it, a refused request puts it back with a toast,
// and another surface's `chat.state` moves it live. Unit coverage of the pieces lives in
// ChatRow / ChatLongPressSheet / chatStore tests; this file drives the screen
// the user sees, with the real store, rows and toggle — only the network is
// mocked.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderRN,
  findAllHost,
  byType,
  hasText,
  actSync,
  actAsync,
  touchRows,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import LifecycleScreen from '../app/lifecycle/[kind]';
import { outbox, useChatStore, usePresenceStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import '../src/stores/pendingRows';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { queryChatsSpy, archiveChatSpy } = vi.hoisted(() => ({
  queryChatsSpy: vi.fn(),
  archiveChatSpy: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    queryChats: queryChatsSpy,
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
  },
}));

type HydrateRow = Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number];

function row(overrides: Partial<HydrateRow> & { chatId: string }): HydrateRow {
  return {
    name: null,
    folder: 'work',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 1,
    lastUserActivity: 1,
    ...overrides,
  };
}

function texts(r: ReturnType<typeof renderRN>): string[] {
  return findAllHost(r.root, byType('Text')).map((t) =>
    typeof t.children[0] === 'string' ? t.children[0] : '',
  );
}

/** The tray button for `label` on the row named `name` (both edges render one; take the first). */
function trayButton(r: ReturnType<typeof renderRN>, name: string, label: string) {
  const surface = findAllHost(r.root, (i) => i.props.testID === 'chat-row-surface').find((s) =>
    hasText(s, name),
  )!;
  const rowRoot = surface.parent!.parent!;
  return findAllHost(rowRoot, (i) => i.props.accessibilityLabel === label)[0]!;
}

beforeEach(() => {
  __clearAllMmkv();
  queryChatsSpy.mockReset().mockResolvedValue({ chats: [], total: 0, nextCursor: null });
  resetOutbox();
  archiveChatSpy.mockReset().mockResolvedValue({ ok: true });
  mockClientApi({ archiveChat: archiveChatSpy });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

const archivedScreen = (): ReturnType<typeof renderRN> => {
  __setLocalSearchParams({ kind: 'archived' });
  return renderRN(<LifecycleScreen />);
};

describe('archiving from the Chats tab', () => {
  it('the tray Archive takes the chat out of its project and tells the server', async () => {
    useChatStore.getState().hydrate([row({ chatId: 'c1', name: 'Plan the trip' })]);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(texts(r).filter((t) => t === 'Plan the trip')).toHaveLength(1);

    touchRows(r.root);
    actSync(() => trayButton(r, 'Plan the trip', 'Archive chat').props.onPress());
    await actAsync(async () => {});

    // The chat leaves the list at once, before the server has answered.
    expect(hasText(r.root, 'Plan the trip')).toBe(false);
    await vi.waitFor(() =>
      expect(archiveChatSpy).toHaveBeenCalledWith('c1', true, expect.anything()),
    );
  });

  it('archiving one chat leaves its neighbours in the list', async () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'c1', name: 'Keep me', lastUpdated: 2 }),
        row({ chatId: 'c2', name: 'Put me away', lastUpdated: 1 }),
      ]);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    touchRows(r.root);
    actSync(() => trayButton(r, 'Put me away', 'Archive chat').props.onPress());
    await actAsync(async () => {});
    expect(hasText(r.root, 'Keep me')).toBe(true);
    expect(hasText(r.root, 'Put me away')).toBe(false);
    expect(useChatStore.getState().chats['c1']!.status).toBe('active');
  });

  it("a refused archive is kept as not sent, with the server's reason and no toast", async () => {
    archiveChatSpy.mockRejectedValue(new Error('host offline'));
    useChatStore.getState().hydrate([row({ chatId: 'c1', name: 'Plan the trip' })]);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    touchRows(r.root);
    actSync(() => trayButton(r, 'Plan the trip', 'Archive chat').props.onPress());
    await vi.waitFor(() => expect(outbox.list()[0]?.failure?.detail).toContain('host offline'));
    expect(useUiStore.getState().errors).toEqual([]);
  });
});

describe('unarchiving from the Archived screen', () => {
  it("lists the server's chats; their tray Unarchive takes them off the screen", async () => {
    queryChatsSpy.mockResolvedValueOnce({
      total: 1,
      chats: [
        {
          chatId: 'a1',
          name: 'Old project',
          hostId: 'd1',
          folder: 'work',
          chatStatus: { state: 'idle', since: 0 },
          permissionMode: 'default',
          status: 'archived',
          pinned: false,
          pinnedAt: null,
          lastUpdated: 5,
          pendingWake: null,
          snoozedUntil: null,
        },
      ],
      nextCursor: null,
    });
    const r = archivedScreen();
    await actAsync(async () => {});
    expect(queryChatsSpy.mock.lastCall![0].query.section).toBe('archived');
    expect(hasText(r.root, 'Old project')).toBe(true);

    touchRows(r.root);
    actSync(() => trayButton(r, 'Old project', 'Unarchive chat').props.onPress());
    await actAsync(async () => {});

    await vi.waitFor(() =>
      expect(archiveChatSpy).toHaveBeenCalledWith('a1', false, expect.anything()),
    );
    // The server says chats moved; the screen asks again and the chat is no longer on it.
    queryChatsSpy.mockResolvedValue({ chats: [], total: 0, nextCursor: null });
    actSync(() => useChatStore.getState().hydrate([]));
    await actAsync(async () => {});
    expect(hasText(r.root, 'Old project')).toBe(false);
  });
});

describe('archiving on another surface', () => {
  it('a chat.state flip to archived takes the row off the Chats tab, and back on unarchive', async () => {
    useChatStore.getState().hydrate([row({ chatId: 'c1', name: 'Shared chat' })]);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    const flip = (status: 'archived' | 'active', lastUpdated: number) =>
      actSync(() =>
        useChatStore.getState().applyEvent({
          type: 'chat.state',
          chatId: 'c1',
          chatStatus: { state: 'idle', since: 0 },
          permissionMode: 'default',
          status,
          lastUpdated,
        }),
      );

    flip('archived', 10);
    expect(hasText(r.root, 'Shared chat')).toBe(false);
    expect(archiveChatSpy).not.toHaveBeenCalled();

    flip('active', 20);
    expect(hasText(r.root, 'Shared chat')).toBe(true);
  });
});
