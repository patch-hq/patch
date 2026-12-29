// Who a control-socket call is from (spec/02 § Control IPC). The caller comes
// from the bearer alone: a chat's token names that chat, `local.key` the host
// user's own CLI, and nothing in a request can name a different one.

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { FastifyInstance } from 'fastify';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { HOST_CALLER_ID } from '@patch/wire';
import { callerFromBearer, chatToken } from '../src/control/caller.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testChatToken, testControlDeps } from './helpers/controlDeps.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'local-secret';
const HOST = { authorization: `Bearer ${LOCAL_KEY}` };

describe('callerFromBearer', () => {
  const secret = Buffer.alloc(32, 3);
  const keys = {
    localKey: LOCAL_KEY,
    chatTokenFor: (id: string, restricted: boolean) => chatToken(secret, id, 0, restricted),
  };

  it('reads the local key as the host and a chat token as its chat', () => {
    expect(callerFromBearer(LOCAL_KEY, keys)).toEqual({ kind: 'host' });
    expect(callerFromBearer(chatToken(secret, 'chat-1'), keys)).toEqual({
      kind: 'chat',
      chatId: 'chat-1',
    });
    // A special thread's id and a job chat's id carry characters a ULID does not.
    for (const id of ['thread_manager', 'jobchat-j_1-a.b']) {
      expect(callerFromBearer(chatToken(secret, id), keys)).toEqual({ kind: 'chat', chatId: id });
    }
  });

  it('proves that a restricted turn started it, with a token of its own', () => {
    const restricted = chatToken(secret, 'chat-1', 0, true);
    expect(restricted).not.toBe(chatToken(secret, 'chat-1'));
    expect(callerFromBearer(restricted, keys)).toEqual({
      kind: 'chat',
      chatId: 'chat-1',
      restricted: true,
    });
  });

  it('proves nothing with a wrong key, another secret, or a token moved to another chat', () => {
    const token = chatToken(secret, 'chat-1');
    const mac = token.slice(token.lastIndexOf('.') + 1);
    for (const bearer of [
      '',
      'not-the-key',
      chatToken(Buffer.alloc(32, 4), 'chat-1'),
      `chat.chat-2.${mac}`,
      `chat.chat-1.${mac.slice(0, -2)}`,
      'chat.chat-1.',
      'chat..',
      'chat.',
    ]) {
      expect(callerFromBearer(bearer, keys)).toBeUndefined();
    }
  });
});

describe('a chat token’s life', () => {
  it.each(['archive', 'delete'] as const)(
    'ends with an %s: a leaked token is refused then and after the chat comes back',
    async (end) => {
      const daemon = new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-token-'))),
        sdkBackend: withSessions(createMockSdkBackend()),
        ...withAvailability(fakeAccountService()),
        emit: () => undefined,
        logger: pino({ level: 'silent' }),
        chatToken: testChatToken,
      });
      const app = await buildControl(
        testControlDeps({
          daemon,
          jobs: new MemoryJobsStore(),
          chatTokenFor: (id, restricted) => daemon.chatTokenFor(id, restricted),
        }),
      );
      const status = async (token: string) =>
        (
          await app.inject({
            method: 'GET',
            url: '/internal/jobs',
            headers: { authorization: `Bearer ${token}` },
          })
        ).statusCode;
      const move = (gone: boolean) =>
        end === 'archive'
          ? daemon.lifecycle.setArchived(chatId, gone)
          : daemon.lifecycle.setDeleted(chatId, gone);
      const chatId = await daemon.spawner.spawn({
        folder: realpathSync(mkdtempSync(join(tmpdir(), 'patch-token-folder-'))),
      });
      try {
        const leaked = daemon.chatTokenFor(chatId, false)!;
        expect(await status(leaked)).toBe(200);
        await move(true);
        expect(await status(leaked)).toBe(401);
        await move(false);
        expect(await status(leaked)).toBe(401);
        expect(await status(daemon.chatTokenFor(chatId, false)!)).toBe(200);
        expect(await status(testChatToken('gone'))).toBe(401);
      } finally {
        await app.close();
        daemon.shutdown();
      }
    },
  );
});

describe('the control socket', () => {
  let app: FastifyInstance | undefined;
  let daemon: Daemon | undefined;
  afterEach(async () => {
    await app?.close();
    daemon?.shutdown();
  });

  /** A host with two chats, `a` and `b`, and a record of which chat each downstream was called for. */
  async function setup() {
    const home = mkdtempSync(join(tmpdir(), 'patch-caller-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-caller-folder-')));
    let id = 0;
    daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(createMockSdkBackend()),
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
      generateChatId: () => `chat-${++id}`,
    });
    const a = await daemon.spawner.spawn({ folder });
    const b = await daemon.spawner.spawn({ folder });
    const seen: Record<string, string> = {};
    const jobs = new MemoryJobsStore();
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        searchAccountChats: async (chatId) => {
          seen['search'] = chatId;
          return { results: [], truncated: false, chatsWithoutLog: 0 };
        },
        spawnViaServer: async (req) => {
          seen['spawn'] = req.sourceChatId;
          return { chatId: 'spawned' };
        },
        webhooks: {
          call: async (_op, chatId) => {
            seen['webhooks'] = chatId;
            return {};
          },
        },
        serverApi: async (call) => {
          seen['serverApi'] = call.path;
          return { status: 200, body: {} };
        },
        meetingAgentEdit: (chatId) => {
          seen['meeting'] = chatId;
          return 'changed';
        },
      }),
    );
    return { app, daemon, a, b, seen, jobs, folder };
  }

  // One route of each route file, called by chat A with chat B's id in the field that used to
  // say who was calling. The bodies are strict, so the stale field is refused outright.
  const NAMING_ANOTHER_CHAT: Array<
    [file: string, method: 'GET' | 'POST', url: string, body?: object]
  > = [
    ['crossChat', 'POST', '/internal/send-to', { chatId: 'x', message: 'm', callerChatId: 'B' }],
    ['crossChatReads', 'GET', '/internal/search-chats?query=q&callerChatId=B'],
    ['spawn', 'POST', '/internal/spawn', { folder: '/tmp', callerChatId: 'B' }],
    ['background', 'POST', '/internal/wake', { chatId: 'B', message: 'm', in: '10m' }],
    ['delegates', 'POST', '/internal/delegate', { chatId: 'B', prompt: 'p' }],
    ['goals', 'POST', '/internal/goal', { chatId: 'B', goals: [{ text: 'g' }] }],
    ['browser', 'POST', '/internal/browser/open', { chatId: 'B', url: 'https://example.com' }],
    ['screen', 'POST', '/internal/screen/type', { chatId: 'B', text: 't' }],
    ['jobs', 'POST', '/internal/webhook-watch', { chatId: 'B' }],
    ['webhooks', 'POST', '/internal/webhooks/list', { chatId: 'B' }],
    ['artifacts', 'POST', '/internal/artifact-list', { callerChatId: 'B' }],
    ['voice', 'POST', '/internal/notify', { channel: 'push', message: 'm', callerChatId: 'B' }],
    ['decisions', 'POST', '/internal/decisions', { callerChatId: 'B' }],
  ];

  it.each(NAMING_ANOTHER_CHAT)(
    '%s: chat A cannot name chat B as the caller',
    async (_file, method, url, body) => {
      const t = await setup();
      const forB = (v: unknown): unknown =>
        JSON.parse(JSON.stringify(v).replaceAll('"B"', `"${t.b}"`));
      const res = await t.app.inject({
        method,
        url: url.replace('callerChatId=B', `callerChatId=${t.b}`),
        headers: chatAuth(t.a),
        ...(body ? { payload: forB(body) as object } : {}),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_input');
      expect(t.seen).toEqual({});
      expect(t.daemon.wake.peek(t.b)).toBeNull();
      expect(t.daemon.stateEvent.build(t.b)?.goalSet ?? null).toBeNull();
      expect(await t.jobs.list()).toEqual([]);
    },
  );

  it('acts for the chat the token names, on every kind of route', async () => {
    const t = await setup();
    const as = (chatId: string, method: 'GET' | 'POST', url: string, payload?: object) =>
      t.app.inject({ method, url, headers: chatAuth(chatId), ...(payload ? { payload } : {}) });

    expect((await as(t.a, 'POST', '/internal/wake', { message: 'm', in: '10m' })).statusCode).toBe(
      200,
    );
    expect(t.daemon.wake.peek(t.a)?.message).toBe('m');
    expect(t.daemon.wake.peek(t.b)).toBeNull();
    // B reads and cancels only its own, which is none.
    expect((await as(t.b, 'POST', '/internal/wake/status')).json().pending).toBeNull();
    expect((await as(t.b, 'POST', '/internal/wake/cancel')).json().cancelled).toBe(false);
    expect(t.daemon.wake.peek(t.a)).not.toBeNull();

    await as(t.a, 'POST', '/internal/goal', { goals: [{ text: 'ship it' }] });
    expect((await as(t.a, 'GET', '/internal/goal')).json().goalSet).not.toBeNull();
    expect((await as(t.b, 'GET', `/internal/goal?chatId=${t.a}`)).json().goalSet).toBeNull();

    const watch = (await as(t.a, 'POST', '/internal/webhook-watch', {})).json() as { id: string };
    expect((await t.jobs.get(watch.id))?.ownerChatId).toBe(t.a);
    expect(
      (await as(t.b, 'POST', '/internal/webhook-watch/cancel', { id: watch.id })).statusCode,
    ).toBe(404);

    await as(t.a, 'GET', '/internal/search-chats?query=q');
    await as(t.a, 'POST', '/internal/spawn', { folder: t.folder });
    await as(t.a, 'POST', '/internal/webhooks/list', {});
    await as(t.a, 'POST', '/internal/artifact-list', {});
    // This body is not strict, so a stale caller field is ignored rather than refused.
    await as(t.a, 'POST', '/internal/meeting-notes', {
      callerChatId: t.b,
      edit: { op: 'add_point', title: 'x' },
    });
    expect(t.seen).toMatchObject({
      search: t.a,
      spawn: t.a,
      webhooks: t.a,
      serverApi: `/api/chats/${t.a}/artifacts?saved=true`,
      meeting: t.a,
    });
  });

  it('refuses a token that is tampered with or was derived from another secret', async () => {
    const t = await setup();
    const good = testChatToken(t.a);
    for (const bearer of [
      `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`,
      good.replace(`chat.${t.a}.`, `chat.${t.b}.`),
      chatToken(Buffer.alloc(32, 9), t.a),
    ]) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/internal/wake/status',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'bad key' });
    }
  });

  it('takes local.key as the host: its own routes answer, and a route that acts on the calling chat refuses it', async () => {
    const t = await setup();
    expect(
      (await t.app.inject({ method: 'GET', url: '/internal/jobs', headers: HOST })).statusCode,
    ).toBe(200);
    const spawned = await t.app.inject({
      method: 'POST',
      url: '/internal/spawn',
      headers: HOST,
      payload: { folder: t.folder },
    });
    expect(spawned.statusCode).toBe(200);
    expect(t.seen['spawn']).toBe(HOST_CALLER_ID);

    for (const [method, url, payload] of [
      ['POST', '/internal/wake', { message: 'm', in: '10m' }],
      ['GET', '/internal/goal', undefined],
      ['POST', '/internal/send-to', { chatId: t.a, message: 'm' }],
      ['POST', '/internal/notify', { channel: 'push', message: 'm' }],
    ] as const) {
      const res = await t.app.inject({
        method,
        url,
        headers: HOST,
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('chat_only');
    }
    expect(t.daemon.wake.peek(t.a)).toBeNull();
  });
});
