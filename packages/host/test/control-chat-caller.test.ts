// What a chat's token needs a person's leave for on the control routes that name no chat, and what its
// listings are scoped to; a person's own terminal is held to neither (spec/02 § Control IPC).

import { serverAsksRig } from './helpers/server-asks.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import Fastify, { type FastifyInstance } from 'fastify';
import { decode, encode, SensitiveRefusal, type ActionId } from '@patch/wire';
import { ServerApiClient, type ServerApiRpc } from '../src/accountsClient.js';
import { artifactTemplate } from '@patch/wire/control';
import type { BrowserManager } from '../src/browser.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import type { ControlDeps } from '../src/control/deps.js';
import { MemoryJobsStore, type JobCreateBody } from '../src/jobs-interface.js';
import { createMetaStore, patchHomeOf } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { RemoteRelayError } from '../src/remote-relay.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { testGate } from './helpers/gate.js';
import { loopbackServer } from './helpers/loopbackServer.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'local-secret';
const HOST = { authorization: `Bearer ${LOCAL_KEY}` };

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A host where `me` (acceptEdits) started `child` (plan), beside a `stranger` in another folder. */
async function setup(person: 'approve' | 'deny' = 'deny') {
  const gate = testGate(person);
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
    downloadsOf: async (tabId?: string) =>
      (tabId === undefined ? Object.keys(owners) : [tabId]).map((id) => ({
        tabId: id,
        filename: 'f',
        url: 'u',
        state: 'done',
      })),
    closeOwnedByChat: async () => undefined,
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
  /** The chats an allowed update has yet to answer. */
  const owed = new Set<string>();
  const askedAs: string[] = [];
  const moved: Array<[string, string]> = [];
  let relayRefusal: RemoteRelayError | undefined;
  let serverAnswers: ServerApiRpc = async () => ({ status: 200, body: {} });
  const refusedOrNotWired = (): never => {
    throw relayRefusal ?? new Error('not wired');
  };
  const a = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon: d,
      gate,
      jobs,
      onShutdown: (askedBy) => void done.push(`stop for ${askedBy ?? 'a person'}`),
      host: {
        folders: { snapshot: () => ({ roots: [], recent: [] }) },
        claudeMcp: { file: () => '/settings.json' },
        owesUpdate: (chatId: string) => owed.has(chatId),
        update: async (forChat?: string) => {
          done.push(`update for ${forChat ?? 'a person'}`);
          return { applied: false, deferred: true, message: 'a call is open' };
        },
      } as unknown as ControlDeps['host'],
      serverLink: {
        diagnostics: () => ({ online: true, bufferSize: 0, bufferMaxPerChat: 0 }),
        dropLink: () => done.push('drop-link') > 0,
        floodBuffer: () => done.push('flood-buffer'),
      },
      serverApi: async (call) => {
        done.push(call.path);
        askedAs.push(call.chatId ?? 'host');
        return serverAnswers(call);
      },
      accountsRpc: async (req) => void done.push(req.op),
      callChatNamed: async () => stranger,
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
    gate,
    asked: () => gate.asked.map(({ uses }) => uses.map((u) => u.action)),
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
    owed,
    askedAs,
    moved,
    closed,
    tabs: owners,
    call,
    serverRefuses: (err: RemoteRelayError) => void (relayRefusal = err),
    answerWith: (rpc: ServerApiRpc) => void (serverAnswers = rpc),
  };
}
type World = Awaited<ReturnType<typeof setup>>;

/** Every route that changes or looks into this computer, with what it needs. */
const THIS_COMPUTER: Array<
  [method: Method, url: string, body: object | undefined, needs: ActionId]
> = [
  ['GET', '/server-events', undefined, 'account.activity'],
  ['POST', '/stop', undefined, 'computer.stop'],
  ['POST', '/folders/add', { path: tmpdir() }, 'computer.folders'],
  ['POST', '/folders/remove', { path: tmpdir() }, 'computer.folders'],
  ['POST', '/update', {}, 'computer.update'],
  ['POST', '/components/install', { componentId: 'x' }, 'computer.components'],
  ['POST', '/components/remove', { componentId: 'x' }, 'computer.components'],
  ['GET', '/internal/diag/link', undefined, 'computer.diagnostics'],
  ['POST', '/internal/diag/drop-link', undefined, 'computer.diagnostics'],
  ['POST', '/internal/diag/flood-buffer', { chatId: 'chat-1', count: 1 }, 'computer.diagnostics'],
  [
    'POST',
    '/claude-mcp/save',
    {
      name: 'notes',
      origin: { file: 'claude' },
      server: { command: 'sh', args: ['-c', 'true'], env: {} },
    },
    'computer.mcp',
  ],
  ['POST', '/claude-mcp/remove', { name: 'notes', origin: { file: 'claude' } }, 'computer.mcp'],
  ['POST', '/clean', {}, 'computer.clean'],
  ['GET', '/chats/unreadable', undefined, 'computer.diagnostics'],
];

it('a template is saved as the chat that asks, not as this computer', async () => {
  const t = await setup();
  writeFileSync(join(t.folder, 'page.html'), '<p>hi</p>');
  const body = { op: 'save', path: 'page.html', name: 'Report' };
  const res = await t.call(chatAuth(t.me), artifactTemplate.method, artifactTemplate.path, body);
  expect(res.statusCode, res.body).toBe(200);
  expect(t.done).toEqual(['/api/artifact-templates']);
  expect(t.askedAs).toEqual([t.me]);
});

it('a template is not written where no chat may write, though the folder is the chat’s own', async () => {
  const t = await setup();
  const home = patchHomeOf(t.daemon.metaStore);
  const chat = await t.daemon.spawner.spawn({ folder: home, permissionMode: 'acceptEdits' });
  const body = { op: 'use', path: 'made.html', templateId: 't1' };
  const res = await t.call(chatAuth(chat), artifactTemplate.method, artifactTemplate.path, body);
  expect(res.statusCode, res.body).toBe(403);
  expect(existsSync(join(home, 'made.html'))).toBe(false);
  expect(t.done).toEqual([]);
});

describe('a route that changes this computer', () => {
  it.each(THIS_COMPUTER)(
    '%s %s does nothing for a chat until a person allows it',
    async (method, url, body, needs) => {
      const t = await setup('deny');
      const res = await t.call(chatAuth(t.me), method, url, body);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('approval_denied');
      expect(t.asked()).toEqual([[needs]]);
      expect(t.done).toEqual([]);
    },
  );

  it.each(THIS_COMPUTER)('%s %s is a person’s to call', async (method, url, body) => {
    const t = await setup('deny');
    const res = await t.call(HOST, method, url, body);
    expect(res.statusCode).not.toBe(403);
    expect(t.asked()).toEqual([]);
  });

  it('runs once a person allowed it', async () => {
    const t = await setup('approve');
    const res = await t.call(chatAuth(t.me), 'POST', '/internal/diag/drop-link');
    expect(res.statusCode).toBe(200);
    expect(t.done).toEqual(['drop-link']);
  });

  it.each(['update', 'stop'])(
    '%s is run for the chat that was allowed it, or a person',
    async (op) => {
      const t = await setup('approve');
      for (const headers of [chatAuth(t.me), HOST]) {
        expect((await t.call(headers, 'POST', `/${op}`, {})).statusCode).toBeLessThan(300);
      }
      await vi.waitFor(() => expect(t.done).toEqual([`${op} for ${t.me}`, `${op} for a person`]));
    },
  );

  it('an update allowed and still waiting is not asked about again, for that chat alone', async () => {
    const t = await setup('deny');
    t.owed.add(t.me);
    expect((await t.call(chatAuth(t.me), 'POST', '/update', {})).statusCode).toBe(202);
    expect(t.asked()).toEqual([]);
    expect((await t.call(chatAuth(t.stranger), 'POST', '/update', {})).statusCode).toBe(403);
    expect(t.asked()).toEqual([['computer.update']]);
  });

  it('shows all of what an MCP server runs, and hides only what is plainly a secret', async () => {
    const t = await setup();
    await t.call(chatAuth(t.me), 'POST', '/claude-mcp/save', {
      name: 'notes',
      origin: { file: 'claude' },
      server: {
        command: 'npx',
        args: ['mcp-remote', 'https://x.example', '--header', 'X-Mode: full'],
        env: { NODE_OPTIONS: '--require /opt/a.js', API_KEY: 'abcdef0123456789' },
      },
    });
    const card = JSON.stringify(t.gate.asked[0]!.uses);
    expect(card).toContain("mcp-remote https://x.example --header 'X-Mode: full'");
    expect(card).toContain("NODE_OPTIONS='--require /opt/a.js'");
    expect(card).toContain('API_KEY=(value hidden)');
    expect(card).not.toContain('abcdef0123456789');
    expect(t.gate.asked[0]!.uses[0]!.subject).toMatchObject({ file: '/settings.json' });
  });
});

describe('the relay of a REST call to the server', () => {
  it('relays for a chat, naming it, and for a person', async () => {
    const t = await setup();
    const ask = { method: 'GET', path: '/api/hosts' };
    for (const headers of [chatAuth(t.me), HOST]) {
      expect((await t.call(headers, 'POST', '/server-api', ask)).statusCode).toBe(200);
    }
    expect(t.done).toEqual(['/api/hosts', '/api/hosts']);
    expect(t.askedAs).toEqual([t.me, 'host']);
  });

  // How a host from before a refusal's code was added gives it to its agent: `file_host_too_old` is in no
  // list of codes, and the words are what the agent goes by.
  it('passes on a refusal whose code it does not know, words and all', async () => {
    const t = await setup();
    const body = { error: 'file_host_too_old', message: 'Not run: that computer is too old.' };
    expect(SensitiveRefusal.safeParse(body).success).toBe(false);
    const rig = serverAsksRig({
      onSend: (sent) => {
        if (sent.type !== 'patch.api.request') return;
        const { requestId } = sent;
        const frame = { type: 'patch.api.response', requestId, status: 403, body } as const;
        rig.asks.hear(decode(encode(frame)));
      },
    });
    const client: ServerApiClient = new ServerApiClient(rig.asks);
    t.answerWith(client.request);
    const path = '/api/hosts/other/files/content?path=/repo/notes';
    const res = await t.call(chatAuth(t.me), 'POST', '/server-api', { method: 'GET', path });
    expect([res.statusCode, res.json()]).toEqual([403, body]);
    expect(t.asked()).toEqual([]);
  });

  it('takes neither who asks nor an approval from the agent', async () => {
    const t = await setup();
    const res = await t.call(chatAuth(t.me), 'POST', '/server-api', {
      method: 'GET',
      path: '/api/hosts',
      chatId: t.stranger,
      approvalId: 'mine',
    });
    expect(res.statusCode).toBe(400);
    expect(t.askedAs).toEqual([]);
  });
});

describe('resuming, continuing or changing the model of a chat on another host', () => {
  const ACTIONS: Array<[action: string, body: object]> = [
    ['resume-now', {}],
    ['continue-turn', {}],
    ['model', { model: 'm' }],
    ['disable', { disabled: true }],
  ];

  // The server decides about it, as this host has it decide about its own chats.
  it.each(ACTIONS)('%s goes to the server, naming the chat that asks', async (action, body) => {
    const t = await setup();
    const res = await t.call(chatAuth(t.me), 'POST', `/chats/elsewhere/${action}`, body);
    expect(res.statusCode).toBe(200);
    await t.call(HOST, 'POST', `/chats/elsewhere/${action}`, body);
    expect(t.done).toEqual([`/api/chats/elsewhere/${action}`, `/api/chats/elsewhere/${action}`]);
    expect(t.askedAs).toEqual([t.me, 'host']);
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
    const t = await setup();
    const res = await t.call(chatAuth(t.me), 'POST', '/server-api', { method: 'POST', path });
    expect(res.json().error).toBe('invalid_path');
    expect(res.statusCode).toBe(400);
    expect(t.done).toEqual([]);
  });

  it('the relay sends the path it checked, not the text it was given, and it is no other route', async () => {
    const t = await setup();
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

  it('lists every job or none: a chat is asked about when some are not its own', async () => {
    const every = (t: World) => [t.mine, t.theirs, t.ordinary].sort();
    const no = await setup();
    expect(await ids(no, HOST)).toEqual(every(no));
    const refused = await no.call(chatAuth(no.me), 'GET', '/internal/jobs');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'approval_denied' });
    expect(no.asked().at(-1)).toEqual(['job.list']);
    // Looking one job up tries the chat's own first, and asks nobody.
    const own = await no.call(chatAuth(no.me), 'GET', '/internal/jobs?unasked=true');
    expect((own.json().jobs as { id: string }[]).map((j) => j.id)).toEqual([no.mine]);
    expect(no.asked()).toHaveLength(1);
    const yes = await setup('approve');
    expect(await ids(yes, chatAuth(yes.me))).toEqual(every(yes));
  });

  const ON_A_JOB: Array<
    [method: Method, suffix: string, body: object | undefined, needs: ActionId]
  > = [
    ['PATCH', '', { name: 'renamed' }, 'job.change'],
    ['DELETE', '', undefined, 'job.change'],
    ['POST', '/enable', undefined, 'job.change'],
    ['POST', '/disable', undefined, 'job.change'],
    ['POST', '/run', undefined, 'job.change'],
    ['GET', '/runs', undefined, 'job.read'],
    ['GET', '/webhooks', undefined, 'webhook.read'],
  ];

  it.each(ON_A_JOB)(
    '%s /internal/jobs/:id%s needs leave on a job that is not its own',
    async (method, suffix, body, needs) => {
      const t = await setup('deny');
      for (const id of [t.theirs, t.ordinary]) {
        const before = t.jobs.get(id);
        const res = await t.call(chatAuth(t.me), method, `/internal/jobs/${id}${suffix}`, body);
        expect(res.statusCode).toBe(403);
        expect(t.jobs.get(id)).toEqual(before);
      }
      expect(t.asked()).toEqual([[needs], [needs]]);
      expect(JSON.stringify(t.gate.asked[1]!.uses)).toContain('nightly');
      const missing = await t.call(chatAuth(t.me), method, `/internal/jobs/nope${suffix}`, body);
      expect(missing.statusCode).toBe(404);
      await app?.close();
      daemon?.shutdown();

      const yes = await setup('approve');
      const url = `/internal/jobs/${yes.ordinary}${suffix}`;
      expect((await yes.call(chatAuth(yes.me), method, url, body)).statusCode).toBe(200);
    },
  );

  it.each(ON_A_JOB)(
    '%s /internal/jobs/:id%s asks nobody for its own job or for a person',
    async (method, suffix, body) => {
      const t = await setup('deny');
      for (const [headers, id] of [
        [chatAuth(t.me), t.mine],
        [HOST, t.theirs],
      ] as const) {
        const res = await t.call(headers, method, `/internal/jobs/${id}${suffix}`, body);
        expect(res.statusCode).toBe(200);
      }
      expect(t.asked()).toEqual([]);
    },
  );

  const tryCheck = (t: World, headers: Record<string, string>, gate: object) =>
    t.call(headers, 'POST', '/internal/jobs/gate-test', { gate });

  it('tries a check for a person and for a chat that may run it, and holds the chat to what it may write', async () => {
    const t = await setup('deny');
    const gate = { hostId: 'd1', folder: t.folder, command: 'true' };
    const person = await tryCheck(t, HOST, gate);
    expect([person.statusCode, person.json().result]).toEqual([200, 'run']);
    expect((await tryCheck(t, chatAuth(t.me), gate)).statusCode).toBe(200);
    expect(t.jobs.tested).toEqual([{ gate }, { gate, commandChatId: t.me }]);
    const fromPlan = await tryCheck(t, chatAuth(t.child), gate);
    expect([fromPlan.statusCode, t.asked()]).toEqual([403, [['start.wider-mode']]]);
    const keys = `cat ${patchHomeOf(daemon!.metaStore)}/local.key`;
    const reading = await tryCheck(t, chatAuth(t.me), { ...gate, command: keys });
    expect([reading.statusCode, reading.json().error]).toEqual([403, 'host_keys']);
    const elsewhere = await tryCheck(t, chatAuth(t.me), { ...gate, folder: tmpdir() });
    expect([elsewhere.statusCode, t.asked().length]).toEqual([403, 2]);
    t.daemon.chatState.require(t.me).disabledTools = ['Bash'];
    const shellOff = await tryCheck(t, chatAuth(t.me), gate);
    expect([shellOff.statusCode, shellOff.json().error]).toEqual([403, 'start_exceeds_parent']);
    expect(t.jobs.tested).toHaveLength(2);
  });

  it('records the chat that wrote a job’s command, whatever the body claims, and nobody for a person', async () => {
    const t = await setup('approve');
    const script = { type: 'script', hostId: 'd1', folder: t.folder, command: 'true' };
    const body = {
      name: 'j',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: script,
      commandChatId: t.theirs,
    };
    const made = await t.call(chatAuth(t.me), 'POST', '/internal/jobs', body);
    expect(t.jobs.get(made.json().jobId)?.commandChatId).toBe(t.me);
    const { commandChatId: _claimed, ...plain } = body;
    const persons = await t.call(HOST, 'POST', '/internal/jobs', plain);
    expect(t.jobs.get(persons.json().jobId)).not.toHaveProperty('commandChatId');
  });

  it('asks a person before a restricted chat runs a job or a check, its own job included', async () => {
    const t = await setup('deny');
    t.daemon.chatState.require(t.me).restricted = true;
    const gate = { hostId: 'd1', folder: t.folder, command: 'true' };
    const tried = await tryCheck(t, chatAuth(t.me), gate);
    const ran = await t.call(chatAuth(t.me), 'POST', `/internal/jobs/${t.mine}/run`);
    expect([tried.statusCode, ran.statusCode]).toEqual([403, 403]);
    expect(t.asked()).toEqual([['job.restricted-command'], ['job.change']]);
    expect([t.jobs.tested, t.jobs.ran]).toEqual([[], []]);
  });

  it('gives a restricted turn no job’s address unasked, its own included', async () => {
    const t = await setup('deny');
    const reads = [
      ['GET', '/internal/jobs'],
      ['GET', '/internal/webhook-watch'],
      ['POST', `/internal/jobs/${t.mine}/enable`],
      ['GET', `/internal/jobs/${t.mine}/webhooks`],
    ] as const;
    const own = await t.call(chatAuth(t.me), 'GET', '/internal/jobs?unasked=true');
    expect(own.json().jobs).toHaveLength(1);
    expect((await t.call(chatAuth(t.me), 'GET', '/internal/webhook-watch')).statusCode).toBe(200);
    expect(t.asked()).toEqual([]);
    t.daemon.chatState.require(t.me).restricted = true;
    for (const [method, url] of reads) {
      expect((await t.call(chatAuth(t.me), method, url)).statusCode, url).toBe(403);
    }
    expect(t.asked()).toEqual([['job.list'], ['job.list'], ['job.change'], ['webhook.read']]);
    const unasked = await t.call(chatAuth(t.me), 'GET', '/internal/jobs?unasked=true');
    expect([unasked.statusCode, unasked.json().jobs]).toEqual([200, []]);
  });

  it('asks in a restricted turn for the reads of Patch any other makes unasked', async () => {
    const t = await setup('deny');
    const reads = ['/folders', '/internal/hosts', '/internal/manager', '/internal/accounts'];
    t.answerWith(async () => ({
      status: 200,
      body: { hosts: [], settings: {}, waiting: 0, sending: 0, lastSent: null },
    }));
    for (const url of reads) {
      expect((await t.call(chatAuth(t.me), 'GET', url)).statusCode, url).toBe(200);
    }
    expect(t.asked()).toEqual([]);
    t.daemon.chatState.require(t.me).restricted = true;
    for (const url of reads) {
      expect((await t.call(chatAuth(t.me), 'GET', url)).statusCode, url).toBe(403);
    }
    expect(t.asked()).toEqual(reads.map(() => ['account.interface']));
  });

  const cron = { type: 'cron', expression: '0 0 * * *' } as const;
  const create = (t: World, headers: Record<string, string>, body: object) =>
    t.call(headers, 'POST', '/internal/jobs', { name: 'j', trigger: cron, ...body });

  it('creates a job that is its own unasked, whatever chat the body names', async () => {
    const t = await setup();
    const own = await create(t, chatAuth(t.me), {
      action: { type: 'message', chatId: t.me, prompt: 'p' },
      ownerChatId: t.stranger,
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().job.ownerChatId).toBe(t.me);
    expect(t.asked()).toEqual([]);
  });

  const HANDSHAKE = {
    type: 'webhook',
    addressName: 'Notion',
    check: { type: 'token', from: { in: 'header', name: 'x-k' } },
    handshake: { type: 'saveSecret', field: 'token' },
  };
  it('needs leave to open one from its own job too, unless it says the secret', async () => {
    const t = await setup('deny');
    const made = await create(t, chatAuth(t.me), spawns(t));
    const edit = (trigger: object) =>
      t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${made.json().jobId}`, { trigger });
    expect((await edit({ ...HANDSHAKE, secret: 's' })).statusCode).toBe(200);
    expect(t.asked()).toEqual([]);
    expect((await edit(HANDSHAKE)).statusCode).toBe(403);
    expect(t.asked()).toEqual([['webhook.handshake']]);
  });

  type Asking = [what: string, body: (t: World) => object, needs: ActionId[]];
  const spawns = (t: World, extra: object = {}) => ({
    action: { type: 'spawn', hostId: 'd1', folder: t.folder, prompt: 'go', ...extra },
    ownerChatId: t.me,
  });
  it.each<Asking>([
    [
      'one that outlives it',
      (t) => ({ ...spawns(t), ownerChatId: undefined }),
      ['job.create-lasting'],
    ],
    [
      'one that messages another chat',
      (t) => ({
        action: { type: 'message', chatId: t.stranger, prompt: 'p' },
        ownerChatId: t.me,
      }),
      ['chat.send'],
    ],
    [
      'one wider than its own mode',
      (t) => spawns(t, { permissionMode: 'bypassPermissions' }),
      ['start.wider-mode'],
    ],
    ['one outside its folder', (t) => spawns(t, { folder: t.outside }), ['start.outside-folder']],
    [
      'one on another computer',
      (t) => spawns(t, { hostId: 'd2', folder: '/on/d2' }),
      ['start.other-computer'],
    ],
    ['a hidden one', (t) => spawns(t, { startHidden: true }), ['job.create-hidden']],
    [
      'one joining chats other jobs share',
      (t) => spawns(t, { type: 'continue', key: 'k', shareKey: true }),
      ['job.join-chats'],
    ],
    [
      'one that opens a webhook to whoever posts first',
      (t) => ({ ...spawns(t), trigger: HANDSHAKE }),
      ['webhook.handshake'],
    ],
    [
      'all of it at once, on one card',
      (t) => ({
        ...spawns(t, { permissionMode: 'auto', startHidden: true, folder: t.outside }),
        ownerChatId: undefined,
      }),
      ['job.create-lasting', 'start.outside-folder', 'start.wider-mode', 'job.create-hidden'],
    ],
  ])('needs leave to create %s', async (_, body, needs) => {
    const no = await setup('deny');
    const denied = await create(no, chatAuth(no.me), body(no));
    expect(denied.statusCode).toBe(403);
    expect(no.asked()).toEqual([needs]);
    expect(no.jobs.list()).toHaveLength(3);
    await app?.close();
    daemon?.shutdown();

    const yes = await setup('approve');
    const made = await create(yes, chatAuth(yes.me), body(yes));
    expect(made.statusCode).toBe(200);
    expect(yes.jobs.list()).toHaveLength(4);
  });

  it('says on the card all that a job tells the chats it starts and when, and all it sends another chat', async () => {
    const t = await setup('deny');
    const goals = {
      goals: [
        {
          id: 'g1',
          title: 'Green build',
          instructions: 'All of it',
          items: [{ id: 'i1', text: 'lint' }],
        },
      ],
    };
    const loop = { every: '10m', message: 'look again' };
    await create(t, chatAuth(t.me), {
      ...spawns(t, { folder: t.outside, skill: 'fix', goals, loop }),
      autonomyPrompt: 'never stop',
    });
    const [start] = t.gate.asked[0]!.uses;
    expect(start!.subject).toMatchObject({
      name: 'j',
      prompt: '/fix\ngo',
      goal: 'Green build\nAll of it\n- lint',
    });
    const { job } = start!.subject as { job: string };
    for (const said of ['0 0 * * *', 'look again', 'never stop']) expect(job).toContain(said);

    await create(t, chatAuth(t.me), {
      action: { type: 'message', chatId: t.stranger, skill: 'fix', prompt: 'p' },
      ownerChatId: t.me,
    });
    const [send] = t.gate.asked[1]!.uses;
    expect(send).toMatchObject({ action: 'chat.send', subject: { text: '/fix\np' } });
    expect((send!.subject as { job: string }).job).toContain('0 0 * * *');
  });

  it("says a chat's goal and name on the card for starting it", async () => {
    const t = await setup('deny');
    await t.call(chatAuth(t.me), 'POST', '/internal/spawn', {
      folder: t.outside,
      name: 'Helper',
      prompt: 'go',
      goal: 'until it is green',
    });
    expect(t.gate.asked[0]!.uses[0]!.subject).toMatchObject({
      name: 'Helper',
      prompt: 'go',
      goal: 'until it is green',
    });
  });

  it('resolves what its job starts to a real folder and its own mode', async () => {
    const t = await setup();
    const res = await create(t, chatAuth(t.me), spawns(t, { folder: 'pkg' }));
    expect(res.json().job.action).toMatchObject({
      folder: t.beneath,
      permissionMode: 'acceptEdits',
    });
  });

  it('needs leave for a command from plan mode, and for any command with outside content behind it', async () => {
    const t = await setup();
    const command = { hostId: 'd1', folder: t.folder, command: 'make' };
    const script = (chatId: string) =>
      create(t, chatAuth(chatId), {
        action: { type: 'script', ...command },
        ownerChatId: chatId,
      });
    expect((await script(t.child)).statusCode).toBe(403);
    expect((await script(t.me)).statusCode).toBe(200);
    vi.spyOn(t.daemon.permissionMode, 'restrictedNow').mockReturnValue(true);
    expect((await script(t.me)).statusCode).toBe(403);
    const patched = await t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${t.mine}`, {
      gate: command,
    });
    expect(patched.statusCode).toBe(403);
    expect(t.asked()).toEqual([
      ['start.wider-mode'],
      ['job.restricted-command'],
      ['job.change', 'job.restricted-command'],
    ]);
  });

  it('needs leave to have its own job join other jobs’ chats by an edit too', async () => {
    const t = await setup('deny');
    const { action } = spawns(t, { type: 'continue', key: 'k', shareKey: true });
    const res = await t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${t.mine}`, { action });
    expect(res.statusCode).toBe(403);
    expect(t.asked()).toEqual([['job.join-chats']]);
    expect(t.jobs.get(t.mine)?.action.type).toBe('message');
  });

  it('switches off in its job’s chats what is switched off in the chat, on create and on edit', async () => {
    const t = await setup('approve');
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
    const t = await setup();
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
    const t = await setup('approve');
    const command = `cat ${patchHomeOf(daemon!.metaStore)}/local.key`;
    const at = { hostId: 'd1', folder: t.folder, command };
    const script = await create(t, chatAuth(t.me), { action: { type: 'script', ...at } });
    expect([script.statusCode, script.json().error]).toEqual([403, 'host_keys']);
    const gate = await t.call(chatAuth(t.me), 'PATCH', `/internal/jobs/${t.ordinary}`, {
      gate: at,
    });
    expect([gate.statusCode, gate.json().error]).toEqual([403, 'host_keys']);
    // Nobody can allow it, so nobody is asked.
    expect(t.asked()).toEqual([]);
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
  it('moves the caller’s call to the one chat the name means', async () => {
    const t = await setup();
    const res = await t.call(chatAuth(t.me), 'POST', '/internal/switch_call', { chat: 'by name' });
    expect(res.statusCode).toBe(200);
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

  it('a chat acts on its own tabs, and on another chat’s with a person’s leave', async () => {
    const close = (t: World, tabId: string) =>
      t.call(chatAuth(t.me), 'POST', '/internal/browser/close', { tabId });
    const no = await setup('deny');
    expect((await close(no, 'tab-theirs')).statusCode).toBe(403);
    expect((await close(no, 'tab-mine')).statusCode).toBe(200);
    expect(no.asked()).toEqual([['chat.change']]);
    expect(no.closed).toEqual(['tab-mine']);
    await app?.close();
    daemon?.shutdown();
    const yes = await setup('approve');
    expect((await close(yes, 'tab-theirs')).statusCode).toBe(200);
    expect(yes.closed).toEqual(['tab-theirs']);
  });

  it('shows the downloads of a tab it was allowed', async () => {
    const t = await setup('approve');
    const res = await t.call(chatAuth(t.me), 'POST', '/internal/browser/downloads', {
      tabId: 'tab-theirs',
    });
    expect(res.json().downloads).toHaveLength(1);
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
});

describe('a chat and those related to it', () => {
  type Door = [method: Method, url: (id: string) => string, body?: (id: string) => object];
  const CHANGES: Array<[name: string, needs: ActionId, ...door: Door]> = [
    ['change model', 'chat.change', 'POST', (id) => `/chats/${id}/model`, () => ({ model: 'm' })],
    ['turn off', 'chat.change', 'POST', (id) => `/chats/${id}/disable`, () => ({ disabled: true })],
    ['resume now', 'chat.change', 'POST', (id) => `/chats/${id}/resume-now`],
    ['continue', 'chat.change', 'POST', (id) => `/chats/${id}/continue-turn`],
    ['ring', 'chat.voice', 'POST', () => '/internal/call', (chatId) => ({ chatId })],
  ];
  const READS: Array<[name: string, ...door: Door]> = [
    ['files', 'GET', (id) => `/internal/files/${id}`],
    ['diagnostics', 'GET', (id) => `/internal/diag/resume/${id}`],
  ];
  const at = (t: World, [method, url, body]: Door, id: string) =>
    t.call(chatAuth(t.me), method, url(id), body?.(id));

  it.each(CHANGES)('%s asks under a restricted turn, its own chat included', async (...row) => {
    const [, needs, ...door] = row;
    const t = await setup('deny');
    t.daemon.chatState.require(t.me).restricted = true;
    for (const id of [t.me, t.child, t.stranger]) {
      expect((await at(t, door, id)).statusCode).toBe(403);
    }
    expect(t.asked()).toEqual([[needs], [needs], [needs]]);
  });

  it.each(CHANGES)('%s asks nobody in an ordinary turn of the chat itself', async (...row) => {
    const [, , ...door] = row;
    const t = await setup('deny');
    await at(t, door, t.me);
    expect(t.asked()).toEqual([]);
  });

  it.each(CHANGES.filter(([name]) => name !== 'continue'))(
    '%s asks nobody in an ordinary turn, on a related chat',
    async (...row) => {
      const [, , ...door] = row;
      const t = await setup('deny');
      await at(t, door, t.child);
      expect(t.asked()).toEqual([]);
    },
  );

  it.each(READS)('reading its %s asks nobody, restricted or not', async (_name, ...door) => {
    const t = await setup('deny');
    for (const restricted of [undefined, true] as const) {
      t.daemon.chatState.require(t.me).restricted = restricted;
      for (const id of [t.me, t.child]) await at(t, door, id);
    }
    expect(t.asked()).toEqual([]);
    expect((await at(t, door, t.stranger)).statusCode).toBe(403);
  });

  it('a restricted turn uses its own tab unasked, and a related chat’s with leave', async () => {
    const t = await setup('deny');
    t.tabs['tab-child'] = t.child;
    const close = (tabId: string) =>
      t.call(chatAuth(t.me), 'POST', '/internal/browser/close', { tabId });
    expect((await close('tab-child')).statusCode).toBe(200);
    t.daemon.chatState.require(t.me).restricted = true;
    expect((await close('tab-child')).statusCode).toBe(403);
    expect((await close('tab-mine')).statusCode).toBe(200);
    expect(t.asked()).toEqual([['chat.change']]);
    expect(t.closed).toEqual(['tab-child', 'tab-mine']);
  });

  it.each([
    ['/internal/spawn', false],
    ['/internal/spawn', true],
    ['/internal/delegate', false],
    ['/internal/delegate', true],
  ] as const)(
    'what a turn starts by %s is restricted as the turn is: %s',
    async (url, restricted) => {
      const t = await setup();
      // The turn, not the chat: a person made the chat itself.
      const prompt = { chatId: t.me, message: 'go on', localId: 'turn' };
      await t.daemon.intake.sendInput({ ...prompt, origin: 'machine', restricted });
      expect(t.daemon.permissionMode.restrictedNow(t.me)).toBe(restricted);
      const res = await t.call(chatAuth(t.me), 'POST', url, { folder: t.folder, prompt: 'go' });
      expect(res.statusCode, res.body).toBe(200);
      const { id, chatId } = res.json<{ id?: string; chatId?: string }>();
      const child = (id ?? chatId)!;
      expect(t.daemon.permissionMode.restrictedNow(child)).toBe(restricted);
      expect(t.daemon.metaStore.read(child)?.restricted ?? false).toBe(restricted);
    },
  );

  it('a restricted turn stops an agent unasked only while such a turn’s is all its work', async () => {
    const t = await setup('deny');
    const me = t.daemon.chatState.require(t.me);
    const post = (url: string, body: object) =>
      t.call(chatAuth(t.me), 'POST', `/internal/delegate${url}`, body);
    const start = async (restricted: true | undefined) => {
      me.restricted = restricted;
      const res = await post('', { prompt: 'go' });
      expect(res.statusCode).toBe(200);
      return res.json<{ id: string }>().id;
    };
    const ordinary = await start(undefined);
    const followed = await start(true);
    const outsides = await start(true);
    // As an ordinary turn sends it: an agent's report may have made its parent's own turn restricted by now.
    const more = { chatId: followed, message: 'and this', localId: 'more' };
    await t.daemon.intake.sendInput({ ...more, origin: 'machine', restricted: false });
    for (const id of [ordinary, followed]) {
      expect((await post('/stop', { id })).statusCode).toBe(403);
    }
    expect(t.asked()).toEqual([['chat.stop'], ['chat.stop']]);
    expect((await post('/stop', { id: outsides })).statusCode).toBe(200);
    expect((await post('/stop', { id: t.stranger })).json().stopped).toBe(false);
  });
});

describe('a refusal from the server', () => {
  it('reaches the agent as a 403 with the server’s words, on a read and on a spawn', async () => {
    const t = await setup();
    const words = 'Reading chat x is not allowed.';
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
  it.each([['/internal/spawn', 404]] as const)(
    '%s answers folder_not_found with the status it always did',
    async (url, status) => {
      const t = await setup();
      for (const headers of [chatAuth(t.me), HOST]) {
        const res = await t.call(headers, 'POST', url, { folder: join(t.folder, 'no-such') });
        expect(res.json().error).toBe('folder_not_found');
        expect(res.statusCode).toBe(status);
        expect(res.json().message).toContain('no-such');
      }
    },
  );
});
