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
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import LifecycleScreen from '../app/lifecycle/[kind]';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { snoozeChatSpy } = vi.hoisted(() => ({
  snoozeChatSpy: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    snoozeChat: snoozeChatSpy,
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

const snoozedScreen = (): ReturnType<typeof renderRN> => {
  __setLocalSearchParams({ kind: 'snoozed' });
  return renderRN(<LifecycleScreen />);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  __clearAllMmkv();
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    daemon: 'online',
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
  snoozeChatSpy.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Snoozed — membership', () => {
  it('draws a snoozed chat on its screen and takes it out of its project', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'c1', name: 'Sleeping chat', folder: '/work', snoozedUntil: IN_AN_HOUR }),
        row({ chatId: 'c2', name: 'Awake chat', folder: '/work' }),
      ]);
    const screen = snoozedScreen();
    expect(hasText(screen.root, 'Sleeping chat')).toBe(true);
    expect(hasText(screen.root, 'Awake chat')).toBe(false);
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
    expect(hasText(snoozedScreen().root, 'Sleepy favourite')).toBe(true);
  });

  it('a lapsed snoozedUntil puts the chat straight back in its project, with no event', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'c1', name: 'Woken chat', folder: '/work', snoozedUntil: AN_HOUR_AGO }),
      ]);
    expect(hasText(snoozedScreen().root, 'Woken chat')).toBe(false);
    expect(hasText(renderRN(<ChatsScreen />).root, 'Woken chat')).toBe(true);
  });

  it('shows the snooze empty state when nothing is snoozed', () => {
    useChatStore.getState().hydrate([row({ chatId: 'c1', name: 'Awake chat', folder: '/work' })]);
    expect(hasText(snoozedScreen().root, 'Nothing snoozed')).toBe(true);
  });
});

describe('Snoozed — grouped by when it wakes', () => {
  it('lists Today, Tomorrow, Later and Until done, each with its wake time', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'a', name: 'Alpha', snoozedUntil: IN_AN_HOUR }),
        row({ chatId: 'b', name: 'Bravo', snoozedUntil: TOMORROW }),
        row({ chatId: 'c', name: 'Charlie', snoozedUntil: NEXT_WEEK }),
        row({ chatId: 'd', name: 'Delta', snoozedUntil: SNOOZE_UNTIL_COMPLETE }),
      ]);
    const screen = snoozedScreen();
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

  it("Unsnooze is on the row's swipe tray, and clears the snooze locally and on the server", () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'c1', name: 'Sleeping chat', folder: '/work', snoozedUntil: IN_AN_HOUR }),
      ]);
    const screen = snoozedScreen();
    touchRows(screen.root);
    const tray = findHost(screen.root, byTestId('swipe-tray-left'));
    findHost(tray, (i) => i.props['accessibilityLabel'] === 'Unsnooze chat').props['onPress']();

    expect(snoozeChatSpy).toHaveBeenCalledWith('c1', null);
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBeNull();
  });
});
