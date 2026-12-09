// An account with thousands of chats (the real one holds 7,156 hidden and 1,258
// archived). Opening the Chats tab, or its Hidden section, must do work bounded
// by what is on screen, never by the account's size: the phone's JS thread
// stalled for tens of seconds when the Hidden section pulled all of them.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, findAllHost, byType, actSync, actAsync } from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { setSectionOpen } from '../src/lib/sectionCollapse';
import { SECTION_PAGE_SIZE } from '../src/lib/archivedChats';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { listHiddenSpy, listArchivedSpy } = vi.hoisted(() => ({
  listHiddenSpy: vi.fn(),
  listArchivedSpy: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    chatSectionCounts: vi.fn().mockResolvedValue({
      archived: 1258,
      snoozed: 0,
      hidden: 7156,
      deleted: 0,
      automations: 7379,
    }),
    listArchivedChats: listArchivedSpy,
    listHiddenChats: listHiddenSpy,
  },
}));

const { drawn } = vi.hoisted(() => ({ drawn: new Map<string, number>() }));
vi.mock('../src/lib/hostLabel', () => ({
  useAmbiguousHostLabel: (row: { chatId: string }) => {
    drawn.set(row.chatId, (drawn.get(row.chatId) ?? 0) + 1);
    return null;
  },
}));

const HIDDEN_TOTAL = 7156;

function wireRow(chatId: string, over: object = {}) {
  return {
    chatId,
    name: chatId,
    hostId: 'h',
    folder: '/f',
    permissionMode: 'default',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 1,
    pendingWake: null,
    snoozedUntil: null,
    hidden: false,
    ...over,
  };
}

function servedHidden(): (o: { limit: number; cursor?: string }) => Promise<unknown> {
  const all = Array.from({ length: HIDDEN_TOTAL }, (_, i) => wireRow(`x${i}`, { hidden: true }));
  return ({ limit, cursor }) => {
    const start = cursor === undefined ? 0 : all.findIndex((c) => c.chatId === cursor) + 1;
    const chats = all.slice(start, start + limit);
    return Promise.resolve({ chats, nextCursor: chats[chats.length - 1]?.chatId ?? null });
  };
}

const titles = (r: ReturnType<typeof renderRN>): number =>
  findAllHost(r.root, byType('Text')).length;

beforeEach(() => {
  __clearAllMmkv();
  listHiddenSpy.mockReset().mockImplementation(servedHidden());
  listArchivedSpy.mockReset().mockResolvedValue({ chats: [], nextCursor: null });
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    daemon: 'online',
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

describe('Chats tab on an account of 8,500 chats', () => {
  it('draws a bounded number of rows from a store holding every chat', async () => {
    const rows = Array.from({ length: 8_500 }, (_, i) =>
      wireRow(`c${i}`, {
        hidden: i >= 150,
        status: i >= 150 && i % 7 === 0 ? 'archived' : 'active',
      }),
    );
    useChatStore.getState().hydrate(rows as never);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(titles(r)).toBeLessThan(400);
  });

  it('an open Hidden section fetches one page, not the 7,156 hidden chats', async () => {
    setSectionOpen('hidden', true);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(listHiddenSpy).toHaveBeenCalledTimes(1);
    expect(listHiddenSpy).toHaveBeenCalledWith({ limit: SECTION_PAGE_SIZE });
    expect(Object.keys(useChatStore.getState().chats)).toHaveLength(SECTION_PAGE_SIZE);
    expect(titles(r)).toBeLessThan(400);
  });

  it('starting a search fetches one page of each section, not every chat', async () => {
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    const search = findAllHost(r.root, byType('Pressable')).find(
      (p) => p.props.accessibilityLabel === 'Search chats',
    );
    expect(search).toBeDefined();
    actSync(() => search!.props.onPress());
    await actAsync(async () => {});
    expect(listHiddenSpy).toHaveBeenCalledTimes(1);
    expect(listArchivedSpy).toHaveBeenCalledTimes(1);
  });

  it('a streamed message redraws its own row and a reorder only the row that moved', async () => {
    useChatStore
      .getState()
      .hydrate(
        Array.from({ length: 2_000 }, (_, i) =>
          wireRow(`c${i}`, { folder: `/f${i % 4}`, lastUserActivity: i }),
        ) as never,
      );
    renderRN(<ChatsScreen />);
    await actAsync(async () => {});
    expect(drawn.size).toBeGreaterThan(0);
    const settled = new Map(drawn);
    const redrawn = (): string[] =>
      [...drawn].filter(([id, n]) => n !== (settled.get(id) ?? 0)).map(([id]) => id);

    actSync(() =>
      useChatStore
        .getState()
        .applyEvent({ type: 'chat.message', chatId: 'c1996', seq: 9, role: 'user', content: 'hi' }),
    );
    expect(redrawn()).toEqual(['c1996']);

    drawn.forEach((n, id) => settled.set(id, n));
    actSync(() =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'c0',
        hostId: 'h',
        folder: '/f0',
        permissionMode: 'default',
        status: 'active',
        lastUpdated: 5_000,
        lastUserActivity: 5_000,
      } as never),
    );
    expect(redrawn()).toEqual(['c0']);
  });
});
