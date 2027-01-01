// App items (spec/01 § App items): an app's key reaches only its own items, a
// post needs every part, a chat's activity is worked out by the server, and an
// app is told when something changed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { ChatSummary, WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { startOptions } from '../src/app-items/options.js';
import { endedOf, stateOf } from '../src/app-items/state.js';
import { AppItemStore, APP_ITEMS_FILE } from '../src/app-items/store.js';
import { AppUpdates } from '../src/app-items/updates.js';
import { admitsHost } from '../src/caller/authority.js';
import { ROUTES } from '../src/caller/routes.js';
import type { ModelRead } from '../src/model-catalogues.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const silent = pino({ level: 'silent' });
const POST = { about: 'The search button', happened: 'It is built.', needs: null };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-app-items-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const open = (): AppItemStore => new AppItemStore({ dir, now: () => 1000, logger: silent });

describe('AppItemStore', () => {
  it('keeps apps, items and posts across a restart, and never the key itself', () => {
    const a = open();
    const { app, key } = a.addApp({ name: 'To do' });
    a.tie(app.id, 't1', { chatId: 'c1', title: 'Bus game' });
    a.post('c1', POST);
    const b = open();
    expect(b.appOf(key)?.id).toBe(app.id);
    expect(b.item(app.id, 't1').posts).toHaveLength(1);
    expect(readFileSync(join(dir, APP_ITEMS_FILE), 'utf8')).not.toContain(key);
  });

  it('takes a post without an item only when the chat has one', () => {
    const s = open();
    const { app } = s.addApp({ name: 'Mail' });
    expect(() => s.post('c1', POST)).toThrow(/No app has tied/);
    const one = s.tie(app.id, 'm1', { chatId: 'c1', title: 'From Ann' });
    expect(s.post('c1', POST).item.id).toBe('m1');
    s.tie(app.id, 'm2', { chatId: 'c1', title: 'From Bo' });
    expect(() => s.post('c1', POST)).toThrow(/Say which `item`.*From Ann.*From Bo/);
    expect(s.post('c1', { ...POST, item: one.ref }).item.id).toBe('m1');
    expect(() => s.post('c1', { ...POST, item: 'nope' })).toThrow(/no item nope/);
    // another chat's item, by its own ref: a post that asks nobody goes no further than its chat
    const theirs = s.tie(app.id, 'm3', { chatId: 'c2', title: 'From Cy' });
    expect(() => s.post('c1', { ...POST, item: theirs.ref })).toThrow(/no item/);
    expect(s.item(app.id, 'm3').posts).toHaveLength(0);
  });

  it('lists the posts of a chat that still wait on the person', () => {
    let now = 1000;
    const s = new AppItemStore({ dir, now: () => now, logger: silent });
    const { app } = s.addApp({ name: 'To do' });
    const waiting = (lastUserActivity = 0) =>
      s.waitingPosts({ chatId: 'c1', lastUserActivity }).map((p) => p.needs);
    const one = s.tie(app.id, 't1', { chatId: 'c1', title: 'Bus game' });
    s.post('c1', { ...POST, needs: 'Approve it' });
    expect(waiting()).toEqual(['Approve it']);
    expect(waiting(2000)).toEqual([]);
    s.tie(app.id, 't2', { chatId: 'c1', title: 'Mail' });
    s.post('c1', { ...POST, item: one.ref, needs: 'Buy it' });
    expect(waiting(2000)).toEqual(['Buy it']);
    now = 3000;
    s.sent(s.item(app.id, 't1'), true);
    expect(waiting()).toEqual([]);
  });

  it('ties an item for a job by the name of the app', () => {
    const s = open();
    const { app } = s.addApp({ name: 'To do' });
    const tie = { chatId: 'c1', title: 'Bus game' };
    expect(s.tieFor('to do', 't1', tie)).toMatchObject({ appId: app.id, ...tie });
    s.post('c1', POST);
    expect(s.tieFor('To do', 't1', { ...tie, title: 'New name' }).posts).toHaveLength(1);
    expect(() => s.tieFor('Gone', 't1', tie)).toThrow(/no connected app named Gone/);
  });

  it('forgets how the last chat stood when it is tied to another', () => {
    const s = open();
    const { app } = s.addApp({ name: 'To do' });
    s.seen(s.tie(app.id, 't1', { chatId: 'c1', title: 'Bus game' }), 'done');
    expect(s.tie(app.id, 't1', { chatId: 'c1', title: 'New name' }).was).toBe('done');
    expect(s.tie(app.id, 't1', { chatId: 'c2', title: 'New name' }).was).toBeUndefined();
  });

  it('remembers when an item was tied to its chat, and starts again with another', () => {
    let now = 1;
    const s = new AppItemStore({ dir, now: () => now, logger: silent });
    const { app } = s.addApp({ name: 'To do' });
    const tie = (chatId: string) => s.tie(app.id, 't1', { chatId, title: 'Bus game' }).tiedAt;
    expect(tie('c1')).toBe(1);
    now = 2;
    expect(tie('c1')).toBe(1);
    expect(tie('c2')).toBe(2);
  });

  it('is quiet about the chat the app had started, while the item is tied to it', () => {
    const s = open();
    const { app } = s.addApp({ name: 'To do', startsChats: true });
    s.tieNew(app.id, 't1', { chatId: 'c1', title: 'Bus game' });
    s.tie(app.id, 't2', { chatId: 'c2', title: 'Mine' });
    expect([s.isQuiet('c1'), s.isQuiet('c2')]).toEqual([true, false]);
    s.tie(app.id, 't1', { chatId: 'c1', title: 'New name' });
    expect(s.isQuiet('c1')).toBe(true);
    s.tie(app.id, 't1', { chatId: 'c3', title: 'New name' });
    expect([s.isQuiet('c1'), s.isQuiet('c3')]).toEqual([false, false]);
  });

  it('refuses every call on a file it cannot read, and leaves the file', () => {
    writeFileSync(join(dir, APP_ITEMS_FILE), '{broken');
    const s = open();
    expect(() => s.apps()).toThrow(/could not be read/);
    expect(() => s.addApp({ name: 'x' })).toThrow(/could not be read/);
    expect(s.isQuiet('c1')).toBe(false);
    expect(readFileSync(join(dir, APP_ITEMS_FILE), 'utf8')).toBe('{broken');
  });
});

describe('stateOf', () => {
  const row = (state: string, more: object = {}): ChatSummary =>
    ({
      status: 'active',
      pendingWake: null,
      goalSet: null,
      backgroundTasks: 0,
      runningAgents: 0,
      decisions: [],
      lastUserActivity: 1,
      lastActivityAt: 100,
      chatStatus: { state, since: 1 },
      ...more,
    }) as unknown as ChatSummary;
  const wake = { pendingWake: { fireAt: 9 } };
  const plain = { ref: 'r', appId: 'a', id: 't', chatId: 'c1', title: 'T', posts: [] };
  const post = (needs: string | null) => ({ id: 'p', at: 50, about: 'a', happened: 'h', needs });
  const asked = { ...plain, posts: [post('Pick one')] };
  const at = { alone: true, now: 200, subscriptions: [] };
  const sub = (createdAt: number) => ({
    id: 's',
    chatId: 'c1',
    address: 'a1',
    filter: null,
    line: 'A reply',
    createdAt,
  });

  it.each([
    ['running', row('running'), 'active'],
    ['stopped', row('idle'), 'done'],
    ['asleep until a wake', row('idle', wake), 'active'],
    ['asleep on a watch', row('idle', { backgroundTasks: 1 }), 'active'],
    ['stopped on a permission, with a wake set', row('waiting_for_user', wake), 'pending'],
    ['a decision card is open', row('idle', { decisions: [{}] }), 'pending'],
    ['archived', row('idle', { ...wake, status: 'archived' }), 'done'],
    [
      'paused until a time',
      row('paused', { chatStatus: { state: 'paused', limit: { resumeAt: 5 } } }),
      'active',
    ],
    ['paused until the person acts', row('paused'), 'done'],
    ['gone', undefined, 'done'],
  ])('%s', (_name, chat, state) => expect(stateOf(plain, chat, at)).toBe(state));

  it('reads a chat last written before decision cards and wakes were kept', () => {
    const old = { status: 'active', lastActivityAt: 100, chatStatus: { state: 'idle', since: 1 } };
    expect(stateOf(plain, old as unknown as ChatSummary, at)).toBe('done');
    expect(stateOf(asked, old as unknown as ChatSummary, at)).toBe('pending');
  });

  it('is active while its chat is being started', () => {
    expect(stateOf({ ...plain, start: { sent: false } }, undefined, at)).toBe('active');
    expect(stateOf({ ...plain, start: { sent: true } }, undefined, at)).toBe('done');
  });

  it('work cut off by its computer going offline is not done, and what had ended still is', () => {
    const away = row('host_offline', wake);
    expect(stateOf({ ...plain, was: 'active' }, away, at)).toBe('offline');
    expect(stateOf({ ...plain, was: 'pending' }, away, at)).toBe('offline');
    expect(stateOf(plain, away, at)).toBe('offline');
    expect(stateOf({ ...plain, was: 'done' }, away, at)).toBe('done');
    expect(stateOf({ ...asked, was: 'pending' }, away, at)).toBe('pending');
    expect(stateOf({ ...plain, was: 'active' }, { ...away, status: 'archived' }, at)).toBe('done');
  });

  it('a restart leaves an item as it was', () => {
    const back = row('host_restarting');
    expect(stateOf({ ...plain, was: 'done' }, back, at)).toBe('done');
    expect(stateOf({ ...plain, was: 'active' }, back, at)).toBe('active');
    expect(stateOf({ ...asked, was: 'pending' }, back, at)).toBe('pending');
  });

  it('a question stands over a working or sleeping agent, until it is answered', () => {
    expect(stateOf(asked, row('running'), at)).toBe('pending');
    expect(stateOf(asked, row('idle', wake), at)).toBe('pending');
    expect(stateOf({ ...asked, answeredAt: 60 }, row('running'), at)).toBe('active');
    expect(stateOf({ ...asked, posts: [post('x'), post(null)] }, row('idle'), at)).toBe('done');
  });

  it('writing in the chat answers its only item, and none of several', () => {
    const wrote = row('running', { lastUserActivity: 60 });
    expect(stateOf(asked, wrote, at)).toBe('active');
    expect(stateOf(asked, wrote, { ...at, alone: false })).toBe('pending');
  });

  it('is active while its chat waits for a message, through a result, but not for one it waited for already', () => {
    const tied = { ...plain, tiedAt: 100, posts: [post(null)] };
    const waitsSince = (...times: number[]) =>
      stateOf(tied, row('idle'), { ...at, subscriptions: times.map(sub) });
    expect(waitsSince(150)).toBe('active');
    expect(waitsSince(50)).toBe('done');
    expect(waitsSince(50, 150)).toBe('active');
    expect(stateOf(plain, row('idle'), { ...at, subscriptions: [sub(50)] })).toBe('active');
    expect(stateOf(asked, row('idle'), { ...at, subscriptions: [sub(150)] })).toBe('pending');
  });

  it('a message just sent is work before the chat shows it, for a minute', () => {
    const sent = { ...asked, sentAt: 150, answeredAt: 150 };
    expect(stateOf(sent, row('idle'), at)).toBe('active');
    expect(stateOf(sent, row('failed'), at)).toBe('active');
    expect(stateOf(sent, row('idle'), { ...at, now: 150 + 60_000 })).toBe('done');
  });

  it('says how work that is done ended', () => {
    const failed = row('failed', { chatStatus: { state: 'failed', message: 'No credit' } });
    const told = { ...plain, posts: [post(null)] };
    expect(endedOf(told, row('idle'))).toEqual({ how: 'finished' });
    expect(endedOf(told, failed)).toEqual({ how: 'failed', reason: 'No credit' });
    expect(endedOf(asked, row('idle'))).toEqual({ how: 'stopped' });
    expect(endedOf(plain, undefined)).toEqual({ how: 'stopped' });
  });
});

describe('startOptions', () => {
  it('offers every host with its folders, and each model once', async () => {
    const opus = { id: 'opus', label: 'Opus', backend: 'claude' };
    const gpt = { id: 'gpt', label: 'GPT', backend: 'codex' };
    const lists: Record<string, ModelRead> = {
      home: { hostId: 'home', models: [opus], errors: [] },
      work: { hostId: 'work', models: [opus, gpt], errors: [] },
      new: 'unanswered',
    };
    const options = await startOptions({
      registry: { listedHostIds: () => Object.keys(lists), hostLabel: (id) => `The ${id} one` },
      hostLink: { isOnline: (id) => id === 'home' },
      folders: {
        forHost: (hostId) =>
          hostId === 'home' ? { hostId, roots: ['/a'], recent: ['/a', '/b'] } : null,
      },
      modelCatalogues: { read: async (id) => lists[id]! },
    });
    expect(options).toEqual({
      hosts: [
        { id: 'home', name: 'The home one', online: true, folders: ['/a', '/b'] },
        { id: 'work', name: 'The work one', online: false, folders: [] },
        { id: 'new', name: 'The new one', online: false, folders: [] },
      ],
      models: [
        { id: 'opus', name: 'Opus' },
        { id: 'gpt', name: 'GPT' },
      ],
    });
  });
});

describe('AppUpdates', () => {
  it('tells the app what changed, and tries again when it does not answer', async () => {
    const store = open();
    const { app } = store.addApp({ name: 'To do', updateUrl: 'https://todo.example/patch' });
    store.tie(app.id, 't1', { chatId: 'c1', title: 'Bus game' });
    const bodies: unknown[] = [];
    let ok = false;
    const rows: ChatSummary[] = [];
    const updates = new AppUpdates({
      store,
      logger: silent,
      now: () => 1000,
      lookMs: 5,
      retryMs: [5, 5],
      subscriptions: { ofChat: () => [] },
      roster: {
        get: async () => undefined,
        feedPosition: async () => 0,
        changedSince: async (after: number) => rows.filter((r) => r.feedPos! > after),
      },
      fetch: (async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return new Response(null, { status: ok ? 204 : 500 });
      }) as typeof fetch,
    });
    updates.start();
    await vi.waitFor(() => expect(updates.errorOf(app.id)).toBe('answered 500'));
    ok = true;
    updates.changed(app.id, 't1');
    await vi.waitFor(() => expect(updates.errorOf(app.id)).toBeUndefined());
    expect(bodies[0]).toEqual({ type: 'items.changed', items: ['t1'] });
    const told = bodies.length;
    const look = (feedPos: number, state: string) =>
      rows.push({
        chatId: 'c1',
        status: 'active',
        decisions: [],
        feedPos,
        chatStatus: { state },
      } as never);
    look(1, 'running');
    await vi.waitFor(() => expect(bodies.length).toBe(told + 1));
    look(2, 'idle');
    await vi.waitFor(() => expect(bodies.length).toBe(told + 2));
    // Work that began and ended between two looks is told of too.
    updates.changed(app.id, 't1');
    await vi.waitFor(() => expect(bodies.length).toBe(told + 3));
    look(3, 'idle');
    await vi.waitFor(() => expect(bodies.length).toBe(told + 4));
    updates.stop();
  });
});

describe('app item routes', () => {
  async function rig() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hostLink = new InProcessHostLink();
    const sent: WireEvent[] = [];
    const send = hostLink.send.bind(hostLink);
    hostLink.send = (id, event) => {
      sent.push(event);
      return send(id, event);
    };
    const { app } = await buildAll({ logger: false, registry, hostLink });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    const signIn = async (surfaceKind: 'web' | 'terminal'): Promise<string> => {
      const surface = { surfaceId: `srf-${surfaceKind}`, surfaceKind, label: 'test' };
      registry.upsertSurface({ ...surface, issuedAt: 1 });
      return mintSurfaceCredential({ userPrivateKey: user.privateKey, ...surface });
    };
    const call = async (as: string | null, method: string, url: string, payload?: object) => {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: as === null ? {} : { authorization: `Bearer ${as}` },
        ...(payload ? { payload } : {}),
      });
      return { status: res.statusCode, body: res.json() };
    };
    return { app, hostLink, call, sent, signIn };
  }

  it('an app reaches its own items and nothing else', async () => {
    const { app, call, sent, signIn } = await rig();
    try {
      const person = await signIn('web');
      const mail = (await call(person, 'POST', '/api/apps', { name: 'Mail' })).body.key;
      const todo = (await call(person, 'POST', '/api/apps', { name: 'To do', sendsAsUser: true }))
        .body.key;
      const tie = { chatId: 'c1', title: 'Bus game' };
      expect((await call(null, 'PUT', '/api/app/items/t1', tie)).status).toBe(401);
      expect((await call(person, 'PUT', '/api/app/items/t1', tie)).status).toBe(401);
      expect((await call(todo, 'PUT', '/api/app/items/t1', tie)).body).toMatchObject({
        id: 't1',
        state: 'done',
        posts: [],
      });
      expect((await call(mail, 'GET', '/api/app/items/t1')).status).toBe(404);
      expect((await call(mail, 'GET', '/api/app/items')).body.items).toEqual([]);
      expect((await call(todo, 'GET', '/api/chats/c1')).status).toBe(401);
      expect(
        (await call(todo, 'PUT', '/api/app/items/t2', { ...tie, chatId: 'nope' })).status,
      ).toBe(404);

      await call(mail, 'PUT', '/api/app/items/m1', tie);
      const asUser = { message: 'Approve', byUser: true };
      expect((await call(mail, 'POST', '/api/app/items/m1/messages', asUser)).status).toBe(403);
      expect(sent.filter((e) => e.type === 'chat.input')).toEqual([]);
      await call(mail, 'DELETE', '/api/app/items/m1');

      const say = (body: object) => call(todo, 'POST', '/api/app/items/t1/messages', body);
      expect((await say({ message: 'Approve', byUser: true, id: 'a1' })).status).toBe(200);
      expect((await say({ message: 'A new comment' })).status).toBe(200);
      const inputs = sent.filter((e) => e.type === 'chat.input');
      expect(inputs[0]!.message).toMatch(/^About "Bus game" in To do \(item \w+\):\n\nApprove\n/);
      expect(inputs[0]).not.toHaveProperty('origin');
      expect(inputs[1]).toMatchObject({ origin: 'machine' });

      const post = (body: object) => call(person, 'POST', '/api/app-items/post', body);
      const { happened: _, ...partial } = POST;
      expect((await post({ chatId: 'c1', ...partial })).body.error).toMatch(/happened/);
      expect((await post({ chatId: 'c1', ...POST })).status).toBe(200);
      expect((await call(todo, 'GET', '/api/app/items/t1')).body.posts).toMatchObject([POST]);

      expect((await call(todo, 'GET', '/api/app/items/t1')).body.ended).toEqual(null);

      const start = { title: 'x', message: 'y', host: 'd1', folder: '/' };
      expect((await call(todo, 'POST', '/api/app/items/t9/start', start)).status).toBe(403);
      expect((await call(todo, 'POST', '/api/app/items/t1/stop')).status).toBe(403);
      expect((await call(todo, 'GET', '/api/app/options')).status).toBe(403);

      const { apps } = (await call(person, 'GET', '/api/apps')).body;
      expect(JSON.stringify(apps)).not.toContain(todo);
      const { id } = apps.find((a: { name: string }) => a.name === 'To do');
      expect((await call(person, 'DELETE', `/api/apps/${id}`)).status).toBe(200);
      expect((await call(todo, 'GET', '/api/app/items')).status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('gives the last thing the agent said, alone and in the list, until the chat is gone', async () => {
    const { app, hostLink, call, signIn } = await rig();
    try {
      const person = await signIn('web');
      const { key } = (await call(person, 'POST', '/api/apps', { name: 'To do' })).body;
      await call(key, 'PUT', '/api/app/items/t1', { chatId: 'c1', title: 'Bus game' });
      const last = async () => {
        const one = (await call(key, 'GET', '/api/app/items/t1')).body.lastMessage;
        expect((await call(key, 'GET', '/api/app/items')).body.items[0].lastMessage).toEqual(one);
        return one;
      };
      let seq = 0;
      const say = (role: 'user' | 'assistant' | 'system', content: string) =>
        hostLink.emit(
          {
            type: 'chat.message',
            chatId: 'c1',
            role,
            content,
            seq: ++seq,
            createdAt: 1000 + seq,
          } as WireEvent,
          'd1',
        );
      expect(await last()).toBeNull();
      await say('assistant', '**Blocked**: which branch?');
      await say('system', 'Stopped');
      await say('user', 'Wait');
      expect(await last()).toEqual({ text: '**Blocked**: which branch?', at: 1001 });
      await say('assistant', '🚌'.repeat(4000));
      expect((await last()).text).toBe('🚌'.repeat(4000));
      await say('assistant', 'x'.repeat(4001));
      expect((await last()).text).toBe(`${'x'.repeat(4000)}…`);
      await hostLink.emit(
        { type: 'chat.state', chatId: 'c1', status: 'deleted' } as WireEvent,
        'd1',
      );
      expect(await last()).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('takes the answers to a post one at a time, and tells the agent once, with all of them', async () => {
    const { app, call, sent, signIn } = await rig();
    try {
      const person = await signIn('web');
      const connect = async (body: object) =>
        (await call(person, 'POST', '/api/apps', body)).body.key;
      const key = await connect({ name: 'To do', sendsAsUser: true });
      const mute = await connect({ name: 'Mail' });
      await call(key, 'PUT', '/api/app/items/t1', { chatId: 'c1', title: 'Shed' });
      const post = (decisions: object[]) =>
        call(person, 'POST', '/api/app-items/post', {
          chatId: 'c1',
          about: 'The shed',
          happened: 'Two things are open.',
          context: 'Oak lasts longer.',
          decisions,
        });
      expect((await post([{ question: 'Wood?', options: ['Oak'] }])).status).toBe(400);
      const wood = { question: 'Wood?', options: ['Oak', 'Pine'] };
      expect((await post([wood, { question: 'Name?' }])).status).toBe(200);
      const read = (await call(key, 'GET', '/api/app/items/t1')).body;
      expect(read).toMatchObject({
        state: 'pending',
        ended: null,
        posts: [
          {
            context: 'Oak lasts longer.',
            needs: 'Wood?\nName?',
            decisions: [{ id: 'd1', ...wood }, { id: 'd2' }],
          },
        ],
      });

      const postId = read.posts[0].id;
      const answer = (id: string, answers: object[], as = key) =>
        call(as, 'POST', '/api/app/items/t1/answers', { postId, id, answers });
      const inputs = () => sent.filter((e) => e.type === 'chat.input');
      const oak = { decisionId: 'd1', option: 'Oak' };
      expect((await answer('a1', [oak], mute)).status).toBe(403);
      expect((await answer('a1', [{ decisionId: 'd1' }])).status).toBe(400);
      expect((await answer('a1', [{ ...oak, option: 'Elm' }])).status).toBe(400);
      expect((await answer('a1', [oak, { decisionId: 'd9', text: 'x' }])).status).toBe(404);

      const first = await answer('a1', [oak]);
      expect(first.body).toMatchObject({ state: 'pending' });
      expect(first.body.posts[0].decisions[0].answer).toEqual({ id: 'a1', option: 'Oak' });
      expect((await answer('a1', [oak])).status).toBe(200);
      expect((await answer('a2', [oak])).status).toBe(409);
      expect(inputs()).toEqual([]);

      const last = [{ decisionId: 'd2', text: 'Oakley' }];
      expect((await answer('a3', last)).body.state).toBe('active');
      expect((await answer('a3', last)).status).toBe(200);
      expect(inputs()).toHaveLength(1);
      expect(inputs()[0]!.message).toContain('Wood?\nOak\n\nName?\nOakley');
      expect(inputs()[0]).not.toHaveProperty('origin');
    } finally {
      await app.close();
    }
  });

  it('a CLI sign-in connects no app by itself, and a host relays a post', async () => {
    const { app, call, signIn } = await rig();
    try {
      const cli = await signIn('terminal');
      expect((await call(cli, 'POST', '/api/apps', { name: 'x' })).status).toBe(403);
      expect(admitsHost(ROUTES['POST /api/app-items/post'])).toBe(true);
    } finally {
      await app.close();
    }
  });
});

describe('app item routes, an unexpected failure', () => {
  it('logs the Error itself, so a filed report carries its message and stack', async () => {
    const { default: Fastify } = await import('fastify');
    const { registerAppItemRoutes } = await import('../src/app-items/routes.js');
    const logged: unknown[][] = [];
    const logger = { error: (...a: unknown[]) => logged.push(a) } as unknown as pino.Logger;
    const store = {
      appOf: () => {
        throw new Error('disk exploded');
      },
    } as unknown as AppItemStore;
    const app = Fastify();
    registerAppItemRoutes(app, {
      logger,
      store,
      updates: {} as AppUpdates,
      registry: {} as Registry,
      roster: { get: async () => undefined },
      records: { lastReply: async () => undefined },
      subscriptions: { ofChat: () => [] },
      chats: {} as never,
      options: async () => ({ hosts: [], models: [] }),
      publicUrl: () => '',
      now: () => 0,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/app/items',
      headers: { authorization: 'Bearer k' },
    });
    expect(res.statusCode).toBe(500);
    const [fields, msg] = logged[0] as [{ err: unknown }, string];
    expect(msg).toBe('app items');
    expect(fields.err).toBeInstanceOf(Error);
    expect((fields.err as Error).message).toBe('disk exploded');
    await app.close();
  });
});
