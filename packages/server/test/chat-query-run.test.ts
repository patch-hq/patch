// Answering a chat query against the account database: paging by cursor, text matched by the search, and the
// bounds on how deep either goes (spec/04 § Chat query).
import { describe, expect, it } from 'vitest';
import type { ChatQuery } from '@patch/wire';
import type { ChatSummary } from '@patch/wire';
import { QUERY_DEPTH, runQuery, type QueryDeps } from '../src/chat-query-run.js';
import { queryRig as rig } from './helpers/query-rig.js';
import { chatRow } from './helpers/roster-rows.js';

async function run(d: QueryDeps, query: ChatQuery, limit = 50, cursor?: string, skip?: number) {
  const page = await runQuery(d, query, {
    limit,
    ...(cursor === undefined ? {} : { cursor }),
    ...(skip === undefined ? {} : { skip }),
  });
  if ('error' in page) throw new Error(page.error);
  return page;
}

const ids = (chats: ChatSummary[]) => chats.map((c) => c.chatId);

async function walk(d: QueryDeps, query: ChatQuery, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await run(d, query, limit, cursor);
    seen.push(...ids(page.chats));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return seen;
}

const numbered = (n: number, over: (i: number) => Partial<ChatSummary> = () => ({})) =>
  Array.from({ length: n }, (_, i) =>
    chatRow(`c${String(i).padStart(3, '0')}`, { lastUpdated: 100 + i, ...over(i) }),
  );

describe('a query without text', () => {
  it('walks every row once, newest first, and the last page has no cursor', async () => {
    const d = await rig(numbered(23));
    const seen = await walk(d, { section: 'active' }, 10);
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    expect(seen[0]).toBe('c022');
    expect((await run(d, { section: 'active' }, 10)).total).toBe(23);
  });

  it('counts with limit 0 and pages by offset to the same rows as the cursor', async () => {
    const d = await rig(numbered(12));
    const q: ChatQuery = { section: 'active' };
    const counted = await run(d, q, 0);
    expect(counted).toMatchObject({ chats: [], total: 12, totalCapped: false, nextCursor: null });
    const first = await run(d, q, 4);
    const byCursor = await run(d, q, 4, first.nextCursor!);
    const byOffset = await run(d, q, 4, undefined, 4);
    expect(ids(byOffset.chats)).toEqual(ids(byCursor.chats));
    expect(byOffset.nextCursor).toBe(byCursor.nextCursor);
  });

  it('refuses a cursor from another query or one that is not a cursor', async () => {
    const d = await rig(numbered(6));
    const page = await run(d, { section: 'active' }, 2);
    expect(await runQuery(d, { section: 'all' }, { limit: 2, cursor: page.nextCursor! })).toEqual({
      error: 'cursor belongs to a different query',
    });
    expect(await runQuery(d, { section: 'all' }, { limit: 2, cursor: 'nope' })).toEqual({
      error: 'cursor is not a valid chat query cursor',
    });
  });
});

describe('a query with text', () => {
  const named = () => [
    chatRow('a', { name: 'Quarterly tax', lastUpdated: 10 }),
    chatRow('b', { name: 'Tax notes', lastUpdated: 30 }),
    chatRow('c', { name: 'Holiday', lastUpdated: 40 }),
    chatRow('d', { name: 'Tax return', status: 'archived', lastUpdated: 50 }),
  ];

  it('finds by name, ranks newest first, and takes the section and filters of the query', async () => {
    const d = await rig(named());
    expect(ids((await run(d, { section: 'active', text: 'tax' })).chats)).toEqual(['b', 'a']);
    expect(ids((await run(d, { section: 'all', text: 'tax' })).chats)).toEqual(['d', 'b', 'a']);
    const page = await run(d, {
      section: 'all',
      text: 'tax',
      filters: { statuses: ['idle'] },
    });
    expect(page.chats).toEqual([]);
    expect(page.total).toBe(0);
  });

  it('pages by relevance and by an explicit sort, each walking the matches once', async () => {
    const rows = numbered(30, (i) => ({ name: `tax ${i}` }));
    const d = await rig(rows);
    const relevance = await walk(d, { section: 'active', text: 'tax' }, 7);
    expect(relevance).toHaveLength(30);
    expect(relevance[0]).toBe('c029');
    const byName = await walk(
      d,
      { section: 'active', text: 'tax', sort: { by: 'name', dir: 'asc' } },
      7,
    );
    expect(new Set(byName).size).toBe(30);
    expect(byName[0]).toBe('c000');
  });

  it('finds what was said in a chat and says how it matched', async () => {
    const d = await rig(
      [chatRow('a', { name: 'One' }), chatRow('b', { name: 'Two' })],
      [{ chatId: 'b', content: 'the zebra crossing' }],
    );
    const page = await run(d, { section: 'active', text: 'zebra' });
    expect(ids(page.chats)).toEqual(['b']);
    expect(page.hits.get('b')).toMatchObject({ nameMatch: false, messageMatches: 1 });
  });

  it('looks at no more than QUERY_DEPTH chats and says its total is capped', async () => {
    const d = await rig(numbered(QUERY_DEPTH + 50, () => ({ name: 'tax' })));
    const page = await run(d, { section: 'active', text: 'tax' }, 0);
    expect(page.total).toBe(QUERY_DEPTH);
    expect(page.totalCapped).toBe(true);
  });
});

describe('a subagent', () => {
  it('is in no section, however many there are, and is still read by its id', async () => {
    const rows = [
      ...numbered(3),
      ...Array.from({ length: 500 }, (_, i) =>
        chatRow(`sub${i}`, { lastUpdated: 1000 + i, subagentOf: 'c000' }),
      ),
    ];
    const d = await rig(rows);
    for (const section of ['active', 'all', 'hidden', 'archived'] as const) {
      const seen = await walk(d, { section }, 50);
      expect(
        seen.some((id) => id.startsWith('sub')),
        section,
      ).toBe(false);
    }
    expect((await run(d, { section: 'all' }, 0)).total).toBe(3);
    expect((await d.store.roster.get('sub7'))?.subagentOf).toBe('c000');
  });

  it('is in no feed either, so a device catching up never hears of it', async () => {
    const d = await rig([]);
    for (const row of [...numbered(2), chatRow('kid', { subagentOf: 'c000' })]) {
      await d.store.roster.upsert(row);
    }
    const changed = await d.store.roster.changedSince(0, 100);
    expect(changed.map((c) => c.chatId).sort()).toEqual(['c000', 'c001']);
  });
});
