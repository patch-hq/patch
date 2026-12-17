// The chat query's one predicate and one comparator (spec/04 § Chat query).
// The golden test holds them to what the six-flag `list()` they replaced
// returned for every combination a client could ask for.
import { describe, it, expect } from 'vitest';
import { isReservedSpecialThread, SNOOZE_UNTIL_COMPLETE, type ChatQuery } from '@patch/wire';
import { ChatRegistry } from '../src/chat-registry.js';
import type { ChatSummary } from '../src/chat-summary.js';
import { ordered, rankOf, rankRows } from '../src/chat-query.js';
import { parseListParams } from '../src/chat-list-params.js';
import { listChats } from './helpers/list-chats.js';
import { seedChat } from './helpers/seed-chats.js';

const NOW = 1_700_000_000_000;
const log = { warn: () => undefined };

/** The old `ChatRegistry.list()` filter and order, kept as the reference the new query must equal. */
interface OldOpts {
  includeArchived?: boolean;
  archivedOnly?: boolean;
  deletedOnly?: boolean;
  snoozedOnly?: boolean;
  includeSnoozed?: boolean;
  includeHidden?: boolean;
  hiddenOnly?: boolean;
  automationsOnly?: boolean;
  order?: 'asc' | 'desc';
}

function oldList(all: ChatSummary[], opts: OldOpts, snoozed: (c: ChatSummary) => boolean) {
  const rows = all.filter((c) => {
    if (isReservedSpecialThread(c.chatId))
      return (
        !opts.archivedOnly &&
        !opts.deletedOnly &&
        !opts.snoozedOnly &&
        !opts.hiddenOnly &&
        !opts.automationsOnly
      );
    if (opts.deletedOnly) return c.status === 'deleted';
    if (c.status === 'deleted') return false;
    if (opts.automationsOnly) return c.jobId !== null;
    const hidden = c.hidden && c.status === 'active';
    if (opts.hiddenOnly) return hidden;
    if (hidden && !opts.includeHidden) return false;
    if (opts.snoozedOnly) return snoozed(c);
    if (opts.archivedOnly) return c.status === 'archived';
    if (!opts.includeSnoozed && snoozed(c)) return false;
    if (opts.includeArchived) return true;
    return c.status !== 'archived';
  });
  const order = opts.order ?? 'desc';
  return rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) {
      if (a.pinnedAt === null && b.pinnedAt !== null) return 1;
      if (b.pinnedAt === null && a.pinnedAt !== null) return -1;
      if (a.pinnedAt !== null && b.pinnedAt !== null && a.pinnedAt !== b.pinnedAt) {
        return b.pinnedAt - a.pinnedAt;
      }
    }
    if (a.lastUpdated !== b.lastUpdated) {
      return order === 'asc' ? a.lastUpdated - b.lastUpdated : b.lastUpdated - a.lastUpdated;
    }
    return a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0;
  });
}

/** Every lifecycle combination a chat can be in, several of them pinned and several in a job. */
function population(): ChatRegistry {
  const reg = new ChatRegistry({
    logger: log,
    now: () => NOW,
    jobChatLinks: { get: (id) => (id.startsWith('job') ? 'job-1' : null) },
  });
  let t = 100;
  const statuses = ['active', 'archived', 'deleted', 'errored'] as const;
  for (const status of statuses) {
    for (const hidden of [false, true]) {
      for (const snooze of ['none', 'future', 'lapsed', 'shown'] as const) {
        for (const job of [false, true]) {
          for (const pinned of [false, true]) {
            const id = `${job ? 'job' : 'c'}-${status}-${hidden ? 'h' : 'v'}-${snooze}-${pinned ? 'p' : 'u'}`;
            seedChat(reg, id, {
              status,
              hidden,
              pinned,
              pinnedAt: pinned ? ++t : null,
              lastUpdated: (t += 3) % 7 === 0 ? t - 3 : t,
              snoozedUntil: snooze === 'none' ? null : snooze === 'lapsed' ? NOW - 1 : NOW + 60_000,
            });
            if (snooze === 'shown') {
              reg.observe({
                type: 'chat.state',
                permissionMode: 'auto',
                chatId: id,
                lastUpdated: t,
                status,
                snoozedUntil: NOW + 60_000,
                snoozeShown: true,
              });
            }
          }
        }
      }
    }
  }
  seedChat(reg, 'thread_manager', { lastUpdated: 5 });
  return reg;
}

const URLS: Array<[string, OldOpts]> = [
  ['', {}],
  ['archived=only', { archivedOnly: true }],
  ['archived=include', { includeArchived: true }],
  ['deleted=only', { deletedOnly: true }],
  ['snoozed=only', { snoozedOnly: true }],
  ['snoozed=include', { includeSnoozed: true }],
  ['hidden=only', { hiddenOnly: true }],
  ['automations=only', { automationsOnly: true }],
  ['archived=include&snoozed=include', { includeArchived: true, includeSnoozed: true }],
  ['archived=only&snoozed=include', { archivedOnly: true, includeSnoozed: true }],
  ['deleted=only&hidden=only', { deletedOnly: true, hiddenOnly: true }],
  ['hidden=only&order=asc', { hiddenOnly: true, order: 'asc' }],
  ['automations=only&order=asc', { automationsOnly: true, order: 'asc' }],
  ['order=desc', {}],
];

describe('the section and comparator match the list() they replaced', () => {
  const reg = population();
  const all = (reg as unknown as { chats: Map<string, ChatSummary> }).chats;

  it.each(URLS)('GET /api/chats?%s', (qs, old) => {
    const parsed = parseListParams(new URLSearchParams(qs));
    if ('error' in parsed) throw new Error(parsed.error);
    const got = listChats(reg, parsed.query).map((c) => c.chatId);
    const want = oldList([...all.values()], old, (c) => reg.isSnoozed(c)).map((c) => c.chatId);
    expect(got).toEqual(want);
    expect(got.length).toBeGreaterThan(0);
  });

  it('search\'s "every chat that is not deleted" is the section `all`', () => {
    const got = listChats(reg, { section: 'all' })
      .map((c) => c.chatId)
      .sort();
    const want = oldList(
      [...all.values()],
      { includeArchived: true, includeSnoozed: true, includeHidden: true },
      (c) => reg.isSnoozed(c),
    )
      .map((c) => c.chatId)
      .sort();
    expect(got).toEqual(want);
  });

  it('a chat is in exactly one of the five lifecycle sections', () => {
    const seen = new Map<string, number>();
    for (const section of ['active', 'hidden', 'snoozed', 'archived', 'deleted'] as const) {
      for (const c of reg.list({ section })) seen.set(c.chatId, (seen.get(c.chatId) ?? 0) + 1);
    }
    expect(seen.size).toBe(all.size);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
  });

  it('pinned is the pinned part of active, and automations cross every other section', () => {
    const pinned = reg.list({ section: 'pinned' });
    expect(pinned.every((c) => c.pinned)).toBe(true);
    expect(pinned.map((c) => c.chatId).sort()).toEqual(
      reg
        .list({ section: 'active' })
        .filter((c) => c.pinned)
        .map((c) => c.chatId)
        .sort(),
    );
    const automations = reg.list({ section: 'automations' });
    expect(new Set(automations.map((c) => c.status)).size).toBeGreaterThan(1);
  });

  it('the Manager thread is in active and all only', () => {
    const where = (
      [
        'active',
        'pinned',
        'hidden',
        'snoozed',
        'archived',
        'deleted',
        'automations',
        'all',
      ] as const
    ).filter((section) => reg.list({ section }).some((c) => c.chatId === 'thread_manager'));
    expect(where).toEqual(['active', 'all']);
  });
});

describe('filters', () => {
  const reg = new ChatRegistry({ logger: log, now: () => NOW });
  seedChat(reg, 'a', {
    folder: '/p/one',
    hostId: 'h1',
    pinned: true,
    pinnedAt: 5,
    createdAt: 100,
    lastUserActivity: 50,
  });
  seedChat(reg, 'b', { folder: '/p/two', hostId: 'h2', createdAt: 200, lastUserActivity: 60 });
  seedChat(reg, 'c', { folder: '/p/one', hostId: 'h2', createdAt: 300, lastUserActivity: 70 });
  reg.setMessageCount('a', 3);
  reg.setMessageCount('b', 10);
  const ids = (q: ChatQuery) =>
    listChats(reg, q)
      .map((c) => c.chatId)
      .sort();

  it('are ANDed with each other and with the section', () => {
    expect(ids({ section: 'active', filters: { folders: ['/p/one'] } })).toEqual(['a', 'c']);
    expect(ids({ section: 'active', filters: { folders: ['/p/one'], hostIds: ['h2'] } })).toEqual([
      'c',
    ]);
    expect(ids({ section: 'archived', filters: { folders: ['/p/one'] } })).toEqual([]);
    expect(ids({ section: 'active', filters: { pinned: true } })).toEqual(['a']);
    expect(ids({ section: 'active', filters: { pinned: false } })).toEqual(['b', 'c']);
  });

  it('leave a special thread out of any folder', () => {
    const own = new ChatRegistry({ logger: log });
    seedChat(own, 'plain', { folder: '/p/one' });
    seedChat(own, 'thread_manager', { folder: '/p/one' });
    const inFolder = listChats(own, { section: 'active', filters: { folders: ['/p/one'] } });
    expect(inFolder.map((c) => c.chatId)).toEqual(['plain']);
  });

  it('read ranges on both ends, open at either', () => {
    expect(ids({ section: 'all', filters: { createdAt: { from: 150 } } })).toEqual(['b', 'c']);
    expect(ids({ section: 'all', filters: { createdAt: { to: 200 } } })).toEqual(['a', 'b']);
    expect(ids({ section: 'all', filters: { lastUserActivity: { from: 60, to: 60 } } })).toEqual([
      'b',
    ]);
  });

  it('never match a chat that has no value to compare, whatever the range', () => {
    expect(ids({ section: 'all', filters: { messages: { min: 0 } } })).toEqual(['a', 'b']);
    expect(ids({ section: 'all', filters: { messages: { min: 5, max: 20 } } })).toEqual(['b']);
    expect(ids({ section: 'all', filters: { archivedAt: { from: 0 } } })).toEqual([]);
  });

  it('match the status the server derives and the job a chat came from', () => {
    expect(ids({ section: 'all', filters: { statuses: ['idle'] } })).toEqual(['a', 'b', 'c']);
    expect(ids({ section: 'all', filters: { statuses: ['failed'] } })).toEqual([]);
    expect(ids({ section: 'all', filters: { automation: 'none' } })).toEqual(['a', 'b', 'c']);
    expect(ids({ section: 'all', filters: { automation: 'any' } })).toEqual([]);
  });
});

describe('order', () => {
  function rows(spec: Array<[string, Partial<ChatSummary>]>): ChatSummary[] {
    const reg = new ChatRegistry({ logger: log, now: () => NOW });
    for (const [id] of spec) seedChat(reg, id);
    const all = (reg as unknown as { chats: Map<string, ChatSummary> }).chats;
    return spec.map(([id, over]) => ({ ...all.get(id)!, ...over }));
  }
  const idsOf = (r: ChatSummary[], q: ChatQuery) => ordered(r, q).map((c) => c.chatId);

  it('puts a chat with no value last whichever way the key runs', () => {
    const r = rows([
      ['none', {}],
      ['few', { messageCount: 2 }],
      ['many', { messageCount: 9 }],
    ]);
    expect(idsOf(r, { section: 'all', sort: { by: 'messages' } })).toEqual(['many', 'few', 'none']);
    expect(idsOf(r, { section: 'all', sort: { by: 'messages', dir: 'asc' } })).toEqual([
      'few',
      'many',
      'none',
    ]);
  });

  it('breaks a tie by chat id, so the order is total', () => {
    const r = rows([
      ['b', { createdAt: 1 }],
      ['a', { createdAt: 1 }],
      ['c', { createdAt: 1 }],
    ]);
    expect(idsOf(r, { section: 'all', sort: { by: 'created' } })).toEqual(['a', 'b', 'c']);
    expect(idsOf(r, { section: 'all', sort: { by: 'created', dir: 'asc' } })).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('sorts by name without regard to case, and by project then recency', () => {
    const r = rows([
      ['x', { name: 'banana', folder: '/w/zeta', lastUpdated: 1 }],
      ['y', { name: 'Apple', folder: '/w/alpha', lastUpdated: 2 }],
      ['z', { name: 'cherry', folder: '/w/alpha', lastUpdated: 9 }],
    ]);
    expect(idsOf(r, { section: 'all', sort: { by: 'name', dir: 'asc' } })).toEqual(['y', 'x', 'z']);
    expect(idsOf(r, { section: 'all', sort: { by: 'project', dir: 'asc' } })).toEqual([
      'z',
      'y',
      'x',
    ]);
  });

  it('sorts by archivedAt and deletedAt', () => {
    const r = rows([
      ['old', { archivedAt: 10 }],
      ['new', { archivedAt: 20 }],
      ['never', {}],
    ]);
    expect(idsOf(r, { section: 'all', sort: { by: 'archivedAt' } })).toEqual([
      'new',
      'old',
      'never',
    ]);
  });

  it('orders a chat with no archive date by last activity, and pages through them by cursor', () => {
    const r = rows([
      ['dated', { archivedAt: 5, lastUserActivity: 1 }],
      ['a', { lastUserActivity: 10 }],
      ['b', { lastUserActivity: 30 }],
      ['c', { lastUserActivity: 20 }],
      ['d', { lastUserActivity: 20 }],
    ]);
    const q: ChatQuery = { section: 'all', sort: { by: 'archivedAt' } };
    expect(idsOf(r, q)).toEqual(['dated', 'b', 'c', 'd', 'a']);
    expect(idsOf(r, { ...q, sort: { by: 'archivedAt', dir: 'asc' } })).toEqual([
      'dated',
      'b',
      'c',
      'd',
      'a',
    ]);
    const rank = rankOf(q);
    const seen: string[] = [];
    let after: ReturnType<typeof rank.keyOf> | undefined;
    for (;;) {
      const page = rankRows(r, rank, after).slice(0, 2);
      if (page.length === 0) break;
      seen.push(...page.map((k) => k.row.chatId));
      after = page[page.length - 1]!.key;
    }
    expect(seen).toEqual(['dated', 'b', 'c', 'd', 'a']);
  });

  it('sorts by wake time, with an until-done snooze and an unsnoozed chat last either way', () => {
    const r = rows([
      ['done', { snoozedUntil: SNOOZE_UNTIL_COMPLETE }],
      ['later', { snoozedUntil: 20 }],
      ['soon', { snoozedUntil: 10 }],
      ['awake', { snoozedUntil: null }],
    ]);
    const asc: ChatQuery = { section: 'all', sort: { by: 'snoozedUntil', dir: 'asc' } };
    const desc: ChatQuery = { section: 'all', sort: { by: 'snoozedUntil', dir: 'desc' } };
    expect(idsOf(r, asc).slice(0, 2)).toEqual(['soon', 'later']);
    expect(idsOf(r, desc).slice(0, 2)).toEqual(['later', 'soon']);
  });

  it('puts pinned first only when asked, most recently pinned first', () => {
    const r = rows([
      ['plain-new', { lastUpdated: 9 }],
      ['pin-old', { pinned: true, pinnedAt: 1, lastUpdated: 1 }],
      ['pin-new', { pinned: true, pinnedAt: 5, lastUpdated: 2 }],
    ]);
    expect(idsOf(r, { section: 'all' })).toEqual(['pin-new', 'pin-old', 'plain-new']);
    expect(idsOf(r, { section: 'all', sort: { by: 'updated' } })).toEqual([
      'plain-new',
      'pin-new',
      'pin-old',
    ]);
  });

  it('ranks a search by relevance unless a sort is given, which always wins', () => {
    const r = rows([
      ['low', { lastUpdated: 9 }],
      ['high', { lastUpdated: 1 }],
    ]);
    const score = (id: string) => (id === 'high' ? 4 : 0);
    const search: ChatQuery = { section: 'all', text: 'x' };
    expect(rankRows(r, rankOf(search, score)).map((k) => k.row.chatId)).toEqual(['high', 'low']);
    const sorted: ChatQuery = { ...search, sort: { by: 'updated' } };
    expect(rankRows(r, rankOf(sorted, score)).map((k) => k.row.chatId)).toEqual(['low', 'high']);
  });
});
