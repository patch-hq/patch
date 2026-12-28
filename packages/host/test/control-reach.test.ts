// What a chat's token reaches on the control socket's own routes, the ones the server's reach
// gate never sees (spec/03 § Cross-chat tools), which of them hand a chat not here to that gate,
// and what a chat starts through them.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { FastifyInstance } from 'fastify';
import { agentsControlChatsOff } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'local-secret';
const HOST = { authorization: `Bearer ${LOCAL_KEY}` };

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
});

/** A host where `me` was started by `parent` and started `child`, beside a `stranger` in another folder. */
async function setup(agentsControlChats = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-reach-')));
  const folder = join(root, 'own');
  const beneath = join(folder, 'pkg');
  const outside = join(root, 'other');
  for (const dir of [beneath, outside]) mkdirSync(dir, { recursive: true });
  let id = 0;
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-reach-home-'))),
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    generateChatId: () => `chat-${++id}`,
    agentsControlChats: () => agentsControlChats,
  });
  daemon = d;
  const parent = await d.spawner.spawn({ folder, permissionMode: 'default' });
  const me = await d.spawner.spawn({
    folder,
    permissionMode: 'acceptEdits',
    spawnedByChatId: parent,
  });
  const child = await d.spawner.spawn({ folder, permissionMode: 'plan', spawnedByChatId: me });
  const stranger = await d.spawner.spawn({ folder: outside, permissionMode: 'default' });
  const archived: string[] = [];
  const askedAs: string[] = [];
  const snoozed: Array<{ sourceChatId: string; targetChatId: string }> = [];
  const pulled: string[] = [];
  const a = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      deviceLogs: {
        pull: async (device) => {
          pulled.push(device);
          return { device, path: '/logs/x', lines: 1 };
        },
      },
      daemon: d,
      serverApi: async (call) => {
        archived.push(call.path);
        askedAs.push(call.chatId ?? 'host');
        return { status: 200, body: {} };
      },
      snoozeViaServer: async (req) => void snoozed.push(req),
      serverLink: {
        diagnostics: () => ({ online: true, bufferSize: 0, bufferMaxPerChat: 0 }),
        dropLink: () => false,
        floodBuffer: () => 0,
      },
      endOpenCall: async () => false,
    }),
  );
  app = a;
  const call = (
    headers: Record<string, string>,
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
  ) => a.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  return {
    daemon: d,
    parent,
    me,
    child,
    stranger,
    folder,
    beneath,
    outside,
    archived,
    askedAs,
    snoozed,
    pulled,
    call,
  };
}

/** The chat commands this host runs itself for a chat that is here, and sends to the server's gate for one that is not. */
const HERE_OR_THROUGH_THE_SERVER: Array<[method: 'POST', url: string, body?: object]> = [
  ['POST', '/chats/T/resume-now'],
  ['POST', '/chats/T/continue-turn'],
  ['POST', '/chats/T/model', { model: 'claude-x' }],
  ['POST', '/chats/T/disable', { disabled: true }],
];

/** Every route this host serves for a named chat without asking the server's gate. */
const NAMING_A_CHAT: Array<[method: 'GET' | 'POST', url: string, body?: object]> = [
  ...HERE_OR_THROUGH_THE_SERVER,
  ['GET', '/internal/files/T'],
  ['GET', '/internal/diag/resume/T'],
  ['POST', '/internal/call', { chatId: 'T' }],
  ['POST', '/internal/end_call', { chatId: 'T' }],
  ['POST', '/internal/play_call_audio', { chatId: 'T', source: '/no/such/clip.wav' }],
  ['POST', '/internal/switch_call', { chatId: 'T', chat: 'x' }],
];

const naming = (target: string, url: string, body?: object) => ({
  url: url.replace('/T', `/${target}`),
  body: body && (JSON.parse(JSON.stringify(body).replace('"T"', `"${target}"`)) as object),
});

describe('a route that names a chat', () => {
  it.each(NAMING_A_CHAT)(
    '%s %s refuses a chat outside the caller’s lineage',
    async (method, url, body) => {
      const t = await setup();
      const elsewhere = HERE_OR_THROUGH_THE_SERVER.some(([, u]) => u === url);
      for (const target of elsewhere ? [t.stranger] : [t.stranger, 'no-such-chat']) {
        const asked = naming(target, url, body);
        const res = await t.call(chatAuth(t.me), method, asked.url, asked.body);
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toBe('agents_control_chats_off');
        expect(res.json().message).toContain(agentsControlChatsOff(''));
      }
      expect(t.archived).toEqual([]);
      expect(t.daemon.chatState.require(t.stranger)).toMatchObject({
        status: 'active',
        snoozedUntil: null,
      });
    },
  );

  it.each(NAMING_A_CHAT)(
    '%s %s lets the caller through to its lineage, the switch on, or a person',
    async (method, url, body) => {
      const off = await setup();
      for (const target of [off.me, off.parent, off.child]) {
        const asked = naming(target, url, body);
        const res = await off.call(chatAuth(off.me), method, asked.url, asked.body);
        expect(res.json().error).not.toBe('agents_control_chats_off');
      }
      const asked = naming(off.stranger, url, body);
      const person = await off.call(HOST, method, asked.url, asked.body);
      expect(person.json().error).not.toBe('agents_control_chats_off');
      await app?.close();
      daemon?.shutdown();

      const on = await setup(true);
      const allowed = naming(on.stranger, url, body);
      const res = await on.call(chatAuth(on.me), method, allowed.url, allowed.body);
      expect(res.json().error).not.toBe('agents_control_chats_off');
    },
  );

  it.each(HERE_OR_THROUGH_THE_SERVER)(
    '%s %s on a chat not here asks the server, naming the chat that asks',
    async (method, url, body) => {
      const t = await setup();
      const asked = naming('elsewhere', url, body);
      const res = await t.call(chatAuth(t.me), method, asked.url, asked.body);
      expect(res.statusCode).toBe(200);
      expect(t.askedAs).toEqual([t.me]);
    },
  );

  it('archives and snoozes through the server, which judges the chat that asks', async () => {
    const t = await setup();
    for (const target of [t.child, t.stranger]) {
      const res = await t.call(chatAuth(t.me), 'POST', `/chats/${target}/archive`);
      expect(res.statusCode).toBe(200);
      const snoozed = await t.call(chatAuth(t.me), 'POST', `/chats/${target}/snooze`, {
        snoozedUntil: null,
      });
      expect(snoozed.statusCode).toBe(200);
    }
    expect(t.archived).toEqual([
      `/api/chats/${t.child}/archive`,
      `/api/chats/${t.stranger}/archive`,
    ]);
    expect(t.askedAs).toEqual([t.me, t.me]);
    expect(t.snoozed).toMatchObject([
      { sourceChatId: t.me, targetChatId: t.child },
      { sourceChatId: t.me, targetChatId: t.stranger },
    ]);
  });
});

describe('a listing this host serves itself', () => {
  const listed = async (t: Awaited<ReturnType<typeof setup>>, headers: Record<string, string>) =>
    ((await t.call(headers, 'GET', '/list')).json().chats as { chatId: string }[])
      .map((c) => c.chatId)
      .sort();

  it('shows a chat itself and its lineage, and a person every chat', async () => {
    const t = await setup();
    expect(await listed(t, chatAuth(t.me))).toEqual([t.parent, t.me, t.child].sort());
    expect(await listed(t, chatAuth(t.stranger))).toEqual([t.stranger]);
    expect(await listed(t, HOST)).toHaveLength(4);
    const folders = await t.call(chatAuth(t.me), 'GET', '/chats/folders');
    expect(folders.json().recents).toEqual([t.folder]);
  });

  it('shows a chat every chat once the switch is on', async () => {
    const t = await setup(true);
    expect(await listed(t, chatAuth(t.me))).toHaveLength(4);
  });
});

describe('a chat starting a chat', () => {
  const url = '/internal/spawn';
  const spawn = (t: Awaited<ReturnType<typeof setup>>, as: string, payload: object) =>
    t.call(chatAuth(as), 'POST', url, payload);

  it('starts it under its own mode and folder, and is the chat that started it', async () => {
    const t = await setup();
    const res = await spawn(t, t.me, { folder: 'pkg' });
    expect(res.statusCode).toBe(200);
    expect(t.daemon.chatState.require(res.json().chatId)).toMatchObject({
      folder: t.beneath,
      permissionMode: 'acceptEdits',
      spawnedByChatId: t.me,
    });
    const narrower = await spawn(t, t.me, { folder: t.folder, permissionMode: 'plan' });
    expect(t.daemon.chatState.require(narrower.json().chatId).permissionMode).toBe('plan');
  });

  type World = Awaited<ReturnType<typeof setup>>;
  it.each([
    ['a wider mode', () => ({ permissionMode: 'bypassPermissions' }), 'start_exceeds_parent'],
    ['a hidden chat', () => ({ hidden: true }), 'start_exceeds_parent'],
    ['a folder outside its own', (t: World) => ({ folder: t.outside }), 'agents_control_chats_off'],
  ])('is refused %s', async (_, asking, code) => {
    const t = await setup();
    const before = t.daemon.listAll().length;
    const res = await spawn(t, t.me, { folder: t.folder, ...asking(t) });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe(code);
    expect(t.daemon.listAll()).toHaveLength(before);
  });

  it('starts outside its folder once the switch is on, still no wider than its mode', async () => {
    const t = await setup(true);
    const res = await spawn(t, t.me, { folder: t.outside });
    expect(t.daemon.chatState.require(res.json().chatId).folder).toBe(t.outside);
    const wider = await spawn(t, t.me, { folder: t.outside, permissionMode: 'auto' });
    expect(wider.json().error).toBe('start_exceeds_parent');
  });

  it('passes a person’s own spawn through as asked', async () => {
    const t = await setup();
    const res = await t.call(HOST, 'POST', url, {
      folder: t.outside,
      permissionMode: 'bypassPermissions',
    });
    expect(res.statusCode).toBe(200);
    expect(t.daemon.chatState.require(res.json().chatId)).toMatchObject({
      folder: t.outside,
      permissionMode: 'bypassPermissions',
    });
  });
});

describe('a refused start on the sub-agent and watch routes', () => {
  it('answers 403 with the rule’s own code', async () => {
    const t = await setup();
    const agent = await t.call(chatAuth(t.me), 'POST', '/internal/delegate', {
      prompt: 'p',
      folder: t.outside,
    });
    expect(agent.statusCode).toBe(403);
    expect(agent.json().error).toBe('agents_control_chats_off');
    const watch = await t.call(chatAuth(t.child), 'POST', '/internal/watch', {
      command: 'true',
      description: 'w',
      timeoutSec: 5,
    });
    expect(watch.statusCode).toBe(403);
    expect(watch.json().error).toBe('start_exceeds_parent');
  });
});

it('a chat is refused a folder listing by path; a person is not', async () => {
  const t = await setup();
  const url = `/chats/folders?path=${encodeURIComponent(`${t.folder}/`)}`;
  expect((await t.call(chatAuth(t.me), 'GET', url)).json().error).toBe('host_only');
  expect((await t.call(HOST, 'GET', url)).json().completions).toEqual([t.beneath]);
});

it.each([false, true])('a chat pulls a device’s log only with the switch on: %s', async (on) => {
  const t = await setup(on);
  const res = await t.call(chatAuth(t.me), 'POST', '/device-log', { device: 'phone' });
  expect(res.statusCode).toBe(on ? 200 : 403);
  expect(t.pulled).toEqual(on ? ['phone'] : []);
});

it.each([
  ['/internal/send-to', { chatId: 'x', message: 'm' }],
  ['/internal/notify', { channel: 'push', message: 'm' }],
  ['/internal/call', { message: 'm' }],
])('%s is refused to a sub-agent, whose tool for it is only hidden', async (url, body) => {
  const t = await setup();
  const agent = await t.daemon.spawner.spawn({
    folder: t.folder,
    subagent: { parentChatId: t.me, label: 'helper' },
  });
  const res = await t.call(chatAuth(agent), 'POST', url, body);
  expect([res.statusCode, res.json().error]).toEqual([403, 'forbidden']);
});
