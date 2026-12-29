// The ready surfaces (spec/15 § Ready chip, § Home-screen widgets): what counts
// as ready, what the chip and the widgets say, and that a native module is only
// called when what it shows changes.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const chip = vi.hoisted(() => ({
  show: vi.fn(async () => ({ promoted: true })),
  clear: vi.fn(async () => undefined),
}));
const widgets = vi.hoisted(() => ({ setChats: vi.fn(async (_json: string) => undefined) }));
const getWaitingAsks = vi.hoisted(() => vi.fn(async () => ({ asks: [] as unknown[] })));
vi.mock('../src/api/rest', () => ({ api: { getWaitingAsks } }));
const credential = vi.hoisted(() => ({ jwt: 'jwt' as string | null }));
vi.mock('../src/lib/credential', () => ({ loadCredential: () => credential.jwt }));
const master = vi.hoisted(() => ({ off: false }));
const platform = vi.hoisted(() => ({ OS: 'android', Version: 36 }));
vi.mock('react-native', () => ({
  NativeModules: { PatchReadyChip: chip, PatchHomeWidgets: widgets },
  Platform: platform,
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
  NativeEventEmitter: class {},
}));
vi.mock('../src/lib/notificationsMaster', () => ({ notificationsOff: () => master.off }));
const refreshRoster = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/lib/rosterRefresh', async () => {
  const { create } = await import('zustand');
  return { refreshRoster, useRosterAnswered: create(() => ({ answered: true })) };
});
const pushError = vi.hoisted(() => vi.fn());
vi.mock('../src/stores/uiStore', () => ({ useUiStore: { getState: () => ({ pushError }) } }));

import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { _resetReadyChip } from '../src/lib/ready/readyChip';
import { _resetWaitingAsks } from '../src/lib/ready/waitingAsks';
import { useRosterAnswered } from '../src/lib/rosterRefresh';
import {
  _resetReadySurfaces,
  refreshReadySurfaces,
  startReadySurfaces,
  syncReadySurfaces,
} from '../src/lib/ready/readySurfaces';
import type { ChatRow } from '@patch/client';
import { seedChats } from '@patch/client/testing';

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
    lastReply: undefined,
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
  seedChats(Object.fromEntries(rows.map((r) => [r.chatId, r])));
}

interface Handed {
  chatId: string;
  title: string;
  line: string;
  state: string;
  at: number;
  answer: { by: string };
}
const lastFeed = (): { problem: string | null; chats: Handed[] } =>
  JSON.parse(widgets.setChats.mock.lastCall![0]);
const READY = ['waiting', 'failed', 'ready'];
/** What the Unread widget lists. */
const lastUnread = (): Handed[] => lastFeed().chats.filter((c) => READY.includes(c.state));

beforeEach(() => {
  _resetReadySurfaces();
  _resetReadyChip();
  _resetWaitingAsks();
  credential.jwt = 'jwt';
  useRosterAnswered.setState({ answered: true });
  master.off = false;
  for (const fn of [
    chip.show,
    chip.clear,
    widgets.setChats,
    pushError,
    refreshRoster,
    getWaitingAsks,
  ]) {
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
  expect(widgets.setChats).not.toHaveBeenCalled();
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
    expect(
      lastUnread()
        .map((r) => r.chatId)
        .sort(),
    ).toEqual(['failed', 'unread', 'waiting']);
  });

  it('leaves out archived, snoozed and the Manager', async () => {
    setChats(
      unread('archived', { status: 'archived' }),
      unread('snoozed', { snoozedUntil: Date.now() + 60_000 }),
      unread(SPECIAL_THREAD_IDS.manager),
      unread('pinned', { pinned: true }),
    );
    await syncReadySurfaces();
    expect(lastUnread().map((r) => r.chatId)).toEqual(['pinned']);
  });

  it('hides the chip but not the widget while the notifications master switch is off', async () => {
    master.off = true;
    setChats(unread('a'));
    await syncReadySurfaces();
    expect(chip.show).not.toHaveBeenCalled();
    expect(lastUnread()).toHaveLength(1);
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

describe('the widgets', () => {
  it('are handed every inbox chat, the ones needing the user first, then the last touched', async () => {
    setChats(
      row({ chatId: 'read', lastUserActivity: 900 }),
      row({
        chatId: 'running',
        chatStatus: { state: 'running', since: 0 },
        lastUserActivity: 800,
      }),
      unread('old', { lastUserActivity: 100 }),
      unread('new', { lastUserActivity: 300 }),
      row({ chatId: 'failed', chatStatus: { state: 'failed', since: 0 } }),
      row({ chatId: 'waiting', chatStatus: { state: 'waiting_for_user', since: 0 } }),
      row({ chatId: 'archived', status: 'archived' }),
    );
    await syncReadySurfaces();
    expect(lastFeed().chats.map((c) => [c.chatId, c.state])).toEqual([
      ['waiting', 'waiting'],
      ['failed', 'failed'],
      ['new', 'ready'],
      ['old', 'ready'],
      ['running', 'running'],
      ['read', 'read'],
    ]);
  });

  it('are handed each title, line and time', async () => {
    setChats(
      unread('a', { name: 'Alpha', lastReply: 'all done', lastUserActivity: 200 }),
      unread('b', { name: 'Beta' }),
      row({
        chatId: 'c',
        name: 'Gamma',
        chatStatus: { state: 'running', since: 0 },
        lastReply: 'half a sent',
        statusSummary: 'Running the build',
      }),
    );
    await syncReadySurfaces();
    expect(lastFeed().chats).toEqual([
      expect.objectContaining({ title: 'Alpha', line: 'all done', at: 200 }),
      expect.objectContaining({ title: 'Beta', line: 'Ready' }),
      expect.objectContaining({ title: 'Gamma', line: 'Running the build' }),
    ]);
  });

  it('are not redrawn as a running chat streams its reply', async () => {
    const running = { chatStatus: { state: 'running', since: 0 } } as const;
    setChats(row({ chatId: 'a', ...running, lastReply: 'one' }));
    const stop = startReadySurfaces();
    await syncReadySurfaces();
    setChats(row({ chatId: 'a', ...running, lastReply: 'one two', lastSeq: 6 }));
    await syncReadySurfaces();
    stop();
    expect(widgets.setChats).toHaveBeenCalledTimes(1);
  });

  it('clip a long reply', async () => {
    setChats(unread('a', { lastReply: '😀'.repeat(5000) }));
    await syncReadySurfaces();
    const { line } = lastFeed().chats[0]!;
    expect(line.length).toBeLessThanOrEqual(281);
    expect(line).toMatch(/^(😀)+…$/u);
  });

  it('are emptied when there are no chats', async () => {
    await syncReadySurfaces();
    expect(lastFeed()).toEqual({ problem: null, chats: [] });
  });

  it("are redrawn when a ready chat's preview changes, though the chip says the same", async () => {
    setChats(unread('a', { name: 'Alpha', lastReply: 'one' }));
    await syncReadySurfaces();
    setChats(unread('a', { name: 'Alpha', lastReply: 'two' }));
    await syncReadySurfaces();
    expect(widgets.setChats).toHaveBeenCalledTimes(2);
    expect(chip.show).toHaveBeenCalledTimes(1);
  });

  it('draws 500 ready chats in one call', async () => {
    setChats(...Array.from({ length: 500 }, (_, i) => unread(`c${i}`, { lastUserActivity: -i })));
    await syncReadySurfaces();
    expect(widgets.setChats).toHaveBeenCalledTimes(1);
    expect(lastUnread()).toHaveLength(500);
    expect(chip.show).toHaveBeenCalledWith(
      '500 ready',
      '500 chats ready',
      expect.any(String),
      expect.any(String),
    );
  });

  it('say why they cannot show the chats', async () => {
    useRosterAnswered.setState({ answered: false });
    await syncReadySurfaces();
    expect(lastFeed().problem).toBe('unreachable');
    credential.jwt = null;
    await syncReadySurfaces();
    expect(lastFeed().problem).toBe('unpaired');
  });
});

describe('what a waiting chat asks', () => {
  const waiting = (over: Partial<ChatRow> = {}): ChatRow =>
    row({
      chatId: 'a',
      chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' },
      ...over,
    });
  const ask = {
    chatId: 'a',
    line: 'Permission: Bash · ls',
    notice: 'A needs you: Permission: Bash · ls',
    actions: { kind: 'permission', requestId: 'r1' },
  };

  it('is shown with the words its approval goes back with', async () => {
    getWaitingAsks.mockResolvedValueOnce({ asks: [ask] });
    setChats(waiting());
    await syncReadySurfaces();
    expect(lastFeed().chats[0]).toMatchObject({
      line: ask.line,
      answer: { by: 'approval', requestId: 'r1', notice: ask.notice },
    });
  });

  it('is answered in the chat when it cannot be read whole here', async () => {
    getWaitingAsks.mockResolvedValueOnce({ asks: [{ ...ask, actions: undefined }] });
    setChats(waiting());
    await syncReadySurfaces();
    expect(lastFeed().chats[0]!.answer).toEqual({ by: 'opening' });
  });

  it('is replied to when it is a question', async () => {
    getWaitingAsks.mockResolvedValueOnce({
      asks: [
        { ...ask, actions: { kind: 'question', requestId: 'r1', questionText: 'Which night?' } },
      ],
    });
    setChats(
      waiting({ chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'question' } }),
    );
    await syncReadySurfaces();
    expect(lastFeed().chats[0]!.answer).toMatchObject({
      by: 'question',
      questionText: 'Which night?',
    });
  });

  it('is read again only when a waiting chat changes', async () => {
    setChats(waiting(), row({ chatId: 'b' }));
    await syncReadySurfaces();
    setChats(waiting(), row({ chatId: 'b', name: 'Renamed' }));
    await syncReadySurfaces();
    expect(getWaitingAsks).toHaveBeenCalledTimes(1);
    setChats(waiting({ lastUpdated: 5 }));
    await syncReadySurfaces();
    expect(getWaitingAsks).toHaveBeenCalledTimes(2);
  });

  it('is reported when it cannot be read, and read at the next change', async () => {
    getWaitingAsks.mockRejectedValueOnce(new Error('down'));
    setChats(waiting());
    await syncReadySurfaces();
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Couldn’t load what chats ask' }),
      { detail: new Error('down') },
    );
    await syncReadySurfaces();
    expect(getWaitingAsks).toHaveBeenCalledTimes(2);
  });
});

describe('failures', () => {
  it('shows a native failure naming the surface and retries on the next sync', async () => {
    widgets.setChats.mockRejectedValueOnce(new Error('boom'));
    await syncReadySurfaces();
    expect(pushError).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Home-screen widgets failed' }),
      { detail: new Error('boom') },
    );
    await syncReadySurfaces();
    expect(widgets.setChats).toHaveBeenCalledTimes(2);
    expect(chip.clear).toHaveBeenCalledTimes(1);
  });

  it('keeps drawing the other surface when one fails', async () => {
    chip.clear.mockRejectedValueOnce(new Error('chip down'));
    await syncReadySurfaces();
    expect(pushError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Ready chip failed' }), {
      detail: new Error('chip down'),
    });
    expect(widgets.setChats).toHaveBeenCalledTimes(1);
  });
});

describe('triggers', () => {
  it("draws at start and again whenever the roster's home channel moves", async () => {
    const stop = startReadySurfaces();
    await syncReadySurfaces();
    expect(lastFeed().chats).toEqual([]);
    setChats(unread('a', { name: 'Alpha' }));
    await syncReadySurfaces();
    expect(lastUnread()).toEqual([expect.objectContaining({ chatId: 'a' })]);
    stop();
    setChats(unread('a', { name: 'Alpha' }), unread('b'));
    expect(widgets.setChats).toHaveBeenCalledTimes(2);
  });

  it('re-reads the roster before redrawing when a push wakes the put-away app', async () => {
    const order: string[] = [];
    refreshRoster.mockImplementationOnce(async () => void order.push('roster'));
    widgets.setChats.mockImplementationOnce(async () => void order.push('draw'));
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
