// The ready surfaces (spec/15 § Ready chip, § Home-screen widgets): what counts
// as ready, what the chip and the Unread widget say, and that a native module is
// only called when what it shows changes.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const chip = vi.hoisted(() => ({
  show: vi.fn(async () => ({ promoted: true })),
  clear: vi.fn(async () => undefined),
}));
const widgets = vi.hoisted(() => ({ setUnread: vi.fn(async (_json: string) => undefined) }));
const master = vi.hoisted(() => ({ off: false }));
const platform = vi.hoisted(() => ({ OS: 'android', Version: 36 }));
vi.mock('react-native', () => ({
  NativeModules: { PatchReadyChip: chip, PatchHomeWidgets: widgets },
  Platform: platform,
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock('../src/lib/notificationsMaster', () => ({ notificationsOff: () => master.off }));
const refreshRoster = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/lib/rosterRefresh', () => ({ refreshRoster }));
const pushError = vi.hoisted(() => vi.fn());
vi.mock('../src/stores/uiStore', () => ({ useUiStore: { getState: () => ({ pushError }) } }));

import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { _resetReadyChip } from '../src/lib/ready/readyChip';
import {
  _resetReadySurfaces,
  refreshReadySurfaces,
  startReadySurfaces,
  syncReadySurfaces,
} from '../src/lib/ready/readySurfaces';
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

const unread = (chatId: string, over: Partial<ChatRow> = {}): ChatRow =>
  row({ chatId, lastSeq: 9, lastMessageSeq: 9, ...over });

function setChats(...rows: ChatRow[]): void {
  useChatStore.setState({ chats: Object.fromEntries(rows.map((r) => [r.chatId, r])) });
}

const lastWidget = (): unknown => JSON.parse(widgets.setUnread.mock.lastCall![0]);

beforeEach(() => {
  _resetReadySurfaces();
  _resetReadyChip();
  master.off = false;
  for (const fn of [chip.show, chip.clear, widgets.setUnread, pushError, refreshRoster]) {
    fn.mockClear();
  }
  setChats();
});

it('draws nothing off Android', async () => {
  platform.OS = 'ios';
  setChats(unread('a'));
  await syncReadySurfaces();
  platform.OS = 'android';
  expect(chip.show).not.toHaveBeenCalled();
  expect(widgets.setUnread).not.toHaveBeenCalled();
});

describe('what is ready', () => {
  it('is unread finished, waiting and failed chats, not read or running ones', async () => {
    setChats(
      unread('unread'),
      row({ chatId: 'waiting', chatStatus: { state: 'waiting_for_user', since: 0 } }),
      row({ chatId: 'failed', chatStatus: { state: 'failed', since: 0 } }),
      row({ chatId: 'read' }),
      unread('running', { chatStatus: { state: 'running', since: 0 } }),
    );
    await syncReadySurfaces();
    const rows = lastWidget() as { chatId: string }[];
    expect(rows.map((r) => r.chatId).sort()).toEqual(['failed', 'unread', 'waiting']);
  });

  it('leaves out archived, snoozed and the Manager', async () => {
    setChats(
      unread('archived', { status: 'archived' }),
      unread('snoozed', { snoozedUntil: Date.now() + 60_000 }),
      unread(SPECIAL_THREAD_IDS.manager),
      unread('pinned', { pinned: true }),
    );
    await syncReadySurfaces();
    expect((lastWidget() as { chatId: string }[]).map((r) => r.chatId)).toEqual(['pinned']);
  });

  it('hides the chip but not the widget while the notifications master switch is off', async () => {
    master.off = true;
    setChats(unread('a'));
    await syncReadySurfaces();
    expect(chip.show).not.toHaveBeenCalled();
    expect(lastWidget()).toHaveLength(1);
  });
});

describe('the status-bar chip', () => {
  it('names the one chat, says why, and opens it', async () => {
    setChats(
      row({
        chatId: 'c 1',
        name: 'Server setup',
        chatStatus: { state: 'waiting_for_user', since: 0 },
      }),
    );
    await syncReadySurfaces();
    expect(chip.show).toHaveBeenCalledWith(
      '1 ready',
      'Server setup',
      'Waiting on you',
      'patch://chats/c%201',
    );
  });

  it('counts several, names the first few, and opens the Unread view', async () => {
    setChats(
      ...'abcdefg'
        .split('')
        .map((c) => unread(c, { name: c.toUpperCase(), lastUserActivity: -c.charCodeAt(0) })),
    );
    await syncReadySurfaces();
    expect(chip.show).toHaveBeenCalledWith(
      '7 ready',
      '7 chats ready',
      'A · B · C · D · +3',
      'patch://chats?view=unread',
    );
  });

  it('shows, skips an unchanged redraw, then clears when the last one is read', async () => {
    setChats(unread('a', { name: 'Alpha' }));
    await syncReadySurfaces();
    await syncReadySurfaces();
    expect(chip.show).toHaveBeenCalledTimes(1);
    setChats(unread('a', { name: 'Alpha', readSeq: 9 }));
    await syncReadySurfaces();
    expect(chip.clear).toHaveBeenCalledTimes(1);
  });

  it('says so once when Android will not show the chip', async () => {
    chip.show.mockResolvedValue({ promoted: false });
    setChats(unread('a'));
    await syncReadySurfaces();
    setChats(unread('a'), unread('b'));
    await syncReadySurfaces();
    expect(pushError).toHaveBeenCalledTimes(1);
    chip.show.mockResolvedValue({ promoted: true });
  });
});

describe('the Unread widget', () => {
  it('lists the chats the user touched most recently first', async () => {
    setChats(
      unread('old', { lastUserActivity: 100 }),
      unread('new', { lastUserActivity: 300 }),
      unread('mid', { lastUserActivity: 200 }),
    );
    await syncReadySurfaces();
    expect((lastWidget() as { chatId: string }[]).map((r) => r.chatId)).toEqual([
      'new',
      'mid',
      'old',
    ]);
  });

  it('is handed every ready chat with its title, preview, state and time', async () => {
    setChats(
      unread('a', { name: 'Alpha', preview: 'all done', lastUserActivity: 200 }),
      row({
        chatId: 'b',
        name: 'Beta',
        chatStatus: { state: 'waiting_for_user', since: 0 },
        lastUserActivity: 100,
      }),
      row({
        chatId: 'c',
        name: 'Gamma',
        chatStatus: { state: 'failed', since: 0 },
        preview: 'gh auth expired',
      }),
    );
    await syncReadySurfaces();
    expect(lastWidget()).toEqual([
      expect.objectContaining({
        chatId: 'a',
        title: 'Alpha',
        subtitle: 'all done',
        state: 'ready',
        at: 200,
      }),
      expect.objectContaining({
        chatId: 'b',
        title: 'Beta',
        subtitle: 'waiting on you',
        state: 'waiting',
        at: 100,
      }),
      expect.objectContaining({
        chatId: 'c',
        title: 'Gamma',
        subtitle: 'gh auth expired',
        state: 'failed',
      }),
    ]);
  });

  it('is emptied when nothing is ready', async () => {
    await syncReadySurfaces();
    expect(widgets.setUnread).toHaveBeenCalledWith('[]');
  });

  it("is redrawn when a ready chat's preview changes, though the chip says the same", async () => {
    setChats(unread('a', { name: 'Alpha', preview: 'one' }));
    await syncReadySurfaces();
    setChats(unread('a', { name: 'Alpha', preview: 'two' }));
    await syncReadySurfaces();
    expect(widgets.setUnread).toHaveBeenCalledTimes(2);
    expect(chip.show).toHaveBeenCalledTimes(1);
  });

  it('draws 500 ready chats in one call', async () => {
    setChats(...Array.from({ length: 500 }, (_, i) => unread(`c${i}`, { lastUserActivity: -i })));
    await syncReadySurfaces();
    expect(widgets.setUnread).toHaveBeenCalledTimes(1);
    expect(lastWidget()).toHaveLength(500);
    expect(chip.show).toHaveBeenCalledWith(
      '500 ready',
      '500 chats ready',
      expect.any(String),
      expect.any(String),
    );
  });
});

describe('failures', () => {
  it('shows a native failure naming the surface and retries on the next sync', async () => {
    widgets.setUnread.mockRejectedValueOnce(new Error('boom'));
    await syncReadySurfaces();
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Unread widget failed' }),
      { detail: new Error('boom') },
    );
    await syncReadySurfaces();
    expect(widgets.setUnread).toHaveBeenCalledTimes(2);
    expect(chip.clear).toHaveBeenCalledTimes(1);
  });

  it('keeps drawing the other surface when one fails', async () => {
    chip.clear.mockRejectedValueOnce(new Error('chip down'));
    await syncReadySurfaces();
    expect(pushError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Ready chip failed' }), {
      detail: new Error('chip down'),
    });
    expect(widgets.setUnread).toHaveBeenCalledTimes(1);
  });
});

describe('triggers', () => {
  it("draws at start and again whenever the roster's ready channel moves", async () => {
    const stop = startReadySurfaces();
    await syncReadySurfaces();
    expect(widgets.setUnread).toHaveBeenLastCalledWith('[]');
    setChats(unread('a', { name: 'Alpha' }));
    await syncReadySurfaces();
    expect(lastWidget()).toEqual([expect.objectContaining({ chatId: 'a' })]);
    stop();
    setChats(unread('a', { name: 'Alpha' }), unread('b'));
    expect(widgets.setUnread).toHaveBeenCalledTimes(2);
  });

  it('re-reads the roster before redrawing when a push wakes the put-away app', async () => {
    const order: string[] = [];
    refreshRoster.mockImplementationOnce(async () => void order.push('roster'));
    widgets.setUnread.mockImplementationOnce(async () => void order.push('draw'));
    await refreshReadySurfaces();
    expect(order).toEqual(['roster', 'draw']);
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
