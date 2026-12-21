// POST /api/chats/query, POST /api/chats/bulk, and the older GET params that
// now mean a query (spec/01 § Endpoints, spec/04 § Chat query, § Bulk actions).
import { afterEach, describe, expect, it } from 'vitest';
import type { BulkRequest, WireEvent } from '@patch/wire';
import { runBulk, type BulkDeps } from '../src/chat-bulk.js';
import { chatApp } from './helpers/chat-app.js';
import { seedChat as seedRig, stateRig } from './helpers/chat-state-rig.js';
import { turnStarted } from './support/turn-facts.js';
import { observe } from './helpers/observe.js';

type App = Awaited<ReturnType<typeof chatApp>>;
let app: App;
const seedChat = (
  a: Pick<App, 'chatState'>,
  chatId: string,
  f: Parameters<typeof seedRig>[2] = {},
) => seedRig({ observe: (event) => observe(a.chatState, event) }, chatId, f);
afterEach(async () => app?.close());

async function seeded(): Promise<App> {
  app = await chatApp();
  for (let i = 1; i <= 6; i++) await seedChat(app, `a${i}`, { folder: '/p/one', lastUpdated: i });
  await seedChat(app, 'h1', { folder: '/p/one', hidden: true, lastUpdated: 1 });
  await seedChat(app, 'h2', { folder: '/p/two', hidden: true, lastUpdated: 2 });
  await seedChat(app, 'x1', { folder: '/p/two', status: 'archived', lastUpdated: 3 });
  await seedChat(app, 'd1', { status: 'deleted', lastUpdated: 4 });
  await seedChat(app, 'thread_manager', { folder: '/p/one' });
  await app.chatState.settled();
  return app;
}

describe('POST /api/chats/query', () => {
  it('answers a page with the whole query’s total and a cursor to the next', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/query', { query: { section: 'active' }, limit: 3 });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { chats: { chatId: string }[]; total: number; nextCursor: string };
    expect(body.chats.map((c) => c.chatId)).toEqual(['a6', 'a5', 'a4']);
    expect(body.total).toBe(7);
    const next = await a.post('/api/chats/query', {
      query: { section: 'active' },
      limit: 10,
      cursor: body.nextCursor,
    });
    const rest = next.json() as { chats: { chatId: string }[]; nextCursor: string | null };
    expect(rest.chats.map((c) => c.chatId)).toEqual(['a3', 'a2', 'a1', 'thread_manager']);
    expect(rest.nextCursor).toBeNull();
  });

  it('counts with limit 0', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/query', { query: { section: 'hidden' }, limit: 0 });
    expect(res.json()).toEqual({ chats: [], total: 2, totalCapped: false, nextCursor: null });
  });

  it('narrows by filter and finds by text', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/query', {
      query: { section: 'all', filters: { folders: ['/p/two'] } },
      limit: 10,
    });
    expect(
      (res.json() as { chats: { chatId: string }[] }).chats.map((c) => c.chatId).sort(),
    ).toEqual(['h2', 'x1']);
    await observe(a.chatState, {
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'a2',
      lastUpdated: 9,
      name: 'Quarterly tax',
    });
    await a.chatState.settled();
    const found = await a.post('/api/chats/query', {
      query: { section: 'all', text: 'quarterly' },
      limit: 10,
    });
    expect((found.json() as { chats: { chatId: string }[] }).chats.map((c) => c.chatId)).toEqual([
      'a2',
    ]);
  });

  it('refuses a malformed query, an unknown field, and a cursor from another query', async () => {
    const a = await seeded();
    expect(
      (await a.post('/api/chats/query', { query: { section: 'nope' }, limit: 5 })).statusCode,
    ).toBe(400);
    expect(
      (await a.post('/api/chats/query', { query: { section: 'all', bogus: 1 }, limit: 5 }))
        .statusCode,
    ).toBe(400);
    expect(
      (await a.post('/api/chats/query', { query: { section: 'all' }, limit: 500 })).statusCode,
    ).toBe(400);
    const page = (
      await a.post('/api/chats/query', { query: { section: 'active' }, limit: 2 })
    ).json() as { nextCursor: string };
    const res = await a.post('/api/chats/query', {
      query: { section: 'all' },
      limit: 2,
      cursor: page.nextCursor,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'cursor belongs to a different query' });
  });

  it('needs a signed-in surface', async () => {
    const a = await seeded();
    const res = await a.app.inject({
      method: 'POST',
      url: '/api/chats/query',
      payload: { query: { section: 'all' }, limit: 1 },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /api/chats with the params clients built before the query', () => {
  it('lists each section as it always did', async () => {
    const a = await seeded();
    const ids = async (qs: string) =>
      ((await a.get(`/api/chats${qs}`)).json() as { chats: { chatId: string }[] }).chats.map(
        (c) => c.chatId,
      );
    expect(await ids('')).toEqual(['a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'thread_manager']);
    expect(await ids('?hidden=only&order=asc')).toEqual(['h1', 'h2']);
    expect(await ids('?archived=only')).toEqual(['x1']);
    expect(await ids('?deleted=only')).toEqual(['d1']);
    expect(await ids('?archived=include')).toContain('x1');
  });

  it('still pages by offset, and by the cursor it hands out', async () => {
    const a = await seeded();
    const first = (await a.get('/api/chats?limit=3')).json() as {
      chats: { chatId: string }[];
      nextCursor: string;
      nextOffset: number;
    };
    expect(first.nextOffset).toBe(3);
    const byOffset = (await a.get('/api/chats?limit=3&offset=3')).json() as {
      chats: { chatId: string }[];
    };
    const byCursor = (await a.get(`/api/chats?limit=3&cursor=${first.nextCursor}`)).json() as {
      chats: { chatId: string }[];
    };
    expect(byCursor.chats.map((c) => c.chatId)).toEqual(byOffset.chats.map((c) => c.chatId));
    expect((await a.get(`/api/chats?hidden=only&cursor=${first.nextCursor}`)).statusCode).toBe(400);
  });

  it('refuses a value it does not know', async () => {
    const a = await seeded();
    for (const qs of [
      'archived=maybe',
      'deleted=include',
      'order=sideways',
      'limit=0',
      'offset=-1',
      'cursor=x&offset=1',
    ]) {
      expect((await a.get(`/api/chats?${qs}`)).statusCode).toBe(400);
    }
  });

  it('counts the sections from the same query', async () => {
    const a = await seeded();
    expect((await a.get('/api/chats/counts')).json()).toEqual({
      archived: 1,
      snoozed: 0,
      hidden: 2,
      deleted: 1,
      automations: 0,
    });
  });
});

describe('POST /api/chats/bulk', () => {
  it('acts on chats by id, with the single-chat actions’ own frames', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/bulk', {
      action: 'archive',
      target: { ids: ['a1', 'a2'] },
    });
    expect(res.json()).toEqual({ done: 2, skipped: [] });
    expect(a.sent('chat.archive_request')).toMatchObject([
      { chatId: 'a1', archived: true },
      { chatId: 'a2', archived: true },
    ]);
  });

  it('reports what it skipped, and why', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/bulk', {
      action: 'archive',
      target: { ids: ['a1', 'nope', 'thread_manager', 'x1', 'd1'] },
    });
    expect(res.json()).toEqual({
      done: 1,
      skipped: [
        { chatId: 'nope', reason: 'unknown_chat' },
        { chatId: 'thread_manager', reason: 'reserved_special_thread' },
        { chatId: 'x1', reason: 'not_applicable' },
        { chatId: 'd1', reason: 'not_applicable' },
      ],
    });
    const del = await a.post('/api/chats/bulk', {
      action: 'delete',
      target: { ids: ['thread_manager'] },
    });
    expect(del.json()).toEqual({
      done: 0,
      skipped: [{ chatId: 'thread_manager', reason: 'reserved_special_thread' }],
    });
  });

  it('acts on everything a query selects except the rows deselected', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/bulk', {
      action: 'delete',
      target: { query: { section: 'hidden' }, except: ['h2'], expectedTotal: 2 },
    });
    expect(res.json()).toEqual({ done: 1, skipped: [] });
    expect((await a.chatState.open('h1'))?.status).toBe('deleted');
    expect((await a.chatState.open('h2'))?.status).toBe('active');
  });

  it('refuses with the current total when the query no longer matches what the user saw', async () => {
    const a = await seeded();
    const res = await a.post('/api/chats/bulk', {
      action: 'delete',
      target: { query: { section: 'hidden' }, expectedTotal: 3 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'total_changed', total: 2 });
    expect(a.sent('chat.delete_request')).toEqual([]);
    expect((await a.chatState.open('h1'))?.status).toBe('active');
  });

  it('stops a chat before it deletes it, and restores what was deleted', async () => {
    const a = await seeded();
    await a.post('/api/chats/bulk', { action: 'delete', target: { ids: ['a1'] } });
    await a.chatState.settled();
    expect(a.sent('chat.stop_request')).toMatchObject([{ chatId: 'a1' }]);
    expect(a.sent('chat.delete_request')).toMatchObject([{ chatId: 'a1', deleted: true }]);
    const back = await a.post('/api/chats/bulk', {
      action: 'restore',
      target: { query: { section: 'deleted' }, expectedTotal: 2 },
    });
    expect(back.json()).toEqual({ done: 2, skipped: [] });
    expect((await a.chatState.open('a1'))?.status).toBe('active');
  });

  it('refuses a body it cannot read', async () => {
    const a = await seeded();
    for (const body of [
      { action: 'pin', target: { ids: ['a1'] } },
      { action: 'archive', target: {} },
      { action: 'archive', target: { query: { section: 'all' } } },
    ]) {
      expect((await a.post('/api/chats/bulk', body)).statusCode).toBe(400);
    }
  });
});

describe('bulk actions as the server runs them', () => {
  async function rig() {
    const sent: WireEvent[] = [];
    const moved: number[] = [];
    const chats = await stateRig();
    for (const id of ['r1', 'r2', 'r3', 'thread_manager']) await seedRig(chats, id);
    await chats.state.settled();
    chats.state.onSectionsMoved((rows) => void moved.push(rows.length));
    const deps = {
      hostLink: { send: (_s: string, e: WireEvent) => void sent.push(e) },
      roster: chats.roster,
      chatState: chats.state,
      composerDrafts: { clear: () => undefined },
      composerAttachments: { get: () => [], set: () => undefined },
      attachmentsDir: '/nonexistent',
      dropHeld: () => undefined,
      store: chats.store,
    } as unknown as BulkDeps;
    return { deps, sent, moved, chats };
  }
  const bulk = (action: BulkRequest['action'], ids: string[]): BulkRequest => ({
    action,
    target: { ids },
  });

  it('hints nothing when nothing changed', async () => {
    const { deps, moved } = await rig();
    await runBulk(deps, 's1', bulk('restore', ['r1', 'ghost']));
    await Promise.resolve();
    expect(moved).toEqual([]);
  });

  it('asks the host to hide and show, refusing a special thread and an archived chat as the route does', async () => {
    const { deps, sent, chats } = await rig();
    await seedRig(chats, 'old', { status: 'archived' });
    await chats.state.settled();
    const hide = await runBulk(deps, 's1', bulk('hide', ['r1', 'old', 'thread_manager', 'ghost']));
    expect(hide.body).toMatchObject({ done: 1 });
    expect((hide.body as { skipped: unknown[] }).skipped).toEqual([
      { chatId: 'old', reason: 'not_applicable' },
      { chatId: 'thread_manager', reason: 'reserved_special_thread' },
      { chatId: 'ghost', reason: 'unknown_chat' },
    ]);
    expect(sent.filter((e) => e.type === 'chat.hide_request')).toEqual([
      { type: 'chat.hide_request', chatId: 'r1', hidden: true },
    ]);
    await seedRig(chats, 'h', { hidden: true });
    await chats.state.settled();
    await runBulk(deps, 's1', bulk('show', ['h', 'r2']));
    expect(sent.filter((e) => e.type === 'chat.hide_request').at(-1)).toEqual({
      type: 'chat.hide_request',
      chatId: 'h',
      hidden: false,
    });
  });

  it('stops a running chat it archives, and leaves an idle one alone', async () => {
    const { deps, sent, chats } = await rig();
    await chats.observe(turnStarted('r1'));
    expect(chats.get('r1')?.chatStatus?.state).toBe('running');
    await runBulk(deps, 's1', bulk('archive', ['r1', 'r2']));
    expect(sent.filter((e) => e.type === 'chat.stop_request')).toMatchObject([{ chatId: 'r1' }]);
    expect(sent.filter((e) => e.type === 'chat.archive_request')).toHaveLength(2);
  });
});

describe('hide route and bulk hide', () => {
  it('refuse the same chats', async () => {
    const a = await seeded();
    for (const id of ['x1', 'thread_manager', 'nope']) {
      const single = await a.post(`/api/chats/${id}/hide`, { hidden: true });
      const bulk = await a.post('/api/chats/bulk', { action: 'hide', target: { ids: [id] } });
      expect(single.statusCode).not.toBe(200);
      expect((bulk.json() as { done: number }).done).toBe(0);
    }
    expect((await a.post('/api/chats/a1/hide', { hidden: true })).statusCode).toBe(200);
  });
});

describe('chats.moved hints', () => {
  it('fires for a move the host reports, once per tick, and not for a plain active chat', async () => {
    const a = await seeded();
    const moved: number[] = [];
    a.chatState.onSectionsMoved((rows) => void moved.push(rows.length));
    await seedChat(a, 'fresh');
    await a.chatState.settled();
    moved.length = 0;
    await Promise.all([
      seedChat(a, 'a1', { status: 'archived' }),
      seedChat(a, 'a2', { status: 'archived' }),
      seedChat(a, 'a2', { status: 'archived', name: 'renamed' }),
    ]);
    await a.chatState.settled();
    expect(moved).toEqual([2]);
  });
});
