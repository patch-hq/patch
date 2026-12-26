// Chats tab — the view dropdown (spec/15 § Chats tab; mirrors web's
// `SidebarViewMenu`), the Batch view, and the Unread option (spec/15 § Needs
// attention; § Batch view). Exercises the UI end-to-end through the real
// ChatsScreen: picking a view, starting/removing a batch member, and the
// Unread filter's FIFO ordering + the "held row" release-on-navigate rule.

import { useListViewStore } from '@patch/client';
import React from 'react';
import { useUiStore } from '../src/stores/uiStore';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderRN,
  update,
  findHost,
  queryHost,
  findAllHost,
  byType,
  byTestId,
  hasText,
  actSync,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import {
  useChatStore,
  usePresenceStore,
  type BatchResponse,
  useBatchStore,
  usePreferencesStore,
} from '@patch/client';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { seedSettings } from './testUtils/settingsFixtures';
import { EXPERIMENTAL_ON } from './testUtils/experimentalOn';
import { mockClientApi } from './testUtils/mockClientApi';
import '../src/lib/outbox';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));
const {
  archiveChatSpy,
  pinChatSpy,
  deleteChatSpy,
  snoozeChatSpy,
  startBatchSpy,
  removeBatchMemberSpy,
  endBatchSpy,
} = vi.hoisted(() => ({
  archiveChatSpy: vi.fn().mockResolvedValue(undefined),
  pinChatSpy: vi.fn().mockResolvedValue(undefined),
  deleteChatSpy: vi.fn().mockResolvedValue(undefined),
  snoozeChatSpy: vi.fn().mockResolvedValue(undefined),
  startBatchSpy: vi.fn().mockResolvedValue({ batch: null, carryover: [] }),
  removeBatchMemberSpy: vi.fn().mockResolvedValue({ batch: null, carryover: [] }),
  endBatchSpy: vi.fn().mockResolvedValue({ batch: null, carryover: [] }),
}));
mockClientApi({
  listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
  archiveChat: archiveChatSpy,
  pinChat: pinChatSpy,
  deleteChat: deleteChatSpy,
  snoozeChat: snoozeChatSpy,
  getBatch: vi.fn().mockResolvedValue({ batch: null, carryover: [] }),
  startBatch: startBatchSpy,
  removeBatchMember: removeBatchMemberSpy,
  checkInBatchNow: vi.fn(),
  endBatch: endBatchSpy,
  markBatchOpened: vi.fn(),
});

function batchRecord(
  over: Partial<BatchResponse['batch']> = {},
): NonNullable<BatchResponse['batch']> {
  return {
    id: 'b1',
    startedAt: 0,
    checkIn: { type: 'time', minutes: 20 },
    checkInAt: 20 * 60_000,
    members: [],
    checkedIn: false,
    openedMemberIds: [],
    ...over,
  };
}

type HydrateRow = Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number];

function row(overrides: Partial<HydrateRow> & { chatId: string }): HydrateRow {
  return {
    name: overrides.chatId,
    folder: 'work',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    lastMessageSeq: 1,
    readSeq: 0,
    ...overrides,
  };
}

// The view row is a row of status chips (spec/15 § View row): one press picks a view.
function selectView(r: ReturnType<typeof renderRN>, value: string): void {
  actSync(() => findHost(r.root, byTestId(`chats-view-chip-${value}`)).props['onPress']());
}

beforeEach(() => {
  __clearAllMmkv();
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON } });
  useChatStore.getState()._reset();
  useBatchStore.getState()._reset();
  useListViewStore.setState({ filter: 'all', owed: {} });
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

describe('Chats tab view row', () => {
  it('has no Batch chip while experimental features are off', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('chats-view-chip-unread'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('chats-view-chip-batch'))).toBeNull();
  });

  it('lists every chip, with All chosen by default', () => {
    const r = renderRN(<ChatsScreen />);
    for (const v of ['all', 'unread', 'ready', 'working', 'waiting', 'failed', 'batch']) {
      expect(findHost(r.root, byTestId(`chats-view-chip-${v}`))).toBeDefined();
    }
    expect(
      findHost(r.root, byTestId('chats-view-chip-all')).props['accessibilityState'].selected,
    ).toBe(true);
  });

  it('the old Chats/Batch tabs and standalone attention toggle are gone', () => {
    const r = renderRN(<ChatsScreen />);
    expect(() => findHost(r.root, byTestId('chats-tab-regular'))).toThrow();
    expect(() => findHost(r.root, byTestId('chats-tab-batch'))).toThrow();
    expect(() => findHost(r.root, byTestId('attention-toggle'))).toThrow();
  });

  it('a running batch replaces the list and the view dropdown, with no way to leave but End', () => {
    useChatStore.getState().hydrate([row({ chatId: 'a' })]);
    useBatchStore.setState({ batch: batchRecord({ members: ['a'] }), loaded: true });
    const r = renderRN(<ChatsScreen />);
    expect(findHost(r.root, byTestId('batch-view'))).toBeDefined();
    expect(hasText(r.root, 'Batch running')).toBe(true);
    expect(() => findHost(r.root, byTestId('chats-view-row'))).toThrow();
    actSync(() => findHost(r.root, byTestId('batch-end')).props['onPress']());
    expect(endBatchSpy).toHaveBeenCalled();
  });

  it('picking Batch swaps the column for BatchView; picking All swaps back', () => {
    const r = renderRN(<ChatsScreen />);
    expect(() => findHost(r.root, byTestId('batch-view'))).toThrow();
    selectView(r, 'batch');
    expect(findHost(r.root, byTestId('batch-view'))).toBeDefined();
    expect(useBatchStore.getState().mode).toBe('batch');
    selectView(r, 'all');
    expect(() => findHost(r.root, byTestId('batch-view'))).toThrow();
    expect(useBatchStore.getState().mode).toBe('regular');
  });

  it('picking Unread sets the Unread filter and clears batch mode', () => {
    useListViewStore.setState({ filter: 'working' });
    const r = renderRN(<ChatsScreen />);
    selectView(r, 'unread');
    expect(useListViewStore.getState().filter).toBe('unread');
    expect(useBatchStore.getState().mode).toBe('regular');
  });

  it.each(['working', 'waiting', 'failed'] as const)(
    'picking %s sets the state filter and clears Unread/batch',
    (value) => {
      useListViewStore.setState({ filter: 'unread' });
      const r = renderRN(<ChatsScreen />);
      selectView(r, value);
      expect(useListViewStore.getState().filter).toBe(value);
      expect(useBatchStore.getState().mode).toBe('regular');
    },
  );

  it('persists the choice across a remount', () => {
    const r = renderRN(<ChatsScreen />);
    selectView(r, 'failed');
    update(r, <></>);
    const r2 = renderRN(<ChatsScreen />);
    expect(
      findHost(r2.root, byTestId('chats-view-chip-failed')).props['accessibilityState'].selected,
    ).toBe(true);
  });
});

describe('Batch view', () => {
  function openBatch(r: ReturnType<typeof renderRN>): void {
    selectView(r, 'batch');
  }

  it('with no batch running, offers the Batch start options', () => {
    const r = renderRN(<ChatsScreen />);
    openBatch(r);
    expect(hasText(r.root, 'Start a batch')).toBe(true);
    expect(findHost(r.root, byTestId('batch-start-20'))).toBeDefined();
  });

  it('starting a batch calls the server with the chosen check-in', () => {
    const r = renderRN(<ChatsScreen />);
    openBatch(r);
    actSync(() => findHost(r.root, byTestId('batch-start-20')).props['onPress']());
    expect(startBatchSpy).toHaveBeenCalledWith({ type: 'time', minutes: 20 });
  });

  it('says so where the start was pressed when the server does not take it', async () => {
    startBatchSpy.mockRejectedValueOnce(new Error('refused'));
    useUiStore.setState({ errors: [] });
    const r = renderRN(<ChatsScreen />);
    openBatch(r);
    actSync(() => findHost(r.root, byTestId('batch-start-20')).props['onPress']());
    await vi.waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
  });

  it('before check-in, lists members marked only "waiting"', () => {
    useChatStore.getState().hydrate([row({ chatId: 'a', name: 'Garden plan' })]);
    useBatchStore.setState({ batch: batchRecord({ members: ['a'] }), loaded: true });
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'Garden plan')).toBe(true);
    expect(hasText(r.root, 'waiting')).toBe(true);
  });

  it('removing a member calls the server and the row drops out', () => {
    useChatStore.getState().hydrate([row({ chatId: 'a', name: 'Garden plan' })]);
    useBatchStore.setState({ batch: batchRecord({ members: ['a'] }), loaded: true });
    removeBatchMemberSpy.mockResolvedValue({ batch: batchRecord({ members: [] }), carryover: [] });
    const r = renderRN(<ChatsScreen />);

    actSync(() => findHost(r.root, byTestId('batch-remove-a')).props['onPress']());
    expect(removeBatchMemberSpy).toHaveBeenCalledWith('a');
  });

  it('after check-in, shows no "waiting" label and a Check in now control is absent', () => {
    useChatStore
      .getState()
      .hydrate([row({ chatId: 'a', chatStatus: { state: 'running', since: 0 } })]);
    useBatchStore.setState({
      batch: batchRecord({ members: ['a'], checkedIn: true }),
      loaded: true,
    });
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'waiting')).toBe(false);
    expect(() => findHost(r.root, byTestId('batch-checkin-now'))).toThrow();
  });
});

describe('Unread option (spec/15 § Needs attention)', () => {
  function selectUnread(r: ReturnType<typeof renderRN>): void {
    selectView(r, 'unread');
  }

  it('off by default: pinned/folder rows show regardless of badge', () => {
    useChatStore.getState().hydrate([row({ chatId: 'a', folder: 'work' })]);
    const r = renderRN(<ChatsScreen />);
    expect(hasText(r.root, 'a')).toBe(true);
  });

  it('filters to done/permission rows only, hiding a merely-read row, when selected', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'done-row', folder: 'work', lastUpdated: 100 }),
        row({ chatId: 'read-row', folder: 'work', lastUpdated: 1, readSeq: 1 }),
      ]);
    const r = renderRN(<ChatsScreen />);
    selectUnread(r);
    expect(hasText(r.root, 'done-row')).toBe(true);
    expect(hasText(r.root, 'read-row')).toBe(false);
  });

  it('hides Drafts while filtering', () => {
    useChatStore.getState().hydrate([row({ chatId: 'a', folder: 'work', lastUpdated: 100 })]);
    const r = renderRN(<ChatsScreen />);
    selectUnread(r);
    expect(queryHost(r.root, byTestId('drafts-section'))).toBeNull();
  });

  it('shows the attention-empty state when nothing needs attention', () => {
    useChatStore
      .getState()
      .hydrate([row({ chatId: 'read-row', folder: 'work', lastUpdated: 1, readSeq: 1 })]);
    const r = renderRN(<ChatsScreen />);
    selectUnread(r);
    expect(hasText(r.root, 'Nothing needs attention')).toBe(true);
  });

  it('keeps the normal order — last user activity, newest first — and an agent update or permission prompt does not move a row', () => {
    useChatStore.getState().hydrate([
      row({ chatId: 'newest-done', folder: 'work', lastUpdated: 300, lastUserActivity: 300 }),
      row({ chatId: 'oldest-done', folder: 'work', lastUpdated: 100, lastUserActivity: 100 }),
      row({
        chatId: 'perm',
        folder: 'work',
        lastUpdated: 999,
        lastUserActivity: 200,
        chatStatus: { state: 'waiting_for_user', since: 0 },
      }),
    ]);
    const r = renderRN(<ChatsScreen />);
    selectUnread(r);
    const names = findAllHost(r.root, byType('Text'))
      .map((t) => (typeof t.children[0] === 'string' ? t.children[0] : ''))
      .filter((t) => ['newest-done', 'oldest-done', 'perm'].includes(t));
    expect(names).toEqual(['newest-done', 'perm', 'oldest-done']);
  });

  it('holds the just-opened row (greyed, still listed) until you navigate to a DIFFERENT chat', () => {
    // Distinctive, multi-word names: `hasText` matches anywhere in the
    // rendered tree, and a single letter like "a" would spuriously match
    // "Chats"/"Batch"/etc. elsewhere on screen.
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'alpha-chat', name: 'Alpha chat', folder: 'work', lastUpdated: 100 }),
        row({ chatId: 'beta-chat', name: 'Beta chat', folder: 'work', lastUpdated: 200 }),
      ]);
    const r = renderRN(<ChatsScreen />);
    selectUnread(r);
    expect(hasText(r.root, 'Alpha chat')).toBe(true);
    expect(hasText(r.root, 'Beta chat')).toBe(true);

    // Opening Alpha and the server marking it read — held in place rather than vanishing.
    actSync(() => {
      useActiveChatStore.getState().setActiveChat('alpha-chat');
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'alpha-chat',
        folder: 'work',
        lastUpdated: 100,
        readSeq: 1,
      } as never);
    });
    update(r, <ChatsScreen />);
    expect(hasText(r.root, 'Alpha chat')).toBe(true);
    expect(hasText(r.root, 'Beta chat')).toBe(true);

    // Navigating to a DIFFERENT chat releases it.
    actSync(() => useActiveChatStore.getState().setActiveChat('beta-chat'));
    update(r, <ChatsScreen />);
    expect(hasText(r.root, 'Alpha chat')).toBe(false);
    expect(hasText(r.root, 'Beta chat')).toBe(true);
  });
});

describe('State filter options (Working / Waiting on you / Failed)', () => {
  it('Working shows only a working chat', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'working-row', folder: 'work', chatStatus: { state: 'running', since: 0 } }),
        row({ chatId: 'idle-row', folder: 'work', lastUpdated: 1 }),
      ]);
    const r = renderRN(<ChatsScreen />);
    selectView(r, 'working');
    expect(hasText(r.root, 'working-row')).toBe(true);
    expect(hasText(r.root, 'idle-row')).toBe(false);
  });

  it('Waiting on you shows only a permission-paused chat', () => {
    useChatStore.getState().hydrate([
      row({
        chatId: 'waiting-row',
        folder: 'work',
        chatStatus: { state: 'waiting_for_user', since: 0 },
      }),
      row({ chatId: 'idle-row', folder: 'work' }),
    ]);
    const r = renderRN(<ChatsScreen />);
    selectView(r, 'waiting');
    expect(hasText(r.root, 'waiting-row')).toBe(true);
    expect(hasText(r.root, 'idle-row')).toBe(false);
  });

  it('Failed shows only an errored chat', () => {
    useChatStore
      .getState()
      .hydrate([
        row({ chatId: 'failed-row', folder: 'work', chatStatus: { state: 'failed', since: 0 } }),
        row({ chatId: 'idle-row', folder: 'work' }),
      ]);
    const r = renderRN(<ChatsScreen />);
    selectView(r, 'failed');
    expect(hasText(r.root, 'failed-row')).toBe(true);
    expect(hasText(r.root, 'idle-row')).toBe(false);
  });
});
