// Answering a chat query: paging by position, text over the record, and the
// cost of a page at the size of a real account (spec/04 § Chat query).
import { describe, it, expect } from 'vitest';
import type { ChatQuery } from '@patch/wire';
import { ChatRegistry, type ChatSummary } from '../src/chat-registry.js';
import { ChatLogStore } from '../src/chat-log-store.js';
import { pageOf, resolveQuery, type QueryDeps } from '../src/chat-query-run.js';
import { seedChat } from './helpers/seed-chats.js';

const log = { warn: () => undefined };

function deps(): QueryDeps & { chatRegistry: ChatRegistry; chatLogStore: ChatLogStore } {
  return {
    chatRegistry: new ChatRegistry({ logger: log, now: () => 1_700_000_000_000 }),
    chatLogStore: new ChatLogStore({ logger: log }),
  };
}

async function run(d: QueryDeps, query: ChatQuery, o: { limit?: number; cursor?: string } = {}) {
  const page = pageOf(await resolveQuery(d, query), query, {
    limit: o.limit ?? 50,
    ...(o.cursor !== undefined ? { cursor: o.cursor } : {}),
  });
  if ('error' in page) throw new Error(page.error);
  return page;
}

const ids = (chats: ChatSummary[]) => chats.map((c) => c.chatId);

describe('paging by position', () => {
  it('walks every row once, in order, and the last page has no cursor', async () => {
    const d = deps();
    for (let i = 0; i < 23; i++)
      seedChat(d.chatRegistry, `c${String(i).padStart(2, '0')}`, { lastUpdated: 100 + i });
    const q: ChatQuery = { section: 'active' };
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await run(d, q, { limit: 10, ...(cursor ? { cursor } : {}) });
      expect(page.total).toBe(23);
      seen.push(...ids(page.chats));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(23);
    expect(seen[0]).toBe('c22');
    expect(new Set(seen).size).toBe(23);
  });

  it('keeps its place while rows move, vanish and appear between pages', async () => {
    const d = deps();
    const reg = d.chatRegistry;
    for (let i = 0; i < 12; i++)
      seedChat(reg, `c${String(i).padStart(2, '0')}`, { lastUpdated: 100 + i });
    const q: ChatQuery = { section: 'active' };
    const first = await run(d, q, { limit: 4 });
    expect(ids(first.chats)).toEqual(['c11', 'c10', 'c09', 'c08']);
    // A row already returned moves to the top; one not yet reached is deleted; a new one arrives at the top.
    reg.observe({ type: 'chat.state', permissionMode: 'auto', chatId: 'c09', lastUpdated: 999 });
    reg.remove('c06');
    seedChat(reg, 'fresh', { lastUpdated: 1000 });
    const second = await run(d, q, { limit: 4, cursor: first.nextCursor! });
    expect(ids(second.chats)).toEqual(['c07', 'c05', 'c04', 'c03']);
    const third = await run(d, q, { limit: 10, cursor: second.nextCursor! });
    expect(ids(third.chats)).toEqual(['c02', 'c01', 'c00']);
    expect(third.nextCursor).toBeNull();
  });

  it('pages a sort with missing values in both directions without losing the rows that have none', async () => {
    const d = deps();
    for (let i = 0; i < 9; i++) {
      seedChat(d.chatRegistry, `c${i}`);
      if (i % 3 !== 0) d.chatRegistry.setMessageCount(`c${i}`, i);
    }
    for (const dir of ['asc', 'desc'] as const) {
      const q: ChatQuery = { section: 'all', sort: { by: 'messages', dir } };
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await run(d, q, { limit: 2, ...(cursor ? { cursor } : {}) });
        seen.push(...ids(page.chats));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toHaveLength(9);
      expect(seen.slice(-3).sort()).toEqual(['c0', 'c3', 'c6']);
    }
  });

  it('refuses a cursor from another query, and one that is not a cursor', async () => {
    const d = deps();
    for (let i = 0; i < 5; i++) seedChat(d.chatRegistry, `c${i}`, { lastUpdated: i });
    const page = await run(d, { section: 'active' }, { limit: 2 });
    const other = await resolveQuery(d, { section: 'all' });
    const mismatch = pageOf(other, { section: 'all' }, { limit: 2, cursor: page.nextCursor! });
    expect(mismatch).toEqual({ error: 'cursor belongs to a different query' });
    expect(pageOf(other, { section: 'all' }, { limit: 2, cursor: 'nope' })).toEqual({
      error: 'cursor is not a valid chat query cursor',
    });
  });

  it('answers limit 0 with the total alone', async () => {
    const d = deps();
    for (let i = 0; i < 5; i++) seedChat(d.chatRegistry, `c${i}`);
    expect(await run(d, { section: 'active' }, { limit: 0 })).toEqual({
      chats: [],
      total: 5,
      nextCursor: null,
    });
  });
});

describe('text and filters', () => {
  function withTranscripts(): ReturnType<typeof deps> {
    const d = deps();
    seedChat(d.chatRegistry, 'tax', { name: 'Tax return', folder: '/w/finance' });
    seedChat(d.chatRegistry, 'talk', { name: 'Chat', folder: '/w/finance' });
    seedChat(d.chatRegistry, 'other', { name: 'Chat', folder: '/w/garden', status: 'archived' });
    d.chatLogStore.commit({
      type: 'chat.message',
      chatId: 'talk',
      seq: 0,
      role: 'user',
      content: 'where is my tax return form',
    } as never);
    d.chatLogStore.commit({
      type: 'chat.message',
      chatId: 'other',
      seq: 0,
      role: 'user',
      content: 'tax advice for the allotment',
    } as never);
    return d;
  }

  it('finds a chat by its name or by what was said, ranking a title above a body', async () => {
    const d = withTranscripts();
    const page = await run(d, { section: 'all', text: 'tax' });
    expect(ids(page.chats)).toEqual(['tax', 'talk', 'other']);
    expect(page.total).toBe(3);
  });

  it('applies the structured filters first, so text is read only for what is left', async () => {
    const d = withTranscripts();
    let read = 0;
    const counting = {
      ...d,
      chatLogStore: {
        searchMessages: (...a: Parameters<ChatLogStore['searchMessages']>) => {
          read += 1;
          return d.chatLogStore.searchMessages(...a);
        },
      },
    };
    const page = await run(counting, {
      section: 'all',
      text: 'tax',
      filters: { folders: ['/w/finance'] },
    });
    expect(ids(page.chats)).toEqual(['tax', 'talk']);
    expect(read).toBe(2);
  });

  it('lets an explicit sort win over relevance', async () => {
    const d = withTranscripts();
    const page = await run(d, { section: 'all', text: 'tax', sort: { by: 'name', dir: 'asc' } });
    expect(ids(page.chats)).toEqual(['other', 'talk', 'tax']);
  });
});

describe('at the size of a real account', () => {
  const N = 20_000;
  function big(): ReturnType<typeof deps> {
    const d = deps();
    seedChat(d.chatRegistry, 'base');
    const base = d.chatRegistry.get('base')!;
    d.chatRegistry.seed(
      Array.from({ length: N }, (_, i) => ({
        ...base,
        chatId: `chat-${String(i).padStart(6, '0')}`,
        folder: `/proj/${i % 200}`,
        hidden: i % 2 === 0,
        status: i % 7 === 0 ? ('archived' as const) : ('active' as const),
        lastUpdated: 1_000_000 + ((i * 7919) % N),
        messageCount: i % 50,
        ...(i % 7 === 0 ? { archivedAt: 5_000_000 + i } : {}),
      })),
    );
    return d;
  }

  it('cuts a first page, a deep page and a count in well under a request’s budget', async () => {
    const d = big();
    const timed = async (q: ChatQuery, o: { limit: number; cursor?: string }) => {
      const t = performance.now();
      const page = await run(d, q, o);
      return { page, ms: performance.now() - t };
    };
    const hidden: ChatQuery = { section: 'hidden', sort: { by: 'updated', dir: 'asc' } };
    const first = await timed(hidden, { limit: 50 });
    expect(first.page.total).toBeGreaterThan(8_000);
    expect(first.page.chats).toHaveLength(50);
    const deep = await timed(hidden, { limit: 50, cursor: first.page.nextCursor! });
    expect(deep.page.chats).toHaveLength(50);
    const archived = await timed(
      { section: 'archived', filters: { messages: { min: 10 } }, sort: { by: 'archivedAt' } },
      { limit: 50 },
    );
    const count = await timed({ section: 'all' }, { limit: 0 });
    expect(count.page.total).toBe(N + 1);
    for (const { ms } of [first, deep, archived, count]) expect(ms).toBeLessThan(400);
  });

  it('walks every hidden chat by cursor without a repeat or a gap', async () => {
    const d = big();
    const q: ChatQuery = { section: 'hidden', sort: { by: 'updated' } };
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await run(d, q, { limit: 200, ...(cursor ? { cursor } : {}) });
      for (const c of page.chats) {
        expect(seen.has(c.chatId)).toBe(false);
        seen.add(c.chatId);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.size).toBe(d.chatRegistry.list(q).length);
  });
});
