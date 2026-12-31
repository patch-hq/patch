// Who may call which route (packages/server/src/caller): every route is in one
// table, each kind of caller is admitted and refused by it, and a host's
// requests through its link run as that host.

import { buildControl } from '../../host/src/control/app.js';
import { testControlDeps } from '../../host/test/helpers/controlDeps.js';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import { mintSurfaceCredential } from '@patch/auth';
import {
  NEEDS_PERSON_ERROR,
  needsPerson,
  SENSITIVE_ACTIONS_PROTOCOL,
  VOICE_APP_FORBIDDEN,
  type WireEvent,
} from '@patch/wire';
import {
  accessOf,
  registerCallerAuthority,
  registeredRoutes,
  routeKey,
} from '../src/caller/authority.js';
import { SURFACE_SCOPES, type Scope } from '../src/caller/caller.js';
import { ROUTES, type RouteAccess } from '../src/caller/routes.js';
import { authed, called, hostAuthed, surfaceAuthed } from '../src/http/authed.js';
import { callerRig } from './helpers/caller-rig.js';
import { hostSnapshot } from './support/turn-facts.js';

type Rig = Awaited<ReturnType<typeof callerRig>>;
type Headers = { authorization: string };

describe('the route table', () => {
  let rig: Rig;
  beforeAll(async () => {
    rig = await callerRig();
  });
  afterAll(() => rig.close());

  it('has no entry for a route that is not registered', async () => {
    await rig.app.ready();
    const routes = registeredRoutes(rig.app);
    expect(Object.keys(ROUTES).filter((key) => !routes.has(key))).toEqual([]);
    expect(() => registeredRoutes(Fastify())).toThrow('registerCallerAuthority was not called');
  });

  it('refuses to start a server with a route that has no entry, naming the line to add', async () => {
    const app = Fastify();
    registerCallerAuthority(app, rig.registry);
    app.get('/api/healthz', async () => ({}));
    app.post('/api/brand-new/:id', async () => ({}));
    app.route({ method: ['GET', 'PUT'], url: '/api/another', handler: async () => ({}) });
    await expect(app.ready()).rejects.toThrow(
      "3 route(s) have no entry saying who may call them. Add `'POST /api/brand-new/:id': [...]` to packages/server/src/caller/routes.ts. " +
        "Add `'GET /api/another': [...]` to packages/server/src/caller/routes.ts. " +
        "Add `'PUT /api/another': [...]` to packages/server/src/caller/routes.ts.",
    );
  });

  it('refuses to start a server whose table admits a host its handler does not take', async () => {
    const start = async (handler: ReturnType<typeof authed>) => {
      const app = Fastify();
      registerCallerAuthority(app, rig.registry);
      app.get('/api/hosts', handler);
      await app.ready();
    };
    await expect(start(authed(rig.registry, () => ({})))).rejects.toThrow(
      'admits a host to GET /api/hosts, whose handler takes none',
    );
    await expect(start(called(() => ({})))).resolves.toBeUndefined();
  });

  it('refuses to start a server whose table opens to agents what a surface does as itself', async () => {
    const start = async (method: 'post' | 'get', path: string) => {
      const app = Fastify();
      registerCallerAuthority(app, rig.registry);
      app[method](
        path,
        surfaceAuthed(rig.registry, () => ({})),
      );
      await app.ready();
    };
    await expect(start('get', '/api/reports')).rejects.toThrow('opens GET /api/reports to agents');
    await expect(start('post', '/api/voice/token')).resolves.toBeUndefined();
  });

  it.each([
    ['GET /api/hosts', ['account', 'host']],
    ['POST /api/issue-reports', ['person']],
  ])(
    'refuses to start a server whose table opens %s without saying what an agent may do',
    async (route, scopes) => {
      const table = ROUTES as Record<string, unknown>;
      const stated = table[route];
      table[route] = scopes;
      try {
        const app = Fastify();
        registerCallerAuthority(app, rig.registry);
        await expect(app.ready()).rejects.toThrow(
          `${route} without saying what an agent may do there`,
        );
      } finally {
        table[route] = stated;
      }
    },
  );

  it('a `/*` entry covers the routes beneath it, and nothing covers the whole server', () => {
    expect(accessOf('GET', '/app/assets/index.js')).toBe('public');
    expect(accessOf('GET', '/api/padx/:id/:link/f/deep/file.png')).toBe('public');
    expect(accessOf('POST', '/app/assets/index.js')).toBeUndefined();
    expect(accessOf('GET', '/nowhere')).toBeUndefined();
    expect(accessOf('GET', '/nowhere/at/all')).toBeUndefined();
  });

  it('answers HEAD as it answers GET', async () => {
    expect(routeKey('HEAD', '/api/chats')).toBe('GET /api/chats');
    const head = await rig.app.inject({ method: 'HEAD', url: '/api/chats' });
    expect(head.statusCode).toBe(401);
  });

  it('leaves a path that matches no route to the not-found handler', async () => {
    const res = await rig.app.inject({ method: 'GET', url: '/api/no-such-thing' });
    expect(res.statusCode).toBe(404);
  });
});

describe('each kind of caller', () => {
  let rig: Rig;
  const call = (headers: Headers | undefined, method: string, url: string, payload?: object) =>
    rig.app.inject({
      method: method as 'GET',
      url,
      ...(headers ? { headers } : {}),
      ...(payload ? { payload } : {}),
    });
  beforeAll(async () => {
    rig = await callerRig();
  });
  afterAll(() => rig.close());

  it('nobody: public routes answer, the rest say unauthenticated', async () => {
    expect((await call(undefined, 'GET', '/api/healthz')).statusCode).toBe(200);
    const refused = await call(undefined, 'GET', '/api/chats');
    expect(refused.statusCode).toBe(401);
    expect(refused.json()).toEqual({ error: 'unauthenticated' });
    const forged = await call({ authorization: 'Bearer not-a-credential' }, 'GET', '/api/chats');
    expect(forged.statusCode).toBe(401);
    const madeUp = await call({ authorization: 'Internal made-up-ticket' }, 'GET', '/api/chats');
    expect(madeUp.statusCode).toBe(401);
  });

  it('an expired credential is told it expired, and still reaches a public route', async () => {
    rig.registry.upsertSurface({
      surfaceId: 'srf-old',
      surfaceKind: 'web',
      label: 'old',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: rig.user.privateKey,
      surfaceId: 'srf-old',
      surfaceKind: 'web',
      label: 'old',
      now: 1_000,
      expiresAt: 2_000,
    });
    const old = { authorization: `Bearer ${jwt}` };
    const refused = await call(old, 'GET', '/api/chats');
    expect(refused.statusCode).toBe(401);
    expect(refused.json()).toEqual({ error: 'credential expired' });
    expect((await call(old, 'GET', '/api/healthz')).statusCode).toBe(200);
  });

  it('a revoked surface is nobody', async () => {
    const web = await rig.surface('web', 'srf-gone');
    rig.registry.revokeSurface('srf-gone');
    expect((await call(web, 'GET', '/api/chats')).statusCode).toBe(401);
  });

  it("a person's app: the account's API and minting", async () => {
    const web = await rig.surface('web');
    expect((await call(web, 'GET', '/api/chats')).statusCode).toBe(200);
    const minted = await call(web, 'POST', '/api/devices', { label: 'Kitchen', kind: 'screen' });
    expect(minted.statusCode).toBe(200);
    const refused = await call(web, 'GET', '/api/server-move/manifest');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: 'forbidden' });
  });

  it("a screen: what its page does, and nothing else of the account's API", async () => {
    const screen = await rig.surface('screen');
    await rig.surface('web', 'srf-other');
    expect((await call(screen, 'GET', '/api/chats')).statusCode).toBe(200);
    for (const [method, url, payload] of [
      ['POST', '/api/devices', { label: 'Another', kind: 'screen' }],
      ['POST', '/api/auth/pair/start', {}],
      ['POST', '/api/auth/daemon/join/start', {}],
      ['POST', '/api/auth/revoke', { id: 'srf-other' }],
      ['GET', '/api/auth/signin/pending', undefined],
      ['POST', '/api/auth/signin/s1/deny', {}],
      ['POST', '/api/chats', {}],
      ['POST', '/api/chats/c1/send-to', { message: 'hi' }],
      ['GET', '/api/chats/search', undefined],
      ['GET', '/api/settings/shared', undefined],
      ['PATCH', '/api/settings', {}],
      ['GET', '/api/jobs', undefined],
      ['POST', '/api/jobs', {}],
      ['GET', '/api/hosts', undefined],
    ] as const) {
      const refused = await call(screen, method, url, payload);
      expect(refused.statusCode, `${method} ${url}`).toBe(403);
      expect(refused.json()).toEqual({ error: 'forbidden' });
    }
    expect(rig.registry.isSurfaceRevoked('srf-other')).toBe(false);
  });

  it('a CLI sign-in: the account, but no hook, webhook grant, code, device or server move', async () => {
    const cli = await rig.surface('terminal');
    await rig.surface('web', 'srf-lost');
    expect((await call(cli, 'GET', '/api/chats')).statusCode).toBe(200);
    expect((await call(cli, 'GET', '/api/hooks')).statusCode).toBe(200);
    for (const [method, url, route] of [
      ['POST', '/api/hooks', 'POST /api/hooks'],
      ['PATCH', '/api/hooks/h1', 'PATCH /api/hooks/:id'],
      ['DELETE', '/api/hooks/h1', 'DELETE /api/hooks/:id'],
      ['POST', '/api/hooks/h1/enable', 'POST /api/hooks/:id/enable'],
      ['POST', '/api/hooks/h1/disable', 'POST /api/hooks/:id/disable'],
      ['PUT', '/api/jobs/j1/outside-access', 'PUT /api/jobs/:id/outside-access'],
      ['POST', '/api/addresses/a1/arm-handshake', 'POST /api/addresses/:id/arm-handshake'],
      ['POST', '/api/auth/pair/start', 'POST /api/auth/pair/start'],
      ['POST', '/api/auth/signin/s1/approve', 'POST /api/auth/signin/:id/approve'],
      ['GET', '/api/auth/signin/pending', 'GET /api/auth/signin/pending'],
      ['POST', '/api/auth/signin/s1/deny', 'POST /api/auth/signin/:id/deny'],
      ['POST', '/api/auth/daemon/pair/start', 'POST /api/auth/daemon/pair/start'],
      ['POST', '/api/auth/daemon/join/start', 'POST /api/auth/daemon/join/start'],
      ['POST', '/api/devices', 'POST /api/devices'],
      ['POST', '/api/server-move', 'POST /api/server-move'],
      ['POST', '/api/server-move/confirm', 'POST /api/server-move/confirm'],
      ['POST', '/api/server-move/cancel', 'POST /api/server-move/cancel'],
      // What the person pressed, answered or said is theirs to say, as is what reaches an issue.
      ['POST', '/api/pads/p1/send', 'POST /api/pads/:id/send'],
      ['POST', '/api/views/v1/marks', 'POST /api/views/:id/marks'],
      ['POST', '/api/views/v1/send', 'POST /api/views/:id/send'],
      ['POST', '/api/chats/c1/decisions/d1', 'POST /api/chats/:id/decisions/:decisionId'],
      [
        'POST',
        '/api/chats/c1/artifact/a1/action',
        'POST /api/chats/:chatId/artifact/:artifactId/action',
      ],
      [
        'POST',
        '/api/chats/c1/artifact/a1/auto',
        'POST /api/chats/:chatId/artifact/:artifactId/auto',
      ],
      ['PUT', '/api/chats/c1/artifact/a1/auto', 'PUT /api/chats/:chatId/artifact/:artifactId/auto'],
      ['POST', '/api/voice/note', 'POST /api/voice/note'],
      ['POST', '/api/calls/command', 'POST /api/calls/command'],
      ['POST', '/api/voice/direct/turn', 'POST /api/voice/direct/turn'],
      ['PUT', '/api/issue-reporting', 'PUT /api/issue-reporting'],
      ['POST', '/api/issue-reports', 'POST /api/issue-reports'],
      // What lets agents do more on a computer is a person's to turn on.
      ['POST', '/api/chats/c1/trust-folder', 'POST /api/chats/:id/trust-folder'],
      ['PUT', '/api/browser-use/host-a/screen-mode', 'PUT /api/browser-use/:hostId/screen-mode'],
      [
        'POST',
        '/api/browser-use/host-a/open-permission',
        'POST /api/browser-use/:hostId/open-permission',
      ],
    ] as const) {
      const refused = await call(cli, method, url, {});
      expect(refused.statusCode, route).toBe(403);
      expect(refused.json()).toEqual({
        error: NEEDS_PERSON_ERROR,
        message: `${route} needs a person in the Patch app: a CLI or local sign-in cannot do this`,
      });
    }
    // `patch surfaces revoke` and `patch hosts remove` still work.
    const revoked = await call(cli, 'POST', '/api/auth/revoke', { id: 'srf-lost' });
    expect(revoked.statusCode).toBe(200);
  });

  it("a local credential is a file too: an app's kind, but refused every route a person's word opens", async () => {
    const local = await rig.surface('web', 'local-checks');
    expect((await call(local, 'GET', '/api/chats')).statusCode).toBe(200);
    const persons = Object.entries<RouteAccess>(ROUTES).flatMap(([key, access]) => {
      if (typeof access === 'string') return [];
      const scopes: readonly Scope[] = 'agent' in access ? access.scopes : access;
      return scopes.every((scope) => scope === 'mint' || scope === 'person') ? [key] : [];
    });
    expect(persons).toContain('POST /api/devices');
    for (const key of persons) {
      const [method, url] = key.split(' ') as [string, string];
      const refused = await call(local, method, url, {});
      expect(refused.statusCode, key).toBe(403);
      expect(refused.json(), key).toMatchObject({ error: NEEDS_PERSON_ERROR });
    }
  });

  it('a server move starts and is confirmed from an app that may mint, not from a screen', async () => {
    const screen = await rig.surface('screen');
    for (const url of ['/api/server-move', '/api/server-move/confirm']) {
      const refused = await call(screen, 'POST', url, { targetHostId: 'host-a' });
      expect(refused.statusCode, url).toBe(403);
      expect(refused.json()).toEqual({ error: 'forbidden' });
      expect(accessOf('POST', url)).toMatchObject({ scopes: ['mint'] });
    }
    // Admitted, and answered by the handler.
    const web = await rig.surface('web');
    expect((await call(web, 'POST', '/api/server-move', {})).statusCode).toBe(400);
  });

  it("only a person's app holds the scopes that need one", () => {
    const holding = (scope: Scope) =>
      Object.entries(SURFACE_SCOPES)
        .filter(([, scopes]) => scopes.includes(scope))
        .map(([kind]) => kind);
    expect(holding('person').sort()).toEqual(['desktop', 'mobile', 'web']);
    expect(holding('mint').sort()).toEqual(['desktop', 'mobile', 'web']);
  });

  it('a voice device or a TV: its own endpoints only', async () => {
    const tv = await rig.surface('tv');
    const speaker = await rig.surface('voice-device');
    const timers = await call(tv, 'POST', '/api/timers', { action: 'list' });
    expect([200, 400, 409]).toContain(timers.statusCode);
    for (const [device, method, url] of [
      [tv, 'GET', '/api/chats'],
      [speaker, 'GET', '/api/chats'],
      [speaker, 'POST', '/api/timers'],
    ] as const) {
      const refused = await call(device, method, url);
      expect(refused.statusCode, `${method} ${url}`).toBe(403);
      expect(refused.json()).toEqual({ error: 'forbidden' });
    }
  });

  it('Patch Voice: its calls and reads, and nothing of jobs or hooks', async () => {
    const voice = await rig.surface('voice-app');
    expect((await call(voice, 'GET', '/api/chats')).statusCode).toBe(200);
    expect((await call(voice, 'GET', '/api/auth/me')).statusCode).toBe(200);
    for (const [method, url] of [
      ['GET', '/api/jobs'],
      ['POST', '/api/jobs'],
      ['GET', '/api/jobs/j1'],
      ['PATCH', '/api/jobs/j1'],
      ['DELETE', '/api/jobs/j1'],
      ['POST', '/api/jobs/j1/run'],
      ['POST', '/api/jobs/gate-test'],
      ['GET', '/api/hooks'],
      ['POST', '/api/hooks'],
      ['GET', '/api/hooks/h1'],
      ['PATCH', '/api/hooks/h1'],
      ['DELETE', '/api/hooks/h1'],
      ['POST', '/api/hooks/check'],
      ['POST', '/api/timers'],
      ['POST', '/api/devices'],
    ] as const) {
      const refused = await call(voice, method, url, {});
      expect(refused.statusCode, `${method} ${url}`).toBe(403);
      expect(refused.json()).toEqual(VOICE_APP_FORBIDDEN);
    }
    await rig.surface('web', 'srf-phone');
    const other = await call(voice, 'POST', '/api/auth/revoke', { id: 'srf-phone' });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual(VOICE_APP_FORBIDDEN);
  });

  it('a host with its key: what the table opens to hosts, and a named refusal for the rest', async () => {
    const host = await rig.host('host-a');
    const hosts = await call(host, 'GET', '/api/hosts');
    expect(hosts.statusCode).toBe(200);
    const me = await call(host, 'GET', '/api/auth/me');
    expect(me.json()).toMatchObject({ host: { hostId: 'host-a' } });
    expect(me.json()).not.toHaveProperty('surface');
    const refused = await call(host, 'PATCH', '/api/settings', {});
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual(needsPerson('PATCH /api/settings'));
  });

  it('a host that was removed is nobody', async () => {
    const host = await rig.host('host-gone');
    rig.registry.removeHost('host-gone');
    expect((await call(host, 'GET', '/api/hosts')).statusCode).toBe(401);
  });

  it('a route whose handler does not take the caller the table admits fails loudly', async () => {
    const app = Fastify();
    registerCallerAuthority(app, rig.registry);
    // The table opens this to surfaces too; a handler written for hosts only is a mismatch.
    app.get(
      '/api/hosts',
      hostAuthed(rig.registry, async () => ({ ok: true })),
    );
    const res = await app.inject({
      method: 'GET',
      url: '/api/hosts',
      headers: await rig.surface('web'),
    });
    expect(res.statusCode).toBe(500);
    expect(res.json().message).toContain('GET /api/hosts was reached by a surface caller');
  });
});

describe('a host through its link', () => {
  let rig: Rig;
  beforeAll(async () => {
    rig = await callerRig();
    await rig.host('host-a');
    await rig.host('host-b');
  });
  afterAll(() => rig.close());

  it('is refused what needs a person, by the route its path reaches', async () => {
    for (const [method, path, route, body] of [
      ['POST', '/api/settings/%2e%2e/auth/revoke', 'POST /api/auth/revoke', { id: 'host-b' }],
      ['POST', '/api/settings/../auth/revoke', 'POST /api/auth/revoke', { id: 'host-b' }],
      ['PATCH', '/api/settings', 'PATCH /api/settings', {}],
      ['PATCH', '/api/settings/shared', 'PATCH /api/settings/shared', {}],
      ['POST', '/api/accounts/claude-code', 'POST /api/accounts/:backendId', {}],
      ['PUT', '/api/providers/keys/openai', 'PUT /api/providers/keys/:keyId', { key: 'k' }],
      ['POST', '/api/auth/daemon/join/start', 'POST /api/auth/daemon/join/start', {}],
      ['POST', '/api/auth/pair/start', 'POST /api/auth/pair/start', {}],
      ['POST', '/api/devices', 'POST /api/devices', { label: 'x', kind: 'screen' }],
      ['POST', '/api/hooks', 'POST /api/hooks', {}],
      ['DELETE', '/api/hooks/h1', 'DELETE /api/hooks/:id', undefined],
      ['POST', '/api/jobs', 'POST /api/jobs', {}],
      // A check is a command run on a host unasked, so it is barred from whoever is barred from a draft run.
      ['POST', '/api/jobs/j1/run', 'POST /api/jobs/:id/run', { draft: {} }],
      [
        'POST',
        '/api/jobs/gate-test',
        'POST /api/jobs/gate-test',
        { gate: { hostId: 'host-a', folder: '/', command: 'true' } },
      ],
      ['POST', '/api/hosts/rename', 'POST /api/hosts/rename', {}],
      ['DELETE', '/api/memories/m1', 'DELETE /api/memories/:id', undefined],
      ['GET', '/api/chats/some-chat', 'GET /api/chats/:id', undefined],
      ['POST', '/api/chats/some-chat/disable', 'POST /api/chats/:id/disable', { disabled: true }],
      ['POST', '/api/chats/some-chat/trust-folder', 'POST /api/chats/:id/trust-folder', undefined],
      [
        'POST',
        '/api/chats/some-chat/untrust-folder',
        'POST /api/chats/:id/untrust-folder',
        undefined,
      ],
    ] as const) {
      const res = await rig.bridge('host-a', method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toEqual({
        error: NEEDS_PERSON_ERROR,
        message: `${route} needs a person on a surface: a host or an agent cannot do this`,
      });
    }
    expect(rig.registry.isRegisteredHost('host-b')).toBe(true);
  });

  it('is not its agents: what a host takes the server over with is closed to one', async () => {
    const path = '/api/server-move/keys?moveId=m1';
    const agent = await rig.bridge('host-a', 'GET', path, undefined, 'some-chat');
    expect(agent.status).toBe(403);
    expect(agent.body).toMatchObject({ error: 'never_for_agents' });
    // Nor does the host's own link open it: the call itself has to be signed (`server-move/e2e.test.ts`).
    const own = await rig.bridge('host-a', 'GET', path);
    expect(own.body).toMatchObject({ error: 'needs_host_proof' });
  });

  it('is not told apart from its agents by a host too old to say who asks, so neither is heard', async () => {
    const ask = () => rig.bridge('host-a', 'GET', '/api/hosts');
    expect((await ask()).status).toBe(200);
    const { protocol } = rig.hostLink;
    rig.hostLink.protocol = SENSITIVE_ACTIONS_PROTOCOL - 1;
    try {
      expect(await ask()).toMatchObject({ status: 403, body: { error: 'host_too_old' } });
    } finally {
      rig.hostLink.protocol = protocol;
    }
  });

  it("does not reach the local administrator's routes, nor does an agent on it", async () => {
    const path = '/api/auth/local/pair';
    expect((await rig.bridge('host-a', 'POST', path, {})).status).toBe(401);
    const agent = await rig.bridge('host-a', 'POST', path, {}, 'some-chat');
    expect(agent.status).toBe(403);
    expect(agent.body).toMatchObject({ error: 'never_for_agents' });
  });

  it('opens to a host every path its chat commands ask for, and not snooze', async () => {
    const asked: string[] = [];
    const control = await buildControl(
      testControlDeps({
        localKey: 'k',
        daemon: { chatState: { resolve: () => undefined, get: () => undefined } } as never,
        serverApi: async ({ method, path, body }) => {
          asked.push(path);
          const res = await rig.bridge('host-a', method, path, body);
          expect(res.status, path).not.toBe(403);
          return { status: res.status, body: res.body };
        },
      }),
    );
    try {
      for (const [action, payload] of [
        ['resume-now', {}],
        ['continue-turn', {}],
        ['model', { model: 'm' }],
        ['archive', { archived: true }],
        ['disable', { disabled: true }],
        ['snooze', { snoozedUntil: null }],
      ] as const) {
        await control.inject({
          method: 'POST',
          url: `/chats/no-such-chat/${action}`,
          headers: { authorization: 'Bearer k' },
          payload,
        });
      }
    } finally {
      await control.close();
    }
    // Snooze asked the server nothing, and the server would refuse a host that did.
    expect(asked.map((p) => p.split('/').at(-1))).toEqual([
      'resume-now',
      'continue-turn',
      'model',
      'archive',
      'disable',
    ]);
    const snooze = await rig.bridge('host-a', 'POST', '/api/chats/no-such-chat/snooze', {});
    expect(snooze.status).toBe(403);
  });

  it('still does what a host may do', async () => {
    const hosts = await rig.bridge('host-a', 'GET', '/api/hosts');
    expect(hosts.status).toBe(200);
    expect(hosts.body).toMatchObject({ hosts: expect.any(Array) });
    const chats = await rig.bridge('host-a', 'GET', '/api/chats?archived=include');
    expect(chats.status).toBe(200);
    expect(chats.body).toMatchObject({ chats: [] });
    const shared = await rig.bridge('host-a', 'GET', '/api/settings/shared');
    expect(shared.status).toBe(200);
    // Admitted and judged by the handler: the chat it names does not exist.
    const report = await rig.bridge('host-a', 'POST', '/api/reports/agent', {
      chatId: 'no-such-chat',
      title: 'Done',
      body: 'It is done.',
    });
    expect(report.status).toBe(404);
    const manager = await rig.bridge('host-a', 'GET', '/api/chats/thread_manager');
    expect(manager.status).toBe(404);
  });

  it('shows a host and its agent the shared settings without what they can hold', async () => {
    const account = await rig.surface('web');
    const url = 'https://ha.example.com/mcp/secret-in-url';
    const changed = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings/shared',
      headers: account,
      payload: {
        claudeSettingsJson: JSON.stringify({ env: { TOKEN: 'secret-in-env' } }),
        harnessMcpServers: [
          {
            name: 'files',
            enabled: true,
            voice: false,
            voiceOff: [],
            command: 'run-files',
            args: ['--key', 'secret-in-args'],
            env: { TOKEN: 'secret-in-server-env' },
          },
          { name: 'home', enabled: true, voice: false, voiceOff: [], url },
        ],
      },
    });
    expect(changed.statusCode).toBe(200);
    const signIn = await rig.app.inject({
      method: 'PUT',
      url: '/api/mcp-token',
      headers: account,
      payload: { url, value: 'secret-token' },
    });
    expect(signIn.statusCode).toBe(200);

    const bridged = await rig.bridge('host-a', 'GET', '/api/settings/shared');
    const direct = await rig.app.inject({
      url: '/api/settings/shared',
      headers: await rig.host('host-a'),
    });
    for (const seen of [JSON.stringify(bridged.body), direct.body]) {
      expect(seen).not.toMatch(/secret-|run-files|ha\.example\.com/);
      expect(seen).toContain('files');
    }
    // The person still reads what they wrote.
    const own = await rig.app.inject({ url: '/api/settings/shared', headers: account });
    expect(own.body).toContain('secret-in-env');
    expect(own.body).toContain(url);
  });

  it("admits a host to another host's log and browser, as to its own", async () => {
    // Neither host is connected: only the answer to the asking host's own request goes out.
    const sendTo = rig.hostLink.sendTo.bind(rig.hostLink);
    rig.hostLink.sendTo = (hostId, surfaceId, event) =>
      event.type === 'patch.api.response' && sendTo(hostId, surfaceId, event);
    try {
      for (const hostId of ['host-a', 'host-b']) {
        for (const [method, path] of [
          ['GET', `/api/hosts/${hostId}/log`],
          ['POST', `/api/browser-use/${hostId}/stop`],
        ] as const) {
          // Admitted, and the answer is the host's (neither is connected here).
          const res = await rig.bridge('host-a', method, path);
          expect(res.status, path).not.toBe(403);
          expect(res.status, path).not.toBe(401);
        }
      }
    } finally {
      rig.hostLink.sendTo = sendTo;
    }
  });

  it('answers a request it cannot read, and one from no host', async () => {
    const bad = await rig.bridge('host-a', 'TRACE', '/api/hosts');
    expect(bad.status).toBe(400);
    const before = rig.hostLink.sent.length;
    await rig.hostLink.emit(
      { type: 'patch.api.request', requestId: 'nobody', method: 'GET', path: '/api/hosts' },
      null as unknown as string,
    );
    expect(rig.hostLink.sent.length).toBe(before);
  });
});

describe('a person at one computer, on a chat on another', () => {
  it('resumes it, continues it and changes its model, asking its own host and no other', async () => {
    const rig = await callerRig({ hostAnswerWaitMs: 10 });
    try {
      for (const id of ['host-a', 'host-b']) await rig.host(id);
      rig.hostLink.addOnlineHost('host-b');
      const from = (event: object) => rig.hostLink.emit(event as WireEvent, 'host-b');
      await from({ type: 'chat.spawned', hostId: 'host-b', chatId: 'on-b', folder: '/tmp/chat' });
      const failed = { failed: { code: 'sdk_error', message: 'failed' } };
      await from(hostSnapshot('on-b', failed, 'host-b'));
      for (const [action, body, frame, status] of [
        ['resume-now', undefined, 'chat.resume_now_request', 200],
        ['continue-turn', undefined, 'chat.continue_request', 200],
        // Nobody plays host-b, so its answer never comes; what it was asked is what matters here.
        ['model', { model: 'claude-x' }, 'chat.model_request', 504],
      ] as const) {
        const res = await rig.bridge('host-a', 'POST', `/api/chats/on-b/${action}`, body);
        expect(res.status, action).toBe(status);
        // `send` routes by the chat, so only its own host is asked.
        const asked = rig.hostLink.sent.filter((s) => s.event.type === frame);
        expect(asked, action).toMatchObject([{ event: { chatId: 'on-b' } }]);
        expect(asked[0]!.hostId, action).toBeUndefined();
      }
    } finally {
      await rig.close();
    }
  });
});

describe('a request nobody has signed', () => {
  let rig: Rig;
  beforeAll(async () => {
    rig = await callerRig();
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(() => rig.close());

  it('is refused before its body is read', async () => {
    const { port } = rig.app.server.address() as AddressInfo;
    // A body far too large to hold, of which not one byte is sent.
    const req = request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/pads',
      headers: { 'content-type': 'application/json', 'content-length': 2 ** 40 },
    });
    const status = await new Promise((resolve, reject) => {
      req.on('response', (res) => resolve(res.statusCode));
      req.on('error', reject);
      req.flushHeaders();
    });
    req.destroy();
    expect(status).toBe(401);
  });
});
