// The account's read mark over REST and the wire (spec/05 § Chat status): one
// mark, set from the server's own newest message, carried on the chat's
// `chat.state` to every surface, and never regressed by a host's frame.

import { observe } from './helpers/observe.js';
import { afterEach, describe, expect, it } from 'vitest';
import { WireTestClient } from '@patch/wire/test-client';
import type { WireEvent } from '@patch/wire';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type State = Extract<WireEvent, { type: 'chat.state' }>;
const state = (chatId: string, extra: Partial<State> = {}): State => ({
  type: 'chat.state',
  permissionMode: 'auto',
  chatId,
  hostId: 'd1',
  folder: '/p',
  lastUpdated: 1,
  status: 'active',
  ...extra,
});

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-read-marks-routes-'));
  const user = generateUserKeypair(() => new Uint8Array(32).fill(31));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  const mint = async (surfaceId: string) => {
    registry.upsertSurface({ surfaceId, surfaceKind: 'web', label: surfaceId, issuedAt: 1 });
    return mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind: 'web',
      label: surfaceId,
    });
  };
  const hostLink = new InProcessHostLink();
  const built = await buildAll({ logger: false as never, registry, hostLink });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const clients: WireTestClient[] = [];
  const surface = async (id: string) => {
    const c = new WireTestClient({ url: `ws://127.0.0.1:${port}/ws`, auth: await mint(id) });
    const authed = c.waitFor('auth.ok');
    await c.connect();
    await authed;
    clients.push(c);
    return c;
  };
  const headers = { authorization: `Bearer ${await mint('rest')}` };
  cleanup.push(async () => {
    for (const c of clients) await c.close().catch(() => undefined);
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (url: string, payload: object) =>
    built.app.inject({ method: 'POST', url, headers, payload });
  const get = (url: string) => built.app.inject({ method: 'GET', url, headers });
  /** A chat the host announced with `lastMessageSeq`, as the host sends it. */
  const emit = async (chatId: string, lastMessageSeq: number) => {
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/p' } as WireEvent);
    await hostLink.emit(state(chatId, { lastMessageSeq }));
  };
  const announce = async (chatId: string, lastMessageSeq: number) => {
    await emit(chatId, lastMessageSeq);
  };
  return { built, hostLink, surface, post, get, announce, emit };
}

/** Run `act`, and return the first `chat.state` for the chat that satisfies `ok` from then on. */
async function afterAct(
  c: WireTestClient,
  chatId: string,
  ok: (s: State) => boolean,
  act: () => unknown,
): Promise<State> {
  const seen = c.waitFor('chat.state', (s) => s.chatId === chatId && ok(s));
  await act();
  return seen;
}

describe('read marks', () => {
  it('reads to the server’s newest message and tells every surface in the chat’s chat.state', async () => {
    const r = await rig();
    const web = await r.surface('web-1');
    const phone = await r.surface('phone-1');
    const announced = await afterAct(
      web,
      'c1',
      () => true,
      () => r.announce('c1', 9),
    );
    expect(announced.readSeq).toBe(-1);

    const onPhone = phone.waitFor('chat.state', (s) => s.chatId === 'c1' && s.readSeq === 9);
    const onWeb = afterAct(
      web,
      'c1',
      (s) => s.readSeq === 9,
      async () => {
        const res = await r.post('/api/chats/read', { target: { ids: ['c1'] } });
        expect(res.json()).toEqual({ done: 1, skipped: [] });
      },
    );
    expect((await onWeb).lastMessageSeq).toBe(9);
    expect((await onPhone).readSeq).toBe(9);
  });

  it('marks unread one below the newest message', async () => {
    const r = await rig();
    const web = await r.surface('web-1');
    await r.announce('c1', 4);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    const s = await afterAct(
      web,
      'c1',
      (x) => x.readSeq === 3,
      () => r.post('/api/chats/unread', { target: { ids: ['c1'] } }),
    );
    expect(s.readSeq).toBe(3);
  });

  it('carries the mark on every REST row, so a cold start is right', async () => {
    const r = await rig();
    await r.announce('c1', 4);
    await r.announce('c2', 2);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    expect(((await r.get('/api/chats/c1')).json() as { readSeq: number }).readSeq).toBe(4);
    const list = (await r.get('/api/chats')).json() as {
      chats: { chatId: string; readSeq: number }[];
    };
    expect(Object.fromEntries(list.chats.map((c) => [c.chatId, c.readSeq]))).toEqual({
      c1: 4,
      c2: -1,
    });
    const page = (
      await r.post('/api/chats/query', { query: { section: 'active' }, limit: 10 })
    ).json() as { chats: { readSeq: number }[] };
    expect(page.chats.map((c) => c.readSeq).sort()).toEqual([-1, 4]);
  });

  it('is not undone by a host’s chat.state, which never knows the mark', async () => {
    const r = await rig();
    const web = await r.surface('web-1');
    await r.announce('c1', 4);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });

    const renamed = await afterAct(
      web,
      'c1',
      (s) => s.name === 'renamed',
      () => r.hostLink.emit(state('c1', { lastMessageSeq: 4, name: 'renamed' })),
    );
    expect(renamed.readSeq).toBe(4);

    const forged = await afterAct(
      web,
      'c1',
      (s) => s.name === 'forged',
      () => r.hostLink.emit(state('c1', { lastMessageSeq: 4, name: 'forged', readSeq: -1 })),
    );
    expect(forged.readSeq).toBe(4);
  });

  it('a new agent message after a read is unread again', async () => {
    const r = await rig();
    const web = await r.surface('web-1');
    await r.announce('c1', 4);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    const s = await afterAct(
      web,
      'c1',
      (x) => x.lastMessageSeq === 6,
      () => r.hostLink.emit(state('c1', { lastMessageSeq: 6 })),
    );
    expect([s.lastMessageSeq, s.readSeq]).toEqual([6, 4]);
  });

  it('a notification for the chat marks it unread, and reading the chat reads its entries', async () => {
    const r = await rig();
    const web = await r.surface('web-1');
    await r.announce('c1', 4);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });

    const s = await afterAct(
      web,
      'c1',
      (x) => x.readSeq === 3,
      () => r.built.notificationLog.add({ chatId: 'c1', message: 'done', importance: 'normal' }),
    );
    expect(s.readSeq).toBe(3);
    expect(r.built.notificationLog.snapshot().unread).toBe(1);

    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    expect(r.built.notificationLog.snapshot().unread).toBe(0);
  });

  it('forgets the mark of a chat removed for good', async () => {
    const r = await rig();
    await r.announce('c1', 4);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    await observe(r.built.chatState, {
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'folder_not_found', message: 'no such folder' },
    });
    expect(r.built.readMarks.get('c1')).toBe(-1);
  });

  it('a notification for a chat with no message yet does nothing', async () => {
    const r = await rig();
    r.built.notificationLog.add({ chatId: 'ghost', message: 'x', importance: 'normal' });
    expect(r.built.readMarks.get('ghost')).toBe(-1);
  });

  it('a surface that was away catches up on a read from the account feed', async () => {
    const r = await rig();
    await r.announce('c1', 4);
    await r.announce('c2', 4);
    const before = await r.built.store.roster.feedPosition();
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    const late = await r.surface('late');
    const s = await afterAct(
      late,
      'c1',
      () => true,
      () => late.send({ type: 'feed.resume', after: before, follow: [] }),
    );
    expect(s.readSeq).toBe(4);
  });

  it('names a query target, refusing it when the total has changed', async () => {
    const r = await rig();
    await r.announce('c1', 4);
    await r.announce('c2', 2);
    const query = { section: 'active' as const };
    const stale = await r.post('/api/chats/read', { target: { query, expectedTotal: 5 } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'total_changed', total: 2 });
    const ok = await r.post('/api/chats/read', {
      target: { query, expectedTotal: 2, except: ['c2'] },
    });
    expect(ok.json()).toEqual({ done: 1, skipped: [] });
    expect(r.built.readMarks.get('c2')).toBe(-1);
  });

  it('reports an unknown chat, treats an already read chat as nothing to do, and refuses a bad body', async () => {
    const r = await rig();
    await r.announce('c1', 4);
    await r.post('/api/chats/read', { target: { ids: ['c1'] } });
    const again = await r.post('/api/chats/read', { target: { ids: ['c1', 'nope'] } });
    expect(again.json()).toEqual({
      done: 0,
      skipped: [{ chatId: 'nope', reason: 'unknown_chat' }],
    });
    expect((await r.post('/api/chats/read', { target: { ids: [] } })).statusCode).toBe(400);
    expect((await r.post('/api/chats/read', { ids: ['c1'] })).statusCode).toBe(400);
  });

  it('tells a change to a very large set as one feed reset, not a frame per chat', async () => {
    const r = await rig();
    const web = await r.surface('web-1');
    const ids = Array.from({ length: 300 }, (_, i) => `bulk${i}`);
    for (const id of ids) await r.emit(id, 2);
    const before = await r.built.store.roster.feedPosition();
    const reset = web.waitFor('feed.reset');
    await r.post('/api/chats/read', { target: { ids } });
    const { feedPos } = await reset;
    // A late write can land after the reset is sent on a loaded machine, so the
    // reset's position is between the start and the feed's end, not always the end.
    expect(feedPos).toBeGreaterThanOrEqual(before);
    expect(feedPos).toBeLessThanOrEqual(await r.built.store.roster.feedPosition());
  });
});
