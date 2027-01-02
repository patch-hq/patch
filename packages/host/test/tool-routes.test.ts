// A tool switched off for a chat is off for the chat's shell too: the socket refuses the requests the tool
// makes, whoever in the chat sends them (spec/02 § Tools switched off).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import pino from 'pino';
import { patchToolId, type ToolGroup } from '@patch/wire';
import type { RouteDef } from '@patch/wire/control';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { refuseSwitchedOff, TOOL_DOORS } from '../src/control/toolRoutes.js';
import { buildPatchToolsServer } from '../src/mcp/assembly.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { RateLimiter } from '../src/rate-limit.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { withSessions } from './support/sessions.js';

type Sent = { entry: RouteDef; input: { query?: unknown; body?: unknown } };
const sent = vi.hoisted(() => [] as unknown[]) as Sent[];
vi.mock('../src/mcp/transport.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  routeRequest: async (_socket: string, _bearer: string, entry: RouteDef, input: Sent['input']) => {
    sent.push({ entry, input });
    return { decisions: [], tabs: [] };
  },
}));

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
});

const PERSON_KEY = 'a-person';

/** A chat with `off` switched off, and a way to call the socket as it. */
async function chatWithout(
  off: string[],
  opts: { subagent?: true; groupsOff?: ToolGroup[]; rateLimiter?: RateLimiter } = {},
) {
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-tool-routes-'))),
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
  });
  daemon = d;
  if (opts.groupsOff) d.harnessConfig = { agentToolGroupsOff: opts.groupsOff };
  const chatId = await d.spawner.spawn({
    folder: realpathSync(mkdtempSync(join(tmpdir(), 'patch-tool-routes-folder-'))),
    disabledTools: off.map(patchToolId),
    ...(opts.subagent ? { subagent: { parentChatId: 'parent', label: 'helper' } } : {}),
  });
  const reached: string[] = [];
  const reach = (what: string) => async () => {
    reached.push(what);
    return { status: 200, body: {} };
  };
  const a = await buildControl(
    testControlDeps({
      localKey: PERSON_KEY,
      daemon: d,
      serverApi: reach('server') as never,
      sendToViaServer: reach('send-to') as never,
      timers: reach('timers') as never,
      screens: reach('screens') as never,
      ...(opts.rateLimiter ? { rateLimiter: opts.rateLimiter } : {}),
    }),
  );
  app = a;
  const post = async (url: string, payload: object, headers = chatAuth(chatId)) => {
    const res = await a.inject({ method: 'POST', url, headers, payload });
    return [res.statusCode, (res.json() as { error?: string } | null)?.error];
  };
  return { post, reached };
}

const REFUSED = [403, 'forbidden'];
const relayed = (path: string) => ({ method: 'POST', path, body: { message: 'm' } });

describe('a switched-off tool', () => {
  it('is refused on its route and through the relay, however the path is written; a person is not', async () => {
    const t = await chatWithout(['patch_send_to']);
    const send = { chatId: 'other', message: 'm' };
    expect(await t.post('/internal/send-to', send)).toEqual(REFUSED);
    for (const path of [
      '/api/chats/other/send-to',
      '/api/chats/other/send%2Dto?x=1',
      '/api/hosts/../chats/other/send-to',
      '/api/threads/manager/send-to',
    ]) {
      expect(await t.post('/server-api', relayed(path)), path).toEqual(REFUSED);
    }
    expect(t.reached).toEqual([]);

    await t.post('/server-api', relayed('/api/chats/other/stop'));
    const person = { authorization: `Bearer ${PERSON_KEY}` };
    await t.post('/server-api', relayed('/api/chats/other/send-to'), person);
    expect(t.reached).toEqual(['server', 'server']);
  });

  it('is told apart from the tools it shares a route with', async () => {
    const t = await chatWithout(['patch_set_timer']);
    // A query does not speak for the body.
    const set = await t.post('/internal/timers?action=list', { action: 'set', seconds: 5 });
    expect(set).toEqual(REFUSED);
    expect(t.reached).toEqual([]);
    await t.post('/internal/timers', { action: 'list' });
    expect(t.reached).toEqual(['timers']);
  });

  it('is refused when its group is off for every agent', async () => {
    const t = await chatWithout([], { groupsOff: ['screens'] });
    expect(await t.post('/internal/screens', { action: 'list' })).toEqual(REFUSED);
    await t.post('/internal/screens', { action: 'tv_status' });
    expect(t.reached).toEqual(['screens']);
  });

  it('is refused to a sub-agent that was not given it', async () => {
    const t = await chatWithout(['patch_spawn'], { subagent: true });
    expect(await t.post('/internal/spawn', { prompt: 'p' })).toEqual(REFUSED);
    expect(await t.post('/server-api', relayed('/api/chats'))).toEqual(REFUSED);
    expect(await t.post('/internal/notify', { message: 'm' })).toEqual(REFUSED);
    // What a person would see or hear is the parent's to show them.
    expect(await t.post('/internal/screens', { action: 'show' })).toEqual(REFUSED);
    expect(await t.post('/internal/timers', { action: 'set', seconds: 5 })).toEqual(REFUSED);
  });
});

describe('a tool’s rate limit', () => {
  it('counts every way a chat makes the request, and nothing a person does', async () => {
    const rateLimiter = new RateLimiter({ windowMs: 60_000, max: 1, now: () => 1 });
    const t = await chatWithout([], { rateLimiter });
    const spawn = relayed('/api/chats');
    expect((await t.post('/server-api', spawn))[0]).toBe(200);
    expect((await t.post('/server-api', spawn))[0]).toBe(429);
    expect((await t.post('/internal/spawn', { prompt: 'p' }))[0]).toBe(429);
    expect((await t.post('/server-api', relayed('/api/chats/other/send-to')))[0]).toBe(200);
    const person = { authorization: `Bearer ${PERSON_KEY}` };
    for (let i = 0; i < 2; i++) expect((await t.post('/server-api', spawn, person))[0]).toBe(200);
  });
});

/** Arguments for the tools that need some to make their request. */
const ARGS: Record<string, object> = {
  patch_ask_human: { task: 't' },
  patch_call: { message: 'why' },
  patch_loop: { every: '1h' },
};
const tools = (
  buildPatchToolsServer({
    hostSocketPath: '/dev/null',
    chatToken: 't',
    branchId: 'b',
    toolset: 'catalogue',
  }) as unknown as {
    _registeredTools: Record<
      string,
      { handler: (args: object, extra: object) => Promise<unknown> }
    >;
  }
)._registeredTools;
const ALL = Object.keys(tools).map(patchToolId);

describe('the table of what each tool asks for', () => {
  it('has every tool and no other', () => {
    expect(Object.keys(TOOL_DOORS).sort()).toEqual(Object.keys(tools).sort());
  });

  it.each(Object.keys(tools))('%s is listed at the requests it makes', async (name) => {
    sent.length = 0;
    // What a tool makes of the empty answer is not what is looked at here.
    await tools[name]!.handler(ARGS[name] ?? {}, {}).catch(() => undefined);
    expect(sent).not.toEqual([]);
    const others = ALL.filter((id) => id !== patchToolId(name));
    for (const { entry, input } of sent) {
      const req = {
        method: entry.method,
        routeOptions: { url: entry.path },
        query: input.query,
        body: input.body,
      } as unknown as FastifyRequest;
      expect(() => refuseSwitchedOff(req, ALL)).toThrow(name);
      expect(() => refuseSwitchedOff(req, others)).not.toThrow();
    }
  });

  it('names the server’s routes as the server does', () => {
    const table = readFileSync(
      new URL('../../server/src/caller/routes.ts', import.meta.url),
      'utf8',
    );
    const named = Object.values(TOOL_DOORS)
      .flat()
      .map((door) => (typeof door === 'object' && 'when' in door ? door.route : door))
      .filter((route) => typeof route === 'string');
    expect(named.filter((route) => !table.includes(`'${route}':`))).toEqual([]);
  });
});
