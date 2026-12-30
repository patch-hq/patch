// The roster index keeps what the Chats tab derives across rows (section, order,
// attention, shared titles, recent chats) in step with the chat store, patched
// one changed row at a time.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listChats = vi.hoisted(() => vi.fn());
vi.mock('../src/api/rest', () => ({ api: { listChats } }));
import { folderGroupKey, SPECIAL_THREAD_IDS } from '@patch/wire';
import { type ChatRow, needsAttention, useChatStore } from '@patch/client';
import { seedChats } from '@patch/client/testing';
import { deriveChatTitle } from '../src/lib/labels';
import { refreshRoster } from '../src/lib/rosterRefresh';
import { useUiStore } from '../src/stores/uiStore';
import { byProject, RECENT_CHATS, roster, sectionOf, subscribe } from '../src/stores/rosterIndex';

const project = (folder: string, hostId = 'h1') => ({
  key: folderGroupKey(hostId, folder),
  hostId,
  folder,
});

function row(chatId: string, over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId,
    name: chatId,
    hostId: 'h1',
    folder: '/f',
    permissionMode: 'auto',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    lastUserActivity: 0,
    readSeq: 5,
    preview: null,
    pendingPermissions: [],
    lastSeq: 5,
    lastMessageSeq: 5,
    pendingWake: null,
    snoozedUntil: null,
    hidden: false,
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
    ...over,
  } as ChatRow;
}

const seed = (rows: ChatRow[]): void =>
  seedChats(Object.fromEntries(rows.map((r) => [r.chatId, r])));

const put = (r: ChatRow): void => seedChats({ ...useChatStore.getState().chats, [r.chatId]: r });

beforeEach(() => useChatStore.getState()._reset());

describe('a subagent', () => {
  it('is in no section, attention queue or recent list', () => {
    seed([
      row('parent'),
      row('agent', { subagentOf: 'parent', lastSeq: 9, readSeq: 1, lastUpdated: 99 }),
    ]);
    expect(roster.folders().flatMap(([, ids]) => [...ids])).toEqual(['parent']);
    expect(roster.attention().has('agent')).toBe(false);
    expect(roster.ready()).not.toContain('agent');
  });
});

afterEach(() => vi.useRealTimers());

describe('sections and order', () => {
  it('puts each chat in one section, ordered within it', () => {
    seed([
      row(SPECIAL_THREAD_IDS.manager),
      row('p1', { pinned: true, pinnedAt: 10 }),
      row('p2', { pinned: true, pinnedAt: 20 }),
      row('a', { folder: '/b', lastUserActivity: 1 }),
      row('b', { folder: '/b', lastUserActivity: 2 }),
      row('c', { folder: '/a' }),
      row('s', { snoozedUntil: Date.now() + 60_000 }),
      row('h', { hidden: true }),
      row('x', { status: 'archived', lastUpdated: 5 }),
      row('gone', { status: 'deleted' }),
    ]);
    expect(roster.manager()).toBe(SPECIAL_THREAD_IDS.manager);
    expect(roster.pinned()).toEqual(['p2', 'p1']);
    expect(roster.folders()).toEqual([
      [project('/a'), ['c']],
      [project('/b'), ['b', 'a']],
    ]);
    expect(roster.snoozed()).toEqual(['s']);
    // Hidden and archived chats are in no list: the lifecycle screens page them.
    expect(roster.sectionOf('h')).toBe('hidden');
    expect(roster.sectionOf('x')).toBe('archived');
    expect(roster.sectionOf('gone')).toBeNull();
    expect(roster.order()).toEqual([SPECIAL_THREAD_IDS.manager, 'p2', 'p1', 'c', 'b', 'a']);
    expect(roster.neighbours('b')).toEqual({ prev: 'c', next: 'a' });
    expect(roster.neighbours('s')).toEqual({ prev: null, next: null });
  });

  it('lists a linked thread once, as its newest chat', () => {
    seed([row('a', { continuedIn: 'b' }), row('b', { continuedFrom: 'a' })]);
    expect(roster.folders()).toEqual([[project('/f'), ['b']]]);
    useChatStore.getState().removeChat('b');
    expect(roster.folders()).toEqual([[project('/f'), ['a']]]);
  });

  it('does not list a chat known only from a host re-announcing it', () => {
    seed([row('a', { awaitingState: true })]);
    expect(roster.folders()).toEqual([]);
  });
});

describe('streaming', () => {
  const all = ['structure', 'status', 'titles', 'recent', 'home'] as const;

  it('tells nobody when only a seq, preview or update time moves on a chat', () => {
    seed([row('a'), row('b')]);
    const heard = vi.fn();
    const off = all.map((c) => subscribe(c, heard));
    put(row('a', { lastSeq: 6, lastMessageSeq: 6, readSeq: 6 }));
    heard.mockClear();
    put(row('a', { lastSeq: 7, lastMessageSeq: 7, readSeq: 7, preview: 'more', lastUpdated: 3 }));
    put(
      row('a', {
        lastSeq: 8,
        lastMessageSeq: 8,
        readSeq: 8,
        preview: 'more words',
        lastUpdated: 4,
      }),
    );
    expect(heard).not.toHaveBeenCalled();
    off.forEach((f) => f());
  });

  it('tells the home channel when what a widget says moves, but not as a running chat streams', () => {
    seed([row('a')]);
    const heard = vi.fn();
    const off = subscribe('home', heard);
    put(row('a', { lastReply: 'done' }));
    expect(heard).toHaveBeenCalledTimes(1);
    const running = { chatStatus: { state: 'running', since: 0 } } as const;
    put(row('a', { ...running, lastReply: 'done' }));
    expect(heard).toHaveBeenCalledTimes(2);
    put(row('a', { ...running, lastReply: 'mo', lastUpdated: 3 }));
    put(row('a', { ...running, lastReply: 'more', lastUpdated: 4 }));
    expect(heard).toHaveBeenCalledTimes(2);
    off();
  });

  it('each channel hears only what it is about', () => {
    seed([row('a')]);
    const heard = Object.fromEntries(all.map((c) => [c, vi.fn()]));
    const off = all.map((c) => subscribe(c, heard[c]!));
    put(row('a', { lastSeq: 6, lastMessageSeq: 6 }));
    expect(roster.attention().has('a')).toBe(true);
    expect(heard['status']).toHaveBeenCalledTimes(1);
    expect(heard['home']).toHaveBeenCalledTimes(1);
    expect(heard['structure']).not.toHaveBeenCalled();
    put(row('a', { lastSeq: 6, lastMessageSeq: 6, pinned: true, pinnedAt: 1 }));
    expect(roster.pinned()).toEqual(['a']);
    expect(heard['structure']).toHaveBeenCalledTimes(1);
    put(row('a', { lastSeq: 6, lastMessageSeq: 6, pinned: true, pinnedAt: 1, name: 'renamed' }));
    expect(heard['titles']).toHaveBeenCalledTimes(1);
    expect(heard['structure']).toHaveBeenCalledTimes(1);
    put(
      row('a', {
        lastSeq: 6,
        lastMessageSeq: 6,
        pinned: true,
        pinnedAt: 1,
        name: 'renamed',
        hidden: true,
      }),
    );
    expect(heard['structure']).toHaveBeenCalledTimes(2);
    expect(roster.pinned()).toEqual([]);
    off.forEach((f) => f());
  });
});

describe('shared titles', () => {
  it('names a title once two hosts hold it, through add, rename, host change and removal', () => {
    seed([row('a', { name: 'Fix' })]);
    expect(roster.isAmbiguous('Fix')).toBe(false);
    put(row('b', { name: 'Fix', hostId: 'h2' }));
    expect(roster.isAmbiguous('Fix')).toBe(true);
    put(row('b', { name: 'Other', hostId: 'h2' }));
    expect(roster.isAmbiguous('Fix')).toBe(false);
    put(row('b', { name: 'Fix', hostId: 'h1' }));
    expect(roster.isAmbiguous('Fix')).toBe(false);
    put(row('b', { name: 'Fix', hostId: 'h2' }));
    useChatStore.getState().removeChat('b');
    expect(roster.isAmbiguous('Fix')).toBe(false);
  });
});

describe('snooze is derived from the clock', () => {
  it('returns a chat to its folder when its wake time passes, by one timer', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    seed([row('a', { snoozedUntil: 1_060_000 }), row('b', { snoozedUntil: 1_120_000 })]);
    expect(roster.snoozed()).toEqual(['a', 'b']);
    vi.advanceTimersByTime(60_001);
    expect(roster.snoozed()).toEqual(['b']);
    expect(roster.folders()).toEqual([[project('/f'), ['a']]]);
    vi.advanceTimersByTime(60_000);
    expect(roster.snoozed()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('recent chats', () => {
  it('holds the most recently updated, and refills when one goes', () => {
    const rows = Array.from({ length: RECENT_CHATS + 5 }, (_, i) =>
      row(`c${i}`, { lastUpdated: i }),
    );
    seed(rows);
    expect(roster.recent()).toHaveLength(RECENT_CHATS);
    expect(roster.recent()[0]).toBe(`c${RECENT_CHATS + 4}`);
    put(row('c0', { lastUpdated: 1000 }));
    expect(roster.recent()[0]).toBe('c0');
    useChatStore.getState().removeChat('c0');
    expect(roster.recent()).toHaveLength(RECENT_CHATS);
    expect(roster.recent()).not.toContain('c0');
  });
});

/** What the index must say, worked out the slow way from the rows alone. */
function oracle(rows: ChatRow[]) {
  const byId = Object.fromEntries(rows.map((r) => [r.chatId, r]));
  const listed = rows.filter(
    (r) =>
      r.awaitingState !== true &&
      r.status !== 'deleted' &&
      !(
        r.continuedIn !== undefined &&
        byId[r.continuedIn] !== undefined &&
        byId[r.continuedIn]!.status !== 'deleted' &&
        byId[r.continuedIn]!.continuedFrom !== undefined
      ),
  );
  const ids = (section: string, by: (r: ChatRow) => number): string[] =>
    listed
      .filter((r) => sectionOf(r) === section)
      .sort((a, b) => by(a) - by(b) || (a.chatId < b.chatId ? -1 : 1))
      .map((r) => r.chatId);
  const folders = new Map<string, [ReturnType<typeof project>, string[]]>();
  for (const id of ids('folders', (r) => -r.lastUserActivity)) {
    const { folder, hostId } = byId[id]!;
    const p = project(folder, hostId);
    folders.set(p.key, [p, [...(folders.get(p.key)?.[1] ?? []), id]]);
  }
  const titleHosts = new Map<string, Set<string>>();
  for (const r of rows) {
    const t = deriveChatTitle(r);
    titleHosts.set(t, (titleHosts.get(t) ?? new Set()).add(r.hostId));
  }
  return {
    pinned: ids('pinned', (r) => -(r.pinnedAt ?? 0)),
    snoozed: ids('snoozed', (r) => r.snoozedUntil ?? 0),
    folders: [...folders.values()].sort(([a], [b]) => byProject(a, b)),
    ready: listed
      .filter((r) => ['pinned', 'folders'].includes(sectionOf(r)) && needsAttention(r))
      .sort((a, b) => b.lastUserActivity - a.lastUserActivity || (a.chatId < b.chatId ? -1 : 1))
      .map((r) => r.chatId),
    attention: rows
      .filter(needsAttention)
      .map((r) => r.chatId)
      .sort(),
    ambiguous: [...titleHosts]
      .filter(([, h]) => h.size > 1)
      .map(([t]) => t)
      .sort(),
    recent: [...rows]
      .sort((a, b) => b.lastUpdated - a.lastUpdated)
      .slice(0, RECENT_CHATS)
      .map((r) => r.lastUpdated),
  };
}

describe('the index agrees with working it out from scratch', () => {
  it('after any run of random changes', () => {
    let state = 12345;
    const rand = (n: number): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
    const make = (id: string): ChatRow =>
      row(id, {
        name: ['A', 'B', 'C', null][rand(4)]!,
        hostId: `h${rand(3)}`,
        folder: `/f${rand(4)}`,
        pinned: rand(4) === 0,
        pinnedAt: rand(50),
        lastUserActivity: rand(50),
        lastUpdated: rand(1000),
        lastSeq: 5,
        lastMessageSeq: 5 + rand(2),
        status: (['active', 'active', 'active', 'archived', 'deleted'] as const)[rand(5)]!,
        hidden: rand(6) === 0,
        snoozedUntil: rand(5) === 0 ? Date.now() + 60_000 + rand(50) : null,
        chatStatus: { state: (['idle', 'running', 'failed'] as const)[rand(3)]!, since: 0 },
        ...(rand(8) === 0 ? { awaitingState: true } : {}),
      });
    let rows: Record<string, ChatRow> = {};
    for (let step = 0; step < 400; step++) {
      const id = `c${rand(60)}`;
      rows = { ...rows };
      if (rand(7) === 0) delete rows[id];
      else rows[id] = make(id);
      if (rand(5) === 0) {
        const link = `c${rand(60)}`;
        if (rows[link] !== undefined && link !== id && rows[id] !== undefined) {
          rows[link] = { ...rows[link]!, continuedIn: id };
          rows[id] = { ...rows[id]!, continuedFrom: link };
        }
      }
      seedChats(rows);
      const want = oracle(Object.values(rows));
      expect(roster.pinned()).toEqual(want.pinned);
      expect(roster.snoozed()).toEqual(want.snoozed);
      expect(roster.folders()).toEqual(want.folders);
      expect([...roster.attention()].sort()).toEqual(want.attention);
      expect(roster.ready()).toEqual(want.ready);
      expect(roster.home().sort()).toEqual(
        [...want.pinned, ...want.folders.flatMap(([, ids]) => ids)].sort(),
      );
      const order = [...want.pinned, ...want.folders.flatMap(([, ids]) => ids)];
      expect(roster.order()).toEqual(order);
      for (let k = 0; k < 4 && order.length > 0; k++) {
        const i = rand(order.length);
        expect(roster.neighbours(order[i]!)).toEqual({
          prev: order[i - 1] ?? null,
          next: order[i + 1] ?? null,
        });
      }
      expect(roster.recent().map((c) => rows[c]!.lastUpdated)).toEqual(want.recent);
      for (const title of ['A', 'B', 'C', 'New chat']) {
        expect(roster.isAmbiguous(title)).toBe(want.ambiguous.includes(title));
      }
    }
  });
});

describe('at scale', () => {
  it('a streamed message on a 20,000-chat roster touches one row and moves no structure', () => {
    const rows = Array.from({ length: 20_000 }, (_, i) =>
      row(`c${i}`, { folder: `/f${i % 50}`, lastUserActivity: i, lastUpdated: i }),
    );
    seed(rows);
    useChatStore.setState({ rosterGeneration: 1 });
    const heard = vi.fn();
    const off = [subscribe('structure', heard)];
    const rowListener = vi.fn();
    const rowsBefore = useChatStore.getState().chats;
    const untouched = rowsBefore['c1']!;
    const unsubRow = useChatStore.subscribe((s, prev) => {
      if (s.chats['c1'] !== prev.chats['c1']) rowListener();
    });
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c0',
      role: 'assistant',
      content: 'hello',
      seq: 6,
    });
    expect(useChatStore.getState().chats['c1']).toBe(untouched);
    expect(useChatStore.getState().chats['c0']!.lastSeq).toBe(6);
    expect(heard.mock.calls.length).toBeLessThanOrEqual(1);
    expect(rowListener).not.toHaveBeenCalled();
    off.forEach((f) => f());
    unsubRow();
  });
});

describe('commits keep what did not change', () => {
  it('replaces no row and tells nobody when nothing about a chat changed', () => {
    seed([row('a'), row('b')]);
    const before = { ...useChatStore.getState().chats };
    const heard = vi.fn();
    const off = useChatStore.subscribe(heard);
    useChatStore.getState().patchRow('a', { name: 'a' });
    useChatStore.getState().patchRow('a', { disabled: false });
    expect(heard).not.toHaveBeenCalled();
    expect(useChatStore.getState().chats).toEqual(before);
    useChatStore.getState().patchRow('a', { name: 'renamed' });
    const after = useChatStore.getState().chats;
    expect(heard).toHaveBeenCalledTimes(1);
    expect(after['a']).not.toBe(before['a']);
    expect(after['b']).toBe(before['b']);
    off();
  });

  it('no commit on a 20,000-chat roster enumerates it, and a reorder moves one id', () => {
    seed(
      Array.from({ length: 20_000 }, (_, i) =>
        row(`c${i}`, { folder: `/f${i % 50}`, lastUserActivity: i, lastUpdated: i }),
      ),
    );
    let enumerations = 0;
    let reads = 0;
    useChatStore.setState({
      chats: new Proxy(useChatStore.getState().chats, {
        ownKeys: (t) => (enumerations++, Reflect.ownKeys(t)),
        get: (t, k, r) => (reads++, Reflect.get(t, k, r)),
      }),
    });
    enumerations = reads = 0;
    const folder = (): readonly string[] => roster.folders().find(([p]) => p.folder === '/f0')![1];
    const before = [...folder()];
    const heard = vi.fn();
    const off = subscribe('structure', heard);
    const s = useChatStore.getState();
    s.applyEvent({ type: 'chat.message', chatId: 'c0', role: 'assistant', content: 'x', seq: 6 });
    expect(heard).not.toHaveBeenCalled();
    s.applyEvent({
      type: 'chat.state',
      chatId: 'c50',
      hostId: 'h1',
      folder: '/f0',
      permissionMode: 'auto',
      status: 'active',
      lastUpdated: 30_000,
      lastUserActivity: 30_000,
    } as never);
    s.patchRow('c100', { pinned: true, pinnedAt: 1 });
    expect(heard).toHaveBeenCalledTimes(2);
    expect(folder()).toEqual(['c50', ...before.filter((id) => id !== 'c50' && id !== 'c100')]);
    expect(enumerations).toBe(0);
    expect(reads).toBeLessThan(200);
    off();
  });
});

// A roster refresh the network never carried waits for the link; an HTTP answer is still shown.
describe('refreshRoster', () => {
  beforeEach(() => {
    listChats.mockReset();
    useUiStore.setState({ errors: [] });
  });

  it('still shows a real HTTP 500', async () => {
    listChats.mockRejectedValueOnce(Object.assign(new Error('internal'), { status: 500 }));
    await refreshRoster();
    expect(listChats).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});
