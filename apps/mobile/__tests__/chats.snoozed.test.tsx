// The Snoozed screen (spec/15 ## Lifecycle screens, spec/04 § Snooze).
//
// A snoozed chat is drawn on that screen and NOWHERE else in the Chats tab: it
// leaves the Pinned and project cards until its wake time passes, then returns
// on its own with no event needed — every check here is against the clock, which
// the roster index reads like everything else (a faked `Date.now()`).

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  textOf,
  touchRows,
  actAsync,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import LifecycleScreen from '../app/lifecycle/[kind]';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';

import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import '../src/stores/pendingRows';
vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { snoozeChatSpy, queryChatsSpy } = vi.hoisted(() => ({
  snoozeChatSpy: vi.fn().mockResolvedValue(undefined),
  queryChatsSpy: vi.fn(),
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
    folder: '',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    snoozedUntil: null,
    ...overrides,
  };
}

const NOW = new Date('2026-08-25T10:00:00Z').getTime();
const HOUR = 60 * 60_000;
const IN_AN_HOUR = NOW + HOUR;
const TOMORROW = NOW + 24 * HOUR;
const NEXT_WEEK = NOW + 4 * 24 * HOUR;
const AN_HOUR_AGO = NOW - HOUR;

/** The Snoozed screen, the server answering with `rows`. */
const snoozedScreen = async (rows: HydrateRow[] = []): Promise<ReturnType<typeof renderRN>> => {
  queryChatsSpy.mockResolvedValue({
    chats: rows.map((r) => ({ hostId: 'd1', permissionMode: 'default', pendingWake: null, ...r })),
    total: rows.length,
    nextCursor: null,
  });
  __setLocalSearchParams({ kind: 'snoozed' });
  const r = renderRN(<LifecycleScreen />);
  await actAsync(async () => {});
  return r;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  __clearAllMmkv();
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
  resetOutbox();
  snoozeChatSpy.mockClear();
  mockClientApi({ snoozeChat: snoozeChatSpy });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Snoozed — membership', () => {
  it('takes a snoozed chat out of its project', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'c1', name: 'Sleeping chat', folder: '/work', snoozedUntil: IN_AN_HOUR }),
        row({ chatId: 'c2', name: 'Awake chat', folder: '/work' }),
      ]);
    const tab = renderRN(<ChatsScreen />);
    expect(hasText(tab.root, 'Sleeping chat')).toBe(false);
    expect(hasText(tab.root, 'Awake chat')).toBe(true);
  });

  it('takes a snoozed chat out of Pinned too', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'p1', name: 'Sleepy favourite', pinned: true, snoozedUntil: IN_AN_HOUR }),
      ]);
    const tab = renderRN(<ChatsScreen />);
    expect(hasText(tab.root, 'Pinned')).toBe(false);
  });

  it('a lapsed snoozedUntil puts the chat straight back in its project, with no event', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'c1', name: 'Woken chat', folder: '/work', snoozedUntil: AN_HOUR_AGO }),
      ]);
    expect(hasText(renderRN(<ChatsScreen />).root, 'Woken chat')).toBe(true);
  });

  it('shows the snooze empty state when nothing is snoozed', async () => {
    expect(hasText((await snoozedScreen()).root, 'Nothing snoozed')).toBe(true);
  });
});

describe('Snoozed — grouped by when it wakes', () => {
  it('lists Today, Tomorrow, Later and Until done, each with its wake time', async () => {
    const screen = await snoozedScreen([
      row({ chatId: 'a', name: 'Alpha', snoozedUntil: IN_AN_HOUR }),
      row({ chatId: 'b', name: 'Bravo', snoozedUntil: TOMORROW }),
      row({ chatId: 'c', name: 'Charlie', snoozedUntil: NEXT_WEEK }),
      row({ chatId: 'd', name: 'Delta', snoozedUntil: SNOOZE_UNTIL_COMPLETE }),
    ]);
    const headers = ['Today', 'Tomorrow', 'Later', 'Until done'];
    const text = textOf(screen.root);
    expect(headers.map((h) => text.indexOf(h))).toEqual(
      [...headers.map((h) => text.indexOf(h))].sort((x, y) => x - y),
    );
    expect(headers.every((h) => hasText(screen.root, h))).toBe(true);
    expect(textOf(findHost(screen.root, byTestId('row-time-a')))).toBe('11:00');
    expect(textOf(findHost(screen.root, byTestId('row-time-b')))).toBe('Wed');
    expect(textOf(findHost(screen.root, byTestId('row-time-c')))).toBe('Sat');
    expect(findAllHost(screen.root, byTestId('row-time-d'))).toHaveLength(0);
  });

  it("Unsnooze is on the row's swipe tray, and clears the snooze on the server", async () => {
    const screen = await snoozedScreen([
      row({ chatId: 'c1', name: 'Sleeping chat', folder: '/work', snoozedUntil: IN_AN_HOUR }),
    ]);
    touchRows(screen.root);
    const tray = findHost(screen.root, byTestId('swipe-tray-left'));
    findHost(tray, (i) => i.props['accessibilityLabel'] === 'Unsnooze chat').props['onPress']();

    await vi.waitFor(() =>
      expect(snoozeChatSpy).toHaveBeenCalledWith('c1', null, undefined, false, expect.anything()),
    );
  });
});
