// What a chat's token is refused or scoped to on the control routes that name no chat, and that a
// person's own terminal is not (spec/02 § Control IPC).

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import Fastify, { type FastifyInstance } from 'fastify';
import { agentsControlChatsOff } from '@patch/wire';
import type { BrowserManager } from '../src/browser.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { MemoryJobsStore, type JobCreateBody } from '../src/jobs-interface.js';
import { createMetaStore, patchHomeOf } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { RemoteRelayError } from '../src/remote-relay.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { loopbackServer } from './helpers/loopbackServer.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'local-secret';
const HOST = { authorization: `Bearer ${LOCAL_KEY}` };
const SWITCH_OFF = 'agents_control_chats_off';

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A host where `me` (acceptEdits) started `child` (plan), beside a `stranger` in another folder. */
async function setup(agentsControlChats = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-caller-')));
  const folder = join(root, 'own');
  const beneath = join(folder, 'pkg');
  const outside = join(root, 'other');
  for (const dir of [beneath, outside]) mkdirSync(dir, { recursive: true });
  const owners: Record<string, string | undefined> = {};
  const closed: string[] = [];
  const browser = {
    ownerOf: (tabId: string) => owners[tabId],
    tabs: async () =>
      Object.keys(owners).map((tabId) => ({ tabId, title: '', url: 'about:blank' })),
    close: async (tabId: string) => void closed.push(tabId),
    downloadsOf: async () =>
      Object.keys(owners).map((tabId) => ({ tabId, filename: 'f', url: 'u', state: 'done' })),
    dispose: async () => undefined,
  } as unknown as BrowserManager;
  let id = 0;
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-caller-home-'))),
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    generateChatId: () => `chat-${++id}`,
    agentsControlChats: () => agentsControlChats,
    browser,
  });
  daemon = d;
  const me = await d.spawner.spawn({ folder, permissionMode: 'acceptEdits' });
  const child = await d.spawner.spawn({ folder, permissionMode: 'plan', spawnedByChatId: me });
  const stranger = await d.spawner.spawn({ folder: outside, permissionMode: 'default' });
  Object.assign(owners, { 'tab-mine': me, 'tab-theirs': stranger, 'tab-nobody': undefined });

  const jobs = new MemoryJobsStore();
  const watchOf = (chatId: string): JobCreateBody => ({
    name: `watch of ${chatId}`,
    trigger: { type: 'cron', expression: '0 0 * * *' },
    action: { type: 'message', chatId, prompt: 'p' },
    ownerChatId: chatId,
  });
  const mine = jobs.create(watchOf(me)).id;
  const theirs = jobs.create(watchOf(stranger)).id;
  const ordinary = jobs.create({
    name: 'nightly',
    trigger: { type: 'cron', expression: '0 0 * * *' },
    action: { type: 'spawn', hostId: 'd1', folder, prompt: 'go' },
  }).id;

  const done: string[] = [];
  const askedAs: string[] = [];
  const moved: Array<[string, string]> = [];
  let named = stranger;
  let relayRefusal: RemoteRelayError | undefined;
  const refusedOrNotWired = (): never => {
    throw relayRefusal ?? new Error('not wired');
  };
  const a = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon: d,
      jobs,
      onShutdown: () => void done.push('stop'),
      serverLink: {
        diagnostics: () => ({ online: true, bufferSize: 0, bufferMaxPerChat: 0 }),
        dropLink: () => done.push('drop-link') > 0,
        floodBuffer: () => done.push('flood-buffer'),
      },
      serverApi: async (call) => {
        done.push(call.path);
        askedAs.push(call.chatId ?? 'host');
        return { status: 200, body: {} };
      },
      accountsRpc: async (req) => void done.push(req.op),
      callChatNamed: async () => named,
      switchOpenCall: async (from, chat) => {
        moved.push([from, chat]);
        return { open: false };
      },
      peekFromServer: refusedOrNotWired,
      spawnViaServer: (req) =>
        relayRefusal ? Promise.reject(relayRefusal) : loopbackServer(d).spawnViaServer(req),
    }),
  );
  app = a;
  const call = (headers: Record<string, string>, method: Method, url: string, payload?: object) =>
    a.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  return {
    daemon: d,
    jobs,
    me,
    child,
    stranger,
    folder,
    beneath,
    outside,
    mine,
    theirs,
    ordinary,
    done,
    askedAs,
    moved,
    closed,
    call,
    callNames: (chatId: string) => void (named = chatId),
    serverRefuses: (err: RemoteRelayError) => void (relayRefusal = err),
  };
}
type World = Awaited<ReturnType<typeof setup>>;

const HOST_ONLY: Array<[method: Method, url: string, body?: object]> = [
  ['GET', '/server-events'],
  ['POST', '/stop'],
  ['POST', '/folders/add', { path: '/tmp' }],
  ['POST', '/folders/remove', { path: '/tmp' }],
  ['POST', '/update', {}],
  ['POST', '/components/install', { componentId: 'x' }],
  ['POST', '/components/remove', { componentId: 'x' }],
  ['POST', '/internal/manager', { autoManager: false }],
  ['PUT', '/accounts/claude/order', { accountIds: ['a'] }],
  ['PUT', '/accounts/claude/strategy', { strategy: 'priority' }],
  ['GET', '/internal/diag/link'],
  ['POST', '/internal/diag/drop-link'],
  ['POST', '/internal/diag/flood-buffer', { chatId: 'chat-1', count: 1 }],
  [
    'POST',
    '/claude-mcp/save',
    {
      name: 'notes',
      origin: { file: 'claude' },
      server: { command: 'sh', args: ['-c', 'true'], env: {} },
    },
  ],
  ['POST', '/claude-mcp/remove', { name: 'notes', origin: { file: 'claude' } }],
  ['POST', '/clean', {}],
  ['GET', '/chats/unreadable'],
];

describe('a route that changes the host or the account', () => {
  it.each(HOST_ONLY)('%s %s refuses a chat, whatever it reaches', async (method, url, body) => {
    const t = await setup(true);
    const res = await t.call(chatAuth(t.me), method, url, body);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('host_only');
    expect(res.json().message).toMatch(/a person, at a host's command line or on a Patch surface/);
    expect(t.done).toEqual([]);
  });

  it.each(HOST_ONLY)('%s %s is a person’s to call', async (method, url, body) => {
    const t = await setup();
    const res = await t.call(HOST, method, url, body);
    expect(res.statusCode).not.toBe(403);
  });
});

describe('the relay of a REST call to the server', () => {
  const ask = { method: 'GET', path: '/api/hosts' };

  it('refuses a chat while the switch is off, naming it', async () => {
    const t = await setup();
    const res = await t.call(chatAuth(t.me), 'POST', '/server-api', ask);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe(SWITCH_OFF);
    expect(res.json().message).toContain(agentsControlChatsOff(''));
    expect(t.done).toEqual([]);
  });

  it('relays for a chat once the switch is on, and for a person either way', async () => {
    const on = await setup(true);
    expect((await on.call(chatAuth(on.me), 'POST', '/server-api', ask)).statusCode).toBe(200);
    expect(on.done).toEqual(['/api/hosts']);
    await app?.close();
    on.daemon.shutdown();
    const off = await setup();
    expect((await off.call(HOST, 'POST', '/server-api', ask)).statusCode).toBe(200);
    expect(off.done).toEqual(['/api/hosts']);
  });
});

describe('resuming, continuing or changing the model of a chat on another host', () => {
  const ACTIONS: Array<[action: string, body: object]> = [
    ['resume-now', {}],
    ['continue-turn', {}],
    ['model', { model: 'm' }],
    ['disable', { disabled: true }],
  ];

  // The server holds the chat to what it reaches, as this host does for its own chats.
  it.each(ACTIONS)('%s goes to the server, naming the chat that asks', async (action, body) => {
    for (const switchOn of [true, false]) {
      const t = await setup(switchOn);
      const res = await t.call(chatAuth(t.me), 'POST', `/chats/elsewhere/${action}`, body);
      expect(res.statusCode).toBe(200);
      await t.call(HOST, 'POST', `/chats/elsewhere/${action}`, body);
      expect(t.done).toEqual([`/api/chats/elsewhere/${action}`, `/api/chats/elsewhere/${action}`]);
      expect(t.askedAs).toEqual([t.me, 'host']);
      await app?.close();
      t.daemon.shutdown();
    }
  });

  /** What the server's own router makes of a path: the action it runs, or null. */
  async function routed(path: string): Promise<string | null> {
    const server = Fastify();
    let ran: string | null = null;
    for (const [action] of ACTIONS) {
      server.post(`/api/chats/:id/${action}`, async () => ((ran = action), {}));
    }
    await server.inject({ method: 'POST', url: path as `/${string}` });
    await server.close();
    return ran;
  }

  it.each([
    // Each of these is another server's address to `URL`, and some a path on this one to the router.
    'a:http://x/api/chats/elsewhere/model',
    'http://x/api/chats/elsewhere/model',
    '//x/api/chats/elsewhere/model',
    '/\\x/api/chats/elsewhere/model',
  ])('the relay sends nothing that names another server: %s', async (path) => {
    const t = await setup(true);
    const res = await t.call(chatAuth(t.me), 'POST', '/server-api', { method: 'POST', path });
    expect(res.json().error).toBe('invalid_path');
    expect(res.statusCode).toBe(400);
    expect(t.done).toEqual([]);
  });

  it('the relay sends the path it checked, not the text it was given, and it is no other route', async () => {
    const t = await setup(true);
    for (const [path, sent] of [
      ['/api/hosts/../jobs?all=1#x', '/api/jobs?all=1'],
      ['/api/chats/elsewhere/model;x', '/api/chats/elsewhere/model;x'],
      ['api/hosts', '/api/hosts'],
    ] as const) {
      t.done.length = 0;
      const res = await t.call(chatAuth(t.me), 'POST', '/server-api', { method: 'POST', path });
      expect(res.statusCode, path).toBe(200);
      expect(t.done, path).toEqual([sent]);
      expect(t.askedAs.at(-1), path).toBe(t.me);
      expect(await routed(sent), path).toBeNull();
    }
    // The router does run what the relay refuses, so the refusals above are of something real.
    expect(await routed('/api/chats/a;b/model')).toBe('model');
    expect(await routed('a:http://x/api/chats/elsewhere/model')).toBe('model');
  });
});

describe('jobs, called by a chat', () => {
  const ids = async (t: World, headers: Record<string, string>) =>
    ((await t.call(headers, 'GET', '/internal/jobs')).json().jobs as { id: string }[])
      .map((j) => j.id)
      .sort();

  it('lists its own jobs, every job once the switch is on, and a person every job', async () => {
    const t = await setup();
    expect(await ids(t, chatAuth(t.me))).toEqual([t.mine]);
    expect(await ids(t, HOST)).toEqual([t.mine, t.theirs, t.ordinary].sort());
    const on = await setup(true);
    expect(await ids(on, chatAuth(on.me))).toHaveLength(3);
  });

  const ON_A_JOB: Array<[method: Method, suffix: string, body?: object]> = [
    ['PATCH', '', { name: 'renamed' }],
    ['DELETE', ''],
    ['POST', '/enable'],
    ['POST', '/disable'],
    ['POST', '/run'],
    ['GET', '/runs'],
    ['GET', '/webhooks'],
  ];

  it.each(ON_A_JOB)(
    '%s /internal/jobs/:id%s is refused on a job that is not its own',
    async (method, suffix, body) => {
      const t = await setup();
      for (const id of [t.theirs, t.ordinary]) {
        const before = t.jobs.get(id);
        const res = await t.call(chatAuth(t.me), method, `/internal/jobs/${id}${suffix}`, body);
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toBe(SWITCH_OFF);
        expect(res.json().message).toContain(agentsControlChatsOff(''));
        expect(t.jobs.get(id)).toEqual(before);
      }
      const missing = await t.call(chatAuth(t.me), method, `/internal/jobs/nope${suffix}`, body);
      expect(missing.statusCode).toBe(404);
    },
  );

  it.each(ON_A_JOB)(
    '%s /internal/jobs/:id%s works on its own job, on any job with the switch on, and for a person',
    async (method, suffix, body) => {
      const own = await setup();
      const res = await own.call(
        chatAuth(own.me),
        method,
        `/internal/jobs/${own.mine}${suffix}`,
        body,
      );
      expect(res.statusCode).toBe(200);
      const on = await setup(true);
      const any = await on.call(
        chatAuth(on.me),
        method,
        `/internal/jobs/${on.ordinary}${suffix}`,
        body,
      );
      expect(any.statusCode).toBe(200);
      const person = await setup();
      const asked = await person.call(
        HOST,
        method,
        `/internal/jobs/${person.theirs}${suffix}`,
        body,
      );
      expect(asked.statusCode).toBe(200);
    },
  );

  const tryCheck = (t: World, headers: Record<string, string>, gate: object) =>
    t.call(headers, 'POST', '/internal/jobs/gate-test', { gate });

  it('tries a check for a person and for a chat that may run it, and holds the chat to what it may write', async () => {
    const t = await setup(true);
    const gate = { hostId: 'd1', folder: t.folder, command: 'true' };
    const person = await tryCheck(t, HOST, gate);
    expect([person.statusCode, person.json().result]).toEqual([200, 'run']);
    expect((await tryCheck(t, chatAuth(t.me), gate)).statusCode).toBe(200);
    expect(t.jobs.tested).toEqual([gate, gate]);
    const fromPlan = await tryCheck(t, chatAuth(t.child), gate);
    expect([fromPlan.statusCode, fromPlan.json().error]).toEqual([403, 'start_exceeds_parent']);
    const keys = `cat ${patchHomeOf(daemon!.metaStore)}/local.key`;
    const reading = await tryCheck(t, chatAuth(t.me), { ...gate, command: keys });
    expect([reading.statusCode, reading.json().error]).toEqual([403, 'host_keys']);
    expect(t.jobs.tested).toHaveLength(2);
  });

  it('refuses a restricted chat a run and a check, its own job included', async () => {
    const t = await setup(true);
    t.daemon.chatState.require(t.me).restricted = true;
    const gate = { hostId: 'd1', folder: t.folder, command: 'true' };
    const tried = await tryCheck(t, chatAuth(t.me), gate);
    const ran = await t.call(chatAuth(t.me), 'POST', `/internal/jobs/${t.mine}/run`);
    for (const res of [tried, ran]) {
      expect([res.statusCode, res.json().error]).toEqual([403, 'restricted_chat']);
    }
    expect([t.jobs.tested, t.jobs.ran]).toEqual([[], []]);
  });

  const cron = { type: 'cron', expression: '0 0 * * *' } as const;
  const create = (t: World, headers: Record<string, string>, body: object) =>
    t.call(headers, 'POST', '/internal/jobs', { name: 'j', trigger: cron, ...body });

  it('creates a job as its own whatever the body names, and no other while the switch is off', async () => {
    const t = await setup();
    const own = await create(t, chatAuth(t.me), {
      action: { type: 'message', chatId: t.me, prompt: 'p' },
      ownerChatId: t.stranger,
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().job.ownerChatId).toBe(t.me);
    const ordinary = await create(t, chatAuth(t.me), {
      action: { type: 'spawn', hostId: 'd1', folder: t.folder, prompt: 'go' },
    });
    expect(ordinary.statusCode).toBe(403);
    expect(ordinary.json().error).toBe(SWITCH_OFF);
    const reaching = await create(t, chatAuth(t.me), {
      action: { type: 'message', chatId: t.stranger, prompt: 'p' },
      ownerChatId: t.me,
    });
    expect(reaching.statusCode).toBe(403);
    expect(reaching.json().error).toBe(SWITCH_OFF);
    expect(t.jobs.list()).toHaveLength(4);
  });

  const joining = (t: World) => ({
    action: {
      type: 'continue',
      hostId: 'd1',
      folder: t.folder,
      key: 'task-1',
      shareKey: true,
      prompt: 'p',
    },
  });

  it('refuses a chat’s job that joins other jobs’ chats while the switch is off, on create and on edit', async () => {
    const t = await setup();
    const made = await create(t, chatAuth(t.me), { ...joining(t), ownerChatId: t.me });
    expect(made.statusCode).toBe(403);
    expect(made.json().error).toBe(SWITCH_OFF);
    const edit = await t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${t.mine}`, joining(t));
    expect(edit.statusCode).toBe(403);
    expect(edit.json().error).toBe(SWITCH_OFF);
    expect(t.jobs.get(t.mine)?.action.type).toBe('message');
    const person = await create(t, HOST, joining(t));
    expect(person.json().job.action.shareKey).toBe(true);
  });

  it('takes a chat’s job that joins other jobs’ chats once the switch is on', async () => {
    const t = await setup(true);
    const made = await create(t, chatAuth(t.me), joining(t));
    expect(made.json().job.action.shareKey).toBe(true);
  });

  it('holds what its job starts to its own mode and folder, the switch on', async () => {
    const t = await setup(true);
    const spawn = (extra: object) =>
      create(t, chatAuth(t.me), {
        action: { type: 'spawn', hostId: 'd1', folder: 'pkg', prompt: 'go', ...extra },
      });
    expect((await spawn({})).json().job.action).toMatchObject({
      folder: t.beneath,
      permissionMode: 'acceptEdits',
    });
    for (const wider of [{ permissionMode: 'bypassPermissions' }, { startHidden: true }]) {
      const res = await spawn(wider);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('start_exceeds_parent');
    }
    const elsewhere = await create(t, chatAuth(t.me), {
      action: { type: 'spawn', hostId: 'd2', folder: '/on/d2', prompt: 'go' },
    });
    expect(elsewhere.json().job.action.folder).toBe('/on/d2');
    const script = { type: 'script', hostId: 'd1', folder: t.folder, command: 'true' };
    const fromPlan = await create(t, chatAuth(t.child), { action: script });
    expect(fromPlan.statusCode).toBe(403);
    expect(fromPlan.json().error).toBe('start_exceeds_parent');
    const patched = await t.call(chatAuth(t.child), 'PATCH', `/internal/jobs/${t.ordinary}`, {
      gate: { hostId: 'd1', folder: t.folder, command: 'true' },
    });
    expect(patched.statusCode).toBe(403);
    expect(patched.json().error).toBe('start_exceeds_parent');
  });

  it('switches off in its job’s chats what is switched off in the chat, on create and on edit', async () => {
    const t = await setup(true);
    t.daemon.chatState.require(t.me).disabledTools = ['Bash'];
    const spawn = { type: 'spawn', hostId: 'd1', folder: t.folder, prompt: 'go' };
    const made = await create(t, chatAuth(t.me), { action: spawn, disabledTools: [] });
    expect(made.json().job.disabledTools).toEqual(['Bash']);
    const edit = (body: object) =>
      t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${t.ordinary}`, body);
    // What the job's chat is told can change without naming its action.
    expect((await edit({ name: 'n' })).json().job.disabledTools).toEqual(['Bash']);
    const person = await create(t, HOST, { action: spawn });
    expect(person.json().job).not.toHaveProperty('disabledTools');
    // A message goes to a chat that keeps its own list.
    const message = await create(t, chatAuth(t.me), {
      action: { type: 'message', chatId: t.me, prompt: 'p' },
    });
    expect(message.json().job).not.toHaveProperty('disabledTools');
  });

  it('refuses a job or gate that runs a command from a chat whose shell tool is off, on create and on edit', async () => {
    const t = await setup(true);
    const at = { hostId: 'd1', folder: t.folder, command: 'true' };
    const script = { type: 'script', ...at };
    const spawn = { type: 'spawn', hostId: 'd1', folder: t.folder, prompt: 'go' };
    t.daemon.chatState.require(t.me).disabledTools = ['Bash'];
    const as = chatAuth(t.me);
    const edit = (body: object) => t.call(as, 'PATCH', `/internal/jobs/${t.ordinary}`, body);

    const before = t.jobs.list();
    for (const res of [
      await create(t, as, { action: script }),
      await create(t, as, { action: spawn, gate: at }),
      await edit({ action: script }),
      await edit({ gate: at }),
    ]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('start_exceeds_parent');
      expect(res.json().message).toContain('shell tool (Bash) is switched off');
    }
    expect(t.jobs.list()).toEqual(before);
    expect((await create(t, HOST, { action: script })).statusCode).toBe(200);
  });

  it('refuses a chat’s job or gate whose command reads the host’s keys, and takes a person’s', async () => {
    const t = await setup(true);
    const command = `cat ${patchHomeOf(daemon!.metaStore)}/local.key`;
    const at = { hostId: 'd1', folder: t.folder, command };
    const script = await create(t, chatAuth(t.me), { action: { type: 'script', ...at } });
    expect([script.statusCode, script.json().error]).toEqual([403, 'host_keys']);
    const gate = await t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${t.ordinary}`, {
      gate: at,
    });
    expect([gate.statusCode, gate.json().error]).toEqual([403, 'host_keys']);
    const person = await create(t, HOST, { action: { type: 'script', ...at } });
    expect(person.statusCode).toBe(200);
  });

  it('takes a person’s job as written', async () => {
    const t = await setup();
    const res = await create(t, HOST, {
      action: {
        type: 'spawn',
        hostId: 'd1',
        folder: 'pkg',
        prompt: 'go',
        permissionMode: 'bypassPermissions',
        startHidden: true,
      },
      ownerChatId: t.stranger,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({
      ownerChatId: t.stranger,
      action: { folder: 'pkg', permissionMode: 'bypassPermissions', startHidden: true },
    });
  });
});

describe('patch_switch_call', () => {
  const switchTo = (t: World, as: string) =>
    t.call(chatAuth(as), 'POST', '/internal/switch_call', { chat: 'by name' });

  it('refuses a destination the caller does not reach, and moves to one it does', async () => {
    const t = await setup();
    const refused = await switchTo(t, t.me);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe(SWITCH_OFF);
    expect(t.moved).toEqual([]);
    t.callNames(t.child);
    expect((await switchTo(t, t.me)).statusCode).toBe(200);
    expect(t.moved).toEqual([[t.me, t.child]]);
  });

  it('moves to any chat once the switch is on', async () => {
    const t = await setup(true);
    expect((await switchTo(t, t.me)).statusCode).toBe(200);
    expect(t.moved).toEqual([[t.me, t.stranger]]);
  });
});

describe('browser tabs', () => {
  const tabIds = async (t: World, headers: Record<string, string>, url: string, key: string) =>
    (
      (await t.call(headers, url.endsWith('tabs') ? 'GET' : 'POST', url, {})).json()[key] as {
        tabId: string;
      }[]
    ).map((x) => x.tabId);

  it('a chat acts on its own tabs and is refused another chat’s', async () => {
    const t = await setup();
    const close = (tabId: string) =>
      t.call(chatAuth(t.me), 'POST', '/internal/browser/close', { tabId });
    const refused = await close('tab-theirs');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe(SWITCH_OFF);
    expect((await close('tab-mine')).statusCode).toBe(200);
    expect(t.closed).toEqual(['tab-mine']);
  });

  it('a chat is listed its own tabs and downloads, a person all of them', async () => {
    const t = await setup();
    for (const [url, key] of [
      ['/internal/browser/tabs', 'tabs'],
      ['/internal/browser/downloads', 'downloads'],
    ] as const) {
      expect(await tabIds(t, chatAuth(t.me), url, key)).toEqual(['tab-mine', 'tab-nobody']);
      expect(await tabIds(t, HOST, url, key)).toHaveLength(3);
    }
    const person = await t.call(HOST, 'POST', '/internal/browser/close', { tabId: 'tab-theirs' });
    expect(person.statusCode).toBe(200);
  });

  it('a chat reaches every tab once the switch is on', async () => {
    const t = await setup(true);
    expect(await tabIds(t, chatAuth(t.me), '/internal/browser/tabs', 'tabs')).toHaveLength(3);
  });
});

describe('a refusal from the server’s reach gate', () => {
  it('reaches the agent as a 403 with the server’s words, on a read and on a spawn', async () => {
    const t = await setup();
    const words = agentsControlChatsOff('Reading chat x');
    t.serverRefuses(new RemoteRelayError('forbidden', words));
    const read = await t.call(chatAuth(t.me), 'GET', '/chats/x');
    const spawn = await t.call(chatAuth(t.me), 'POST', '/internal/spawn', { folder: t.folder });
    for (const res of [read, spawn]) {
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden', message: words });
    }
  });
});

describe('a chat starting a chat in a folder that does not exist', () => {
  it.each([
    ['/spawn-chat', 400],
    ['/internal/spawn', 404],
  ] as const)('%s answers folder_not_found with the status it always did', async (url, status) => {
    const t = await setup();
    for (const headers of [chatAuth(t.me), HOST]) {
      const res = await t.call(headers, 'POST', url, { folder: join(t.folder, 'no-such') });
      expect(res.json().error).toBe('folder_not_found');
      expect(res.statusCode).toBe(status);
      expect(res.json().message).toContain('no-such');
    }
  });
});
