// The status-bar ready chip (spec/15 § Ready chip): what counts as ready, what
// the chip and its notification say, and that the native module is only
// called when that changes.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  show: vi.fn(async () => ({ promoted: true })),
  clear: vi.fn(async () => undefined),
}));
vi.mock('react-native', () => ({
  NativeModules: { PatchReadyChip: native },
  Platform: { OS: 'android', Version: 36 },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock('../src/lib/notificationsMaster', () => ({ notificationsOff: () => false }));
vi.mock('../src/lib/rosterRefresh', () => ({ refreshRoster: vi.fn(async () => undefined) }));
const pushError = vi.hoisted(() => vi.fn());
vi.mock('../src/stores/uiStore', () => ({ useUiStore: { getState: () => ({ pushError }) } }));

import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { _resetReadyChip, readyChats, readyChipContent, syncReadyChip } from '../src/lib/readyChip';
import { useChatStore } from '../src/stores/chatStore';
import type { ChatRow } from '../src/stores/types';

function row(overrides: Partial<ChatRow> & { chatId: string }): ChatRow {
  return {
    name: null,
    hostId: 'd1',
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    permissionMode: 'bypassPermissions',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    readSeq: 5,
    preview: null,
    pendingPermissions: [],
    lastSeq: 5,
    lastMessageSeq: 5,
    pendingWake: null,
    snoozedUntil: null,
    backgroundTasks: null,
    model: null,
    jobId: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    goal: null,
    reminder: null,
    todos: [],
    disabled: false,
    lastUserActivity: 0,
    ...overrides,
  } as ChatRow;
}

function byId(...rows: ChatRow[]): Record<string, ChatRow> {
  return Object.fromEntries(rows.map((r) => [r.chatId, r]));
}

describe('readyChats', () => {
  it('counts unread finished, waiting and failed chats, not read or running ones', () => {
    const chats = byId(
      row({ chatId: 'unread', lastSeq: 9, lastMessageSeq: 9 }),
      row({ chatId: 'waiting', chatStatus: { state: 'waiting_for_user', since: 0 } }),
      row({ chatId: 'failed', chatStatus: { state: 'failed', since: 0 } }),
      row({ chatId: 'read' }),
      row({
        chatId: 'running',
        lastSeq: 9,
        lastMessageSeq: 9,
        chatStatus: { state: 'running', since: 0 },
      }),
    );
    useChatStore.setState({ chats });
    expect(
      readyChats(chats)
        .map((r) => r.chatId)
        .sort(),
    ).toEqual(['failed', 'unread', 'waiting']);
  });

  it('leaves out archived, snoozed and the Manager', () => {
    const chats = byId(
      row({ chatId: 'archived', lastSeq: 9, lastMessageSeq: 9, status: 'archived' }),
      row({ chatId: 'snoozed', lastSeq: 9, lastMessageSeq: 9, snoozedUntil: Date.now() + 60_000 }),
      row({ chatId: SPECIAL_THREAD_IDS.manager, lastSeq: 9, lastMessageSeq: 9 }),
      row({ chatId: 'pinned', lastSeq: 9, lastMessageSeq: 9, pinned: true }),
    );
    useChatStore.setState({ chats });
    expect(readyChats(chats).map((r) => r.chatId)).toEqual(['pinned']);
  });
});

describe('readyChipContent', () => {
  it('is nothing when nothing is ready', () => {
    expect(readyChipContent([])).toBeNull();
  });

  it('names the one chat and opens it', () => {
    const c = readyChipContent([
      row({
        chatId: 'c1',
        name: 'Server setup',
        chatStatus: { state: 'waiting_for_user', since: 0 },
      }),
    ]);
    expect(c).toEqual({
      chip: '1 ready',
      title: 'Server setup',
      text: 'Waiting on you',
      link: 'patch://chats/c1',
    });
  });

  it('counts several and opens the Unread view', () => {
    const c = readyChipContent([
      row({ chatId: 'a', name: 'Alpha', lastSeq: 9, lastMessageSeq: 9 }),
      row({ chatId: 'b', name: 'Beta', lastSeq: 9, lastMessageSeq: 9 }),
      row({ chatId: 'c', name: 'Gamma', lastSeq: 9, lastMessageSeq: 9 }),
    ]);
    expect(c).toEqual({
      chip: '3 ready',
      title: '3 chats ready',
      text: 'Alpha · Beta · Gamma',
      link: 'patch://chats?view=unread',
    });
  });
});

describe('syncReadyChip', () => {
  beforeEach(() => {
    _resetReadyChip();
    native.show.mockClear();
    native.clear.mockClear();
    pushError.mockClear();
  });

  it('shows, skips an unchanged redraw, then clears when the last one is read', async () => {
    useChatStore.setState({
      chats: byId(row({ chatId: 'a', name: 'Alpha', lastSeq: 9, lastMessageSeq: 9 })),
    });
    await syncReadyChip();
    await syncReadyChip();
    expect(native.show).toHaveBeenCalledTimes(1);
    expect(native.show).toHaveBeenCalledWith('1 ready', 'Alpha', 'Ready', 'patch://chats/a');

    useChatStore.setState({
      chats: byId(row({ chatId: 'a', name: 'Alpha', lastSeq: 9, lastMessageSeq: 9, readSeq: 9 })),
    });
    await syncReadyChip();
    expect(native.clear).toHaveBeenCalledTimes(1);
  });

  it('says so once when Android will not show the chip', async () => {
    native.show.mockResolvedValue({ promoted: false });
    useChatStore.setState({ chats: byId(row({ chatId: 'a', lastSeq: 9, lastMessageSeq: 9 })) });
    await syncReadyChip();
    useChatStore.setState({
      chats: byId(
        row({ chatId: 'a', lastSeq: 9, lastMessageSeq: 9 }),
        row({ chatId: 'b', lastSeq: 9 }),
      ),
    });
    await syncReadyChip();
    expect(pushError).toHaveBeenCalledTimes(1);
    native.show.mockResolvedValue({ promoted: true });
  });

  it('shows a native failure and retries on the next change', async () => {
    native.show.mockRejectedValueOnce(new Error('boom'));
    useChatStore.setState({ chats: byId(row({ chatId: 'a', lastSeq: 9, lastMessageSeq: 9 })) });
    await syncReadyChip();
    expect(pushError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Ready chip failed' }), {
      detail: 'boom',
    });
    await syncReadyChip();
    expect(native.show).toHaveBeenCalledTimes(2);
  });
});

describe('isChatPush', () => {
  it('is a push about a chat, not a handover, call or timer', async () => {
    const { isChatPush } = await import('../src/lib/handover');
    expect(isChatPush({ chatId: 'c1', kind: 'message' })).toBe(true);
    expect(isChatPush({ chatId: 'c1' })).toBe(true);
    expect(isChatPush({ chatId: 'c1', kind: 'call' })).toBe(false);
    expect(isChatPush({ kind: 'view_position' })).toBe(false);
    expect(isChatPush({ chatId: 'c1', kind: 'timer' })).toBe(false);
    expect(isChatPush(null)).toBe(false);
  });
});
