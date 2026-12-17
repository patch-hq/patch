// The roster against the in-memory query it replaces: every section, sort and filter, paged by cursor, must
// give the same chats in the same order.

import { RESERVED_SPECIAL_THREAD_IDS, SNOOZE_UNTIL_COMPLETE, type ChatQuery } from '@patch/wire';
import { describe, expect, it } from 'vitest';
import type { ChatSummary } from '../../src/chat-registry.js';
import { matches, rankOf, rankRows } from '../../src/chat-query.js';
import { Roster } from '../../src/roster.js';
import { SNOOZE_COMPLETE } from '../../src/roster-query.js';
import { openDb } from './fixture.js';

const NOW = 1_000_000;
const special = [...RESERVED_SPECIAL_THREAD_IDS][0]!;

function random(seed: number): () => number {
  let x = seed;
  return () => (x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

function makeRows(n: number): ChatSummary[] {
  const r = random(7);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const maybe = <T>(v: T, odds = 0.5): T | undefined => (r() < odds ? v : undefined);
  const rows = Array.from({ length: n }, (_, i): ChatSummary => {
    const pinned = r() < 0.15;
    const status = pick(['active', 'active', 'active', 'archived', 'deleted', 'errored'] as const);
    return {
      chatId: i === 0 ? special : `c${String(i).padStart(3, '0')}`,
      name: maybe(pick(['Alpha', 'beta', 'Gamma', 'delta'])) ?? null,
      hostId: pick(['h1', 'h2']),
      folder: pick(['/p/a', '/p/b', '/q/C']),
      status,
      hidden: r() < 0.3,
      pinned,
      // An unpinned chat's stale pin time does not order it: the roster ranks it with the rest.
      pinnedAt: pinned ? (maybe(Math.floor(r() * 5)) ?? null) : null,
      snoozedUntil: maybe(pick([NOW - 5, NOW + 5, SNOOZE_UNTIL_COMPLETE]), 0.3) ?? null,
      snoozeShown: maybe(true, 0.1),
      lastUpdated: Math.floor(r() * 20),
      lastUserActivity: Math.floor(r() * 20),
      createdAt: maybe(Math.floor(r() * 10)),
      archivedAt: maybe(Math.floor(r() * 10), 0.3),
      deletedAt: maybe(Math.floor(r() * 10), 0.3),
      messageCount: maybe(Math.floor(r() * 6)),
      jobId: maybe(pick(['j1', 'j2']), 0.4) ?? null,
      chatStatus: { state: pick(['idle', 'running']) },
    } as unknown as ChatSummary;
  });
  return rows;
}

const clock = {
  isSnoozed: (c: ChatSummary) =>
    c.snoozedUntil !== null &&
    c.snoozedUntil > NOW &&
    c.status === 'active' &&
    c.snoozeShown !== true,
};

async function seeded() {
  const db = await openDb();
  const roster = new Roster(db, () => NOW);
  const rows = makeRows(300);
  for (const row of rows) await roster.upsert(row);
  return { roster, rows };
}

async function everything(
  roster: Roster,
  query: Omit<ChatQuery, 'text'>,
  limit: number,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await roster.list(query, { limit, ...(cursor ? { cursor } : {}) });
    ids.push(...page.chats.map((c) => c.chatId));
    cursor = page.next ?? undefined;
  } while (cursor);
  return ids;
}

const expected = (rows: ChatSummary[], query: ChatQuery): string[] =>
  rankRows(
    rows.filter((c) => matches(c, query, clock)),
    rankOf(query),
  ).map((k) => k.row.chatId);

describe('Roster', () => {
  it('gives every section, sort and direction the order and members the old query did, page by page', async () => {
    const { roster, rows } = await seeded();
    const sections = [
      'active',
      'pinned',
      'hidden',
      'snoozed',
      'archived',
      'deleted',
      'automations',
      'all',
    ] as const;
    const sorts = [
      'archivedAt',
      'deletedAt',
      'snoozedUntil',
      'lastActivity',
      'created',
      'name',
      'messages',
      'project',
      'updated',
    ] as const;
    for (const section of sections) {
      for (const by of sorts) {
        for (const dir of ['desc', 'asc'] as const) {
          for (const pinnedFirst of [false, true]) {
            const query: ChatQuery = { section, sort: { by, dir, pinnedFirst } };
            expect(await everything(roster, query, 25), JSON.stringify(query)).toEqual(
              expected(rows, query),
            );
          }
        }
      }
    }
  }, 120_000);

  it('answers the default order, a union of sections, and every filter', async () => {
    const { roster, rows } = await seeded();
    const queries: ChatQuery[] = [
      { section: 'active' },
      { section: ['active', 'archived', 'all'] },
      { section: 'all', filters: { folders: ['/p/a', '/q/C'] } },
      { section: 'all', filters: { folders: ['/p/b'] }, sort: { by: 'lastActivity' } },
      { section: 'all', filters: { hostIds: ['h2'], pinned: false } },
      { section: 'all', filters: { statuses: ['running'] } },
      { section: 'automations', filters: { automation: { jobIds: ['j1'] } } },
      { section: 'all', filters: { automation: { jobIds: ['j2'] } }, sort: { by: 'updated' } },
      { section: 'all', filters: { automation: 'any' } },
      { section: 'all', filters: { automation: 'none' } },
      { section: 'all', filters: { messages: { min: 2, max: 4 } } },
      { section: 'all', filters: { messages: {} } },
      { section: 'all', filters: { archivedAt: { from: 3 }, deletedAt: { to: 8 } } },
      {
        section: 'all',
        filters: { lastUserActivity: { from: 4, to: 12 }, createdAt: { from: 1 } },
      },
    ];
    for (const query of queries) {
      expect(await everything(roster, query, 17), JSON.stringify(query)).toEqual(
        expected(rows, query),
      );
    }
  }, 60_000);

  it('counts a section, and stops at the cap', async () => {
    const { roster, rows } = await seeded();
    for (const section of ['active', 'hidden', 'all'] as const) {
      expect(await roster.count({ section })).toEqual({
        count: rows.filter((c) => matches(c, { section }, clock)).length,
        capped: false,
      });
    }
  });

  it('restricts a query to the chats a search found, in the order the query asks for', async () => {
    const { roster, rows } = await seeded();
    const found = rows.filter((_, i) => i % 7 === 0).map((c) => c.chatId);
    for (const query of [
      { section: 'all' },
      { section: 'archived', sort: { by: 'name', dir: 'asc' } },
      { section: ['active', 'hidden'], sort: { by: 'updated', pinnedFirst: true } },
    ] as ChatQuery[]) {
      const want = expected(rows, query).filter((id) => found.includes(id));
      const got: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await roster.list(query, {
          limit: 6,
          chatIds: found,
          ...(cursor ? { cursor } : {}),
        });
        got.push(...page.chats.map((c) => c.chatId));
        cursor = page.next ?? undefined;
      } while (cursor);
      expect(got, JSON.stringify(query)).toEqual(want);
      expect((await roster.count(query, found)).count).toBe(want.length);
    }
  });

  it('lists the folders that hold a live chat, newest first, as the registry did', async () => {
    const { roster, rows } = await seeded();
    const live = rows.filter((c) => c.status !== 'deleted' && c.chatId !== special);
    const newest = new Map<string, number>();
    for (const c of live) newest.set(c.folder, Math.max(newest.get(c.folder) ?? -1, c.lastUpdated));
    const folders = await roster.folders();
    expect(folders.map((f) => [f.folder, f.lastUpdated])).toEqual(
      [...newest].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    );
    for (const f of folders) {
      expect(
        live.some(
          (c) => c.folder === f.folder && c.lastUpdated === f.lastUpdated && c.hostId === f.hostId,
        ),
      ).toBe(true);
    }
  });

  it('refuses a sort by relevance, which belongs to the search', async () => {
    const { roster } = await seeded();
    await expect(
      roster.list({ section: 'all', sort: { by: 'relevance' } }, { limit: 5 }),
    ).rejects.toThrow('relevance');
  });

  it('merges a patch into a row, moves it between sections, and forgets a removed chat', async () => {
    const { roster } = await seeded();
    const [first] = (await roster.list({ section: 'pinned' }, { limit: 1 })).chats;
    const row = await roster.patch(first!.chatId, { pinned: false, name: 'renamed' });
    expect(row).toMatchObject({ chatId: first!.chatId, name: 'renamed', pinned: false });
    expect(row).not.toHaveProperty('projectKey');
    expect(await everything(roster, { section: 'pinned' }, 50)).not.toContain(first!.chatId);
    expect(await roster.patch('nobody', { name: 'x' })).toBeUndefined();
    await roster.remove(first!.chatId);
    expect(await roster.get(first!.chatId)).toBeUndefined();
  });

  it('holds only open rows, at most its capacity, and keeps them current', async () => {
    const db = await openDb();
    const roster = new Roster(db, () => NOW, 2);
    const [a, b, c] = makeRows(4).slice(1);
    for (const row of [a!, b!, c!]) await roster.upsert(row);
    expect(await roster.open(a!.chatId)).toMatchObject({ chatId: a!.chatId });
    await roster.open(b!.chatId);
    await roster.open(c!.chatId);
    await roster.patch(c!.chatId, { name: 'held' });
    expect((await roster.get(c!.chatId))?.name).toBe('held');
    roster.release(c!.chatId);
    expect((await roster.get(c!.chatId))?.name).toBe('held');
  });

  it('uses the same "never ends" snooze as the wire', () => {
    expect(SNOOZE_COMPLETE).toBe(SNOOZE_UNTIL_COMPLETE);
  });
});
