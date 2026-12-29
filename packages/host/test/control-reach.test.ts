// What a chat may do to another chat through the control socket's own routes, the ones the server
// does not run (spec/03 § Cross-chat tools), which of them hand a chat not here to the server, and
// what a chat starts through them. Reaching beyond its lineage needs a person's leave.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { FastifyInstance } from 'fastify';
import { ApprovalRequired, type ActionId } from '@patch/wire';
import { deviceLog } from '@patch/wire/control';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { createMetaStore } from '../src/meta.js';
import { ApprovalNeeded, type Asking } from '../src/permission/asking.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { needs as asksFor } from './helpers/approvalServer.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { testGate } from './helpers/gate.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'local-secret';
// Decoding needs ffmpeg, which a CI runner does not have.
vi.mock('../src/audio/ffmpegDecode.js', () => ({
  decodeWithFfmpeg: async () => new Int16Array(2400),
}));

const HOST = { authorization: `Bearer ${LOCAL_KEY}` };

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
});

/** A host where `me` was started by `parent` and started `child`, beside a `stranger` in another folder. */
async function setup(person: 'approve' | 'deny' = 'deny') {
  const gate = testGate(person);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-reach-')));
  const folder = join(root, 'own');
  const beneath = join(folder, 'pkg');
  const outside = join(root, 'other');
  for (const dir of [beneath, outside]) mkdirSync(dir, { recursive: true });
  for (const dir of [folder, outside]) writeFileSync(join(dir, 'clip.wav'), 'a clip');
  let id = 0;
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-reach-home-'))),
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    generateChatId: () => `chat-${++id}`,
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
  const rang: string[] = [];
  const windows: number[] = [];
  let ran = 0;
  /** The server's half: it asks for leave, and runs what comes with it. */
  const decided = <T>(asking: Asking, answer: T): T => {
    if (asking.approvalId === undefined) {
      const use = { action: 'chat.voice', subject: { chat: 'T', what: 'w' } } as const;
      throw new ApprovalNeeded(ApprovalRequired.parse(asksFor('a1', use)));
    }
    ran++;
    return answer;
  };
  const a = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon: d,
      gate,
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
      interruptOpenCall: async (_chat, _text, _caller, asking) => decided(asking, false),
      endOpenCall: async (_chat, _goodbye, _caller, asking) => decided(asking, false),
      playCallClip: async (_chat, _pcm, _caller, asking) => decided(asking, 'no_call' as const),
      getHostLog: async (_caller, _target, _lines, asking) =>
        decided(asking, { hostId: 'other', path: '/log', lines: [] }),
      deviceLogs: {
        pull: async (device, sinceMs, asker) => {
          windows.push(sinceMs);
          return decided(asker ?? {}, { device, path: '/log', lines: 0 });
        },
      },
      emitWire: (event) => void rang.push(event.type),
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
    asked: () => gate.asked.map(({ uses }) => uses.map((u) => u.action)),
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
    rang,
    windows,
    ran: () => ran,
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

/** An audio file in the calling chat's own folder. */
const CLIP = 'CLIP';

/** Every route that acts on a chat this host has, and what it needs for one outside the caller's lineage. */
const NAMING_A_CHAT: Array<
  [method: 'GET' | 'POST', url: string, body: object | undefined, needs: ActionId]
> = [
  ...HERE_OR_THROUGH_THE_SERVER.map(
    ([method, url, body]): [typeof method, string, object | undefined, ActionId] => [
      method,
      url,
      body,
      'chat.change',
    ],
  ),
  ['GET', '/internal/files/T', undefined, 'chat.read'],
  ['GET', '/internal/diag/resume/T', undefined, 'chat.read'],
  ['POST', '/internal/call', { chatId: 'T' }, 'chat.voice'],
];

const TOOLS_OF_A_CHAT = new Set(['/internal/call']);

/** Every request here that the server asks the person about, and this host does not. */
const ASKED_BY_THE_SERVER: Array<[method: 'GET' | 'POST', url: string, body?: object]> = [
  ['POST', '/internal/call', { chatId: 'T', message: 'hello' }],
  ['POST', '/internal/end_call', { chatId: 'T' }],
  ['POST', '/internal/play_call_audio', { chatId: 'T', source: CLIP }],
  ['GET', '/internal/host-log?host=other'],
  ['POST', deviceLog.path, { device: 'phone', since: '2h' }],
];

/** What a route answers once it runs, where a mock chat gives it nothing to work on: no query has run, and only a special thread can be turned off. */
const RAN: Record<string, unknown[]> = {
  '/internal/diag/resume/T': [404, 'no_query_run'],
  '/chats/T/disable': [500, 'internal_error'],
};
const ran = (url: string) => RAN[url] ?? [200, undefined];

const naming = (target: string, url: string, body?: object, folder = '') => ({
  url: url.replace('/T', `/${target}`),
  body:
    body &&
    (JSON.parse(
      JSON.stringify(body)
        .replace('"T"', `"${target}"`)
        .replace(`"${CLIP}"`, JSON.stringify(join(folder, 'clip.wav'))),
    ) as object),
});

describe('a route that names a chat', () => {
  it.each(NAMING_A_CHAT)(
    '%s %s runs for a chat outside the caller’s lineage only with a person’s leave',
    async (method, url, body, needs) => {
      const no = await setup('deny');
      const asked = naming(no.stranger, url, body);
      const before = { ...no.daemon.chatState.require(no.stranger) };
      const denied = await no.call(chatAuth(no.me), method, asked.url, asked.body);
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error).toBe('approval_denied');
      expect(no.asked()).toEqual([[needs]]);
      expect(no.daemon.chatState.require(no.stranger)).toEqual(before);
      await app?.close();
      daemon?.shutdown();

      const yes = await setup('approve');
      const allowed = naming(yes.stranger, url, body);
      const res = await yes.call(chatAuth(yes.me), method, allowed.url, allowed.body);
      expect([res.statusCode, res.json().error]).toEqual(ran(url));
      expect(yes.asked()).toEqual([[needs]]);
    },
  );

  it.each(NAMING_A_CHAT)(
    '%s %s asks nobody for the caller itself, its lineage or a person',
    async (method, url, body) => {
      const t = await setup();
      const targets = url.endsWith('/continue-turn') ? [t.me] : [t.me, t.parent, t.child];
      for (const target of targets) {
        const asked = naming(target, url, body);
        const res = await t.call(chatAuth(t.me), method, asked.url, asked.body);
        expect([res.statusCode, res.json().error]).toEqual(ran(url));
      }
      const asked = naming(t.stranger, url, body);
      const person = await t.call(HOST, method, asked.url, asked.body);
      // A tool that acts as the calling chat has nobody to act as from a terminal.
      if (!TOOLS_OF_A_CHAT.has(url)) {
        expect([person.statusCode, person.json().error]).toEqual(ran(url));
      }
      expect(t.asked()).toEqual([]);
    },
  );

  it('a subagent reads the chat it works for unasked, and asks to do anything to it', async () => {
    const t = await setup('deny');
    const helper = await t.daemon.spawner.spawn({
      folder: t.folder,
      subagent: { parentChatId: t.me, label: 'helper' },
    });
    for (const [method, url, body, needs] of NAMING_A_CHAT) {
      // Its tool for ringing is off, which refuses it before anything is asked.
      if (TOOLS_OF_A_CHAT.has(url)) continue;
      const before = t.asked().length;
      const asked = naming(t.me, url, body);
      await t.call(chatAuth(helper), method, asked.url, asked.body);
      expect(t.asked().slice(before), url).toEqual(needs === 'chat.read' ? [] : [[needs]]);
    }
  });

  it('continuing a related chat is put to the server, which allows it unless outside content is behind it', async () => {
    const t = await setup();
    await t.call(chatAuth(t.me), 'POST', `/chats/${t.child}/continue-turn`);
    expect(t.asked()).toEqual([['chat.change']]);
  });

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

  it.each(ASKED_BY_THE_SERVER)(
    '%s %s is asked about by the server alone, and runs once with its leave',
    async (method, url, body) => {
      const no = await setup('deny');
      const refused = naming(no.stranger, url, body, no.folder).body;
      const denied = await no.call(chatAuth(no.me), method, url, refused);
      expect([denied.statusCode, denied.json().error]).toEqual([403, 'approval_denied']);
      expect([no.ran(), no.rang]).toEqual([0, []]);
      await app?.close();
      daemon?.shutdown();

      const yes = await setup('approve');
      const allowed = naming(yes.stranger, url, body, yes.folder).body;
      expect((await yes.call(chatAuth(yes.me), method, url, allowed)).statusCode).toBe(200);
      expect(yes.ran()).toBe(1);
      // No open call took the words, so what was allowed is rung with.
      expect(yes.rang).toEqual(url === '/internal/call' ? ['patch.call'] : []);
      // Asked again it is the same request to the digit, or the approval would not fit it.
      expect(new Set(yes.windows).size).toBeLessThanOrEqual(1);
      expect([...no.asked(), ...yes.asked()]).toEqual([]);
    },
  );

  it('plays a file from outside the chat’s folders only once a person allows it', async () => {
    const t = await setup('deny');
    const source = join(t.outside, 'clip.wav');
    const res = await t.call(chatAuth(t.me), 'POST', '/internal/play_call_audio', { source });
    expect(res.statusCode).toBe(403);
    expect(t.asked()).toEqual([['computer.files']]);
  });

  it('plays nothing from this computer’s own network', async () => {
    const t = await setup();
    for (const source of ['http://127.0.0.1:1/a.wav', 'https://127.0.0.1:1/a.wav']) {
      const res = await t.call(chatAuth(t.me), 'POST', '/internal/play_call_audio', { source });
      expect([res.statusCode, res.json().error]).toEqual([400, 'audio_unreadable']);
      expect(res.json().message).toMatch(/private network|not an https address/);
    }
    expect(t.ran()).toBe(0);
  });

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

describe('the folders chats used lately', () => {
  it('are every chat’s once a person allows it, and refused otherwise', async () => {
    const no = await setup();
    const refused = await no.call(chatAuth(no.me), 'GET', '/chats/folders');
    expect(refused.statusCode).toBe(403);
    expect(no.asked()).toEqual([['chat.list']]);
    const own = await no.call(HOST, 'GET', '/chats/folders');
    expect(own.json().recents.sort()).toEqual([no.folder, no.outside].sort());
    const yes = await setup('approve');
    const all = await yes.call(chatAuth(yes.me), 'GET', '/chats/folders');
    expect(all.json().recents.sort()).toEqual([yes.folder, yes.outside].sort());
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
  it.each<[string, (t: World) => object, ActionId, object]>([
    [
      'a wider mode',
      () => ({ permissionMode: 'bypassPermissions' }),
      'start.wider-mode',
      { permissionMode: 'bypassPermissions' },
    ],
    [
      'a folder outside its own',
      (t) => ({ folder: t.outside }),
      'start.outside-folder',
      { permissionMode: 'acceptEdits' },
    ],
  ])('needs leave for %s, and has what was allowed', async (_, asking, needs, made) => {
    const no = await setup('deny');
    const before = no.daemon.listAll().length;
    const denied = await spawn(no, no.me, { folder: no.folder, ...asking(no) });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('approval_denied');
    expect(no.asked()).toEqual([[needs]]);
    expect(no.daemon.listAll()).toHaveLength(before);
    await app?.close();
    daemon?.shutdown();

    const yes = await setup('approve');
    const wanted = { folder: yes.folder, ...asking(yes) };
    const res = await spawn(yes, yes.me, wanted);
    expect(res.statusCode).toBe(200);
    expect(yes.daemon.chatState.require(res.json().chatId)).toMatchObject({
      folder: wanted.folder,
      spawnedByChatId: yes.me,
      ...made,
    });
  });

  it('needs leave for a hidden chat', async () => {
    const t = await setup();
    const res = await spawn(t, t.me, { folder: t.folder, hidden: true });
    expect(res.statusCode).toBe(403);
    expect(t.asked()).toEqual([['start.hidden']]);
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

describe('a start on the sub-agent and watch routes', () => {
  it('asks as a spawn does', async () => {
    const t = await setup();
    const agent = await t.call(chatAuth(t.me), 'POST', '/internal/delegate', {
      prompt: 'p',
      folder: t.outside,
    });
    expect(agent.statusCode).toBe(403);
    const watch = await t.call(chatAuth(t.child), 'POST', '/internal/watch', {
      command: 'true',
      description: 'w',
      timeoutSec: 5,
    });
    expect(watch.statusCode).toBe(403);
    expect(t.asked()).toEqual([['start.outside-folder'], ['start.wider-mode']]);
  });
});

it('a chat asks before listing folders by path; a person does not', async () => {
  const url = (t: { folder: string }) =>
    `/chats/folders?path=${encodeURIComponent(`${t.folder}/`)}`;
  const t = await setup('deny');
  expect((await t.call(chatAuth(t.me), 'GET', url(t))).statusCode).toBe(403);
  expect(t.asked()).toEqual([['computer.files']]);
  expect((await t.call(HOST, 'GET', url(t))).json().completions).toEqual([t.beneath]);
  expect(t.asked()).toHaveLength(1);
  await app?.close();
  daemon?.shutdown();
  const yes = await setup('approve');
  const listed = await yes.call(chatAuth(yes.me), 'GET', url(yes));
  expect(listed.json().completions).toEqual([yes.beneath]);
});

it.each([
  ['/internal/send-to', { chatId: 'x', message: 'm' }],
  ['/internal/notify', { channel: 'push', message: 'm' }],
  ['/internal/call', { message: 'm' }],
])('%s is refused to a sub-agent, whose tool for it is only hidden', async (url, body) => {
  const t = await setup('approve');
  const agent = await t.daemon.spawner.spawn({
    folder: t.folder,
    subagent: { parentChatId: t.me, label: 'helper' },
  });
  const res = await t.call(chatAuth(agent), 'POST', url, body);
  expect([res.statusCode, res.json().error]).toEqual([403, 'forbidden']);
  expect(t.asked()).toEqual([]);
});
