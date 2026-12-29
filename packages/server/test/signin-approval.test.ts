// Sign-in by approval from another device (spec/10 § Surface linking):
// request → allow on a signed-in surface (reveals a code) → type it → credential.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { SignInContext } from '@patch/wire';
import type { FastifyInstance } from 'fastify';
import { buildAll } from '../src/app.js';
import { Registry, TERMINALS_RECORDED_FILE } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { SignInRequestStore, SIGNIN_REQUEST_TTL_MS } from '../src/signin-requests.js';

const CTX: SignInContext = { relation: 'unknown', requestedAt: 1000, note: 'test' };

describe('sign-in by approval', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-signin-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(41));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-a', surfaceKind: 'web', label: 'mac', issuedAt: 1 });
    const built = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
    });
    const { app } = built;
    const resolved: { id: string; outcome?: string }[] = [];
    const sendToAll = built.connections.sendToAll.bind(built.connections);
    built.connections.sendToAll = (event) => {
      if (event.type === 'signin.resolved') resolved.push({ id: event.id, outcome: event.outcome });
      return sendToAll(event);
    };
    const bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-a',
      surfaceKind: 'web',
      label: 'mac',
    });
    const auth = { authorization: `Bearer ${bearer}` };
    return { app, registry, auth, resolved };
  }

  it('tells every surface how the request ended: approved, then signed in', async () => {
    const { app, auth, resolved } = await setup();
    try {
      const ask = async (deviceId: string) =>
        (
          await app.inject({
            method: 'POST',
            url: '/api/auth/signin/request',
            payload: { clientType: 'surface-web', deviceId, label: 'Chrome on Mac' },
          })
        ).json() as { id: string; secret: string };
      const first = await ask('device-o');
      const second = await ask('device-o');
      expect(resolved).toEqual([{ id: first.id, outcome: 'superseded' }]);

      const approve = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${second.id}/approve`,
        headers: auth,
      });
      const { code } = approve.json() as { code: string };
      await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${second.id}/redeem`,
        payload: { secret: second.secret, code },
      });
      expect(resolved.slice(1)).toEqual([
        { id: second.id, outcome: 'approved' },
        { id: second.id, outcome: 'signed-in' },
      ]);

      const third = await ask('device-p');
      await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${third.id}/deny`,
        headers: auth,
      });
      expect(resolved.at(-1)).toEqual({ id: third.id, outcome: 'denied' });
    } finally {
      await app.close();
    }
  });

  it('the asking device cancelling withdraws the request and closes it everywhere', async () => {
    const { app, auth, resolved } = await setup();
    try {
      const req = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-web', deviceId: 'device-c', label: 'Chrome on Mac' },
        })
      ).json() as { id: string; secret: string };
      await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${req.id}/approve`,
        headers: auth,
      });
      const wrong = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${req.id}/cancel`,
        payload: { secret: 'not-the-secret' },
      });
      expect(wrong.statusCode).toBe(404);
      const bad = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${req.id}/cancel`,
        payload: {},
      });
      expect(bad.statusCode).toBe(400);
      const ok = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${req.id}/cancel`,
        payload: { secret: req.secret },
      });
      expect(ok.statusCode).toBe(200);
      expect(resolved.at(-1)).toEqual({ id: req.id, outcome: 'denied' });
      const pending = await app.inject({
        method: 'GET',
        url: '/api/auth/signin/pending',
        headers: auth,
      });
      expect((pending.json() as { requests: unknown[] }).requests).toEqual([]);
      const state = await app.inject({
        method: 'GET',
        url: `/api/auth/signin/${req.id}/state`,
        headers: { 'x-signin-secret': req.secret },
      });
      expect(state.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('request → approve → redeem mints a working credential', async () => {
    const { app, registry, auth } = await setup();
    try {
      const reqRes = await app.inject({
        method: 'POST',
        url: '/api/auth/signin/request',
        payload: { clientType: 'surface-web', deviceId: 'device-18', label: 'patch-cli' },
      });
      expect(reqRes.statusCode).toBe(200);
      const { id, secret } = reqRes.json() as { id: string; secret: string };

      const pending = await app.inject({
        method: 'GET',
        url: '/api/auth/signin/pending',
        headers: auth,
      });
      expect((pending.json() as { requests: { id: string; label: string }[] }).requests).toEqual([
        // An app is asked about as one, whatever it calls itself.
        expect.objectContaining({ id, label: 'Web app: patch-cli' }),
      ]);

      const state1 = await app.inject({
        method: 'GET',
        url: `/api/auth/signin/${id}/state`,
        headers: { 'x-signin-secret': secret },
      });
      expect(state1.json()).toEqual({ state: 'pending' });

      const approve = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/approve`,
        headers: auth,
      });
      expect(approve.statusCode).toBe(200);
      const { code } = approve.json() as { code: string };
      expect(code).toMatch(/^\d{6}$/);

      const state2 = await app.inject({
        method: 'GET',
        url: `/api/auth/signin/${id}/state`,
        headers: { 'x-signin-secret': secret },
      });
      expect(state2.json()).toEqual({ state: 'approved' });

      const redeem = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/redeem`,
        payload: { secret, code },
      });
      expect(redeem.statusCode).toBe(200);
      const { credential, surfaceId } = redeem.json() as { credential: string; surfaceId: string };
      expect(registry.getSurface(surfaceId)?.surfaceKind).toBe('web');
      const me = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${credential}` },
      });
      expect(me.statusCode).toBe(200);

      // single use
      const again = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/redeem`,
        payload: { secret, code },
      });
      expect(again.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  /** Signs a terminal in by approval, and says what its credential then opens. */
  const mayDo = async (app: FastifyInstance, credential: string) => {
    const headers = { authorization: `Bearer ${credential}` };
    const reads = await app.inject({ method: 'GET', url: '/api/chats', headers });
    const pairs = await app.inject({
      method: 'POST',
      url: '/api/auth/pair/start',
      headers,
      payload: {},
    });
    return [reads.statusCode, pairs.statusCode];
  };

  it("a terminal that signs in by approval gets a terminal's credential, not an app's", async () => {
    const { app, registry, auth } = await setup();
    try {
      const { id, secret } = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-cli', deviceId: 'device-cli', label: 'patch-cli' },
        })
      ).json() as { id: string; secret: string };
      const approve = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/approve`,
        headers: auth,
      });
      const redeem = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/redeem`,
        payload: { secret, code: (approve.json() as { code: string }).code },
      });
      const { credential, surfaceId } = redeem.json() as { credential: string; surfaceId: string };
      expect(registry.getSurface(surfaceId)?.surfaceKind).toBe('terminal');
      expect(await mayDo(app, credential)).toEqual([200, 403]);
    } finally {
      await app.close();
    }
  });

  it("a terminal on record as a web app keeps its credential, with a terminal's rights", async () => {
    const first = await setup();
    await first.app.close();
    const key = generateUserKeypair().publicKey;
    const rows = [
      { surfaceId: 'cli-id', label: 'renamed', deviceId: key, kind: 'terminal' },
      { surfaceId: 'cli-name', label: 'patch-cli', kind: 'terminal' },
      { surfaceId: 'browser', label: 'Chrome', deviceId: crypto.randomUUID(), kind: 'web' },
      { surfaceId: 'computer', label: 'Mac', deviceId: 'a1'.repeat(32), kind: 'web' },
    ];
    for (const { kind: _kind, ...row } of rows) {
      first.registry.upsertSurface({ ...row, surfaceKind: 'web', issuedAt: 1 });
    }
    // The data folder of a server that has not looked for them yet.
    rmSync(join(dir, TERMINALS_RECORDED_FILE));
    Registry.load(dir).upsertSurface({
      surfaceId: 'later',
      surfaceKind: 'web',
      label: 'patch-cli',
      issuedAt: 1,
    });
    const registry = Registry.load(dir);
    // A connection names itself, so a name given since makes no terminal of an app at a later start.
    expect(registry.getSurface('later')?.surfaceKind).toBe('web');
    const { app } = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
    });
    try {
      for (const { surfaceId, label, kind } of rows) {
        expect(registry.getSurface(surfaceId)?.surfaceKind, surfaceId).toBe(kind);
        const credential = await mintSurfaceCredential({
          userPrivateKey: registry.getAccountPrivateKey()!,
          surfaceId,
          surfaceKind: 'web',
          label,
        });
        const expected = kind === 'terminal' ? [200, 403] : [200, 200];
        expect(await mayDo(app, credential), surfaceId).toEqual(expected);
      }
    } finally {
      await app.close();
    }
  });

  // A host's CLI below protocol 21 polls with the secret in the query.
  it('takes the poll secret from the header, or the query from an older CLI', async () => {
    const { app } = await setup();
    try {
      const { id, secret } = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-cli', deviceId: 'device-cli', label: 'cli' },
        })
      ).json() as { id: string; secret: string };
      const state = `/api/auth/signin/${id}/state`;
      const header = await app.inject({
        method: 'GET',
        url: state,
        headers: { 'x-signin-secret': secret },
      });
      expect(header.json()).toEqual({ state: 'pending' });
      const query = await app.inject({ method: 'GET', url: `${state}?secret=${secret}` });
      expect(query.json()).toEqual({ state: 'pending' });
      expect((await app.inject({ method: 'GET', url: state })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('approve / deny / pending need a signed-in surface', async () => {
    const { app } = await setup();
    try {
      const { id } = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-web', deviceId: 'device-19' },
        })
      ).json() as { id: string };
      for (const [method, url] of [
        ['GET', '/api/auth/signin/pending'],
        ['POST', `/api/auth/signin/${id}/approve`],
        ['POST', `/api/auth/signin/${id}/deny`],
      ] as const) {
        const res = await app.inject({ method, url });
        expect(res.statusCode).toBe(401);
      }
    } finally {
      await app.close();
    }
  });

  it('redeem before approval is refused, and deny is reported to the asker', async () => {
    const { app, auth } = await setup();
    try {
      const { id, secret } = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-web', deviceId: 'device-20' },
        })
      ).json() as { id: string; secret: string };
      const early = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/redeem`,
        payload: { secret, code: '000000' },
      });
      expect(early.statusCode).toBe(409);
      expect(early.json()).toEqual({ error: 'not_approved' });

      const deny = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/deny`,
        headers: auth,
      });
      expect(deny.statusCode).toBe(200);
      const state = await app.inject({
        method: 'GET',
        url: `/api/auth/signin/${id}/state`,
        headers: { 'x-signin-secret': secret },
      });
      expect(state.json()).toEqual({ state: 'denied' });
    } finally {
      await app.close();
    }
  });

  it('a wrong secret learns nothing; wrong codes burn the request after three', async () => {
    const { app, auth } = await setup();
    try {
      const { id, secret } = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-web', deviceId: 'device-21' },
        })
      ).json() as { id: string; secret: string };
      const bad = await app.inject({
        method: 'GET',
        url: `/api/auth/signin/${id}/state`,
        headers: { 'x-signin-secret': 'nope' },
      });
      expect(bad.statusCode).toBe(404);

      const { code } = (
        await app.inject({ method: 'POST', url: `/api/auth/signin/${id}/approve`, headers: auth })
      ).json() as { code: string };
      const wrong = code === '111111' ? '222222' : '111111';
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await app.inject({
          method: 'POST',
          url: `/api/auth/signin/${id}/redeem`,
          payload: { secret, code: wrong },
        });
        statuses.push(r.statusCode);
      }
      expect(statuses).toEqual([403, 403, 409]);
      // even the right code is now refused
      const right = await app.inject({
        method: 'POST',
        url: `/api/auth/signin/${id}/redeem`,
        payload: { secret, code },
      });
      expect(right.statusCode).toBe(409);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SignInRequestStore', () => {
  it('expires requests and caps how many wait', () => {
    const store = new SignInRequestStore();
    const { request: r, secret } = store.create('x', 'dev', 'web', CTX, 'direct|a', 1000);
    expect(store.stateFor(r.id, secret, 1000 + SIGNIN_REQUEST_TTL_MS)).toBe('expired');
    expect(store.approve(r.id, 1000 + SIGNIN_REQUEST_TTL_MS)).toBeUndefined();
    const later = 1000 + SIGNIN_REQUEST_TTL_MS + 5000;
    for (let i = 0; i < 5; i++) store.create('y', `dev${i}`, 'web', CTX, 'direct|a', later);
    expect(() => store.create('z', 'devz', 'web', CTX, 'direct|a', later)).toThrow(/too many/);
  });

  it('a new request from a device cancels its earlier pending ones, and nobody else’s', () => {
    const store = new SignInRequestStore();
    const { request: a, secret } = store.create('x', 'dev', 'web', CTX, 'direct|a', 1000);
    const b = store.create('x', 'other', 'web', CTX, 'direct|a', 1000).request;
    // A stranger who names the device ends nothing of its.
    expect(store.create('x', 'dev', 'web', CTX, 'direct|b', 1500).superseded).toEqual([]);
    expect(store.stateFor(a.id, secret, 1500)).toBe('pending');
    const c = store.create('x', 'dev', 'web', CTX, 'direct|a', 2000);
    expect(c.superseded).toEqual([a.id]);
    expect(store.stateFor(a.id, secret, 2000)).toBe('denied');
    expect(store.pending(2000).map((r) => r.id)).toEqual(
      expect.arrayContaining([b.id, c.request.id]),
    );
  });
  it("pending lists how the address relates to the account's devices", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-signin-ctx-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(41));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-a',
      surfaceKind: 'web',
      label: 'mac',
      issuedAt: 1,
      deviceId: 'device-known',
    });
    const located: string[] = [];
    const { app } = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
      edge: { trustedProxy: 'cf-connecting-ip' },
      locateIp: async (ip: string) => {
        located.push(ip);
        return { country: 'United Kingdom' };
      },
    });
    const bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-a',
      surfaceKind: 'web',
      label: 'mac',
    });
    try {
      await app.inject({
        method: 'POST',
        url: '/api/auth/signin/request',
        payload: { clientType: 'surface-web', deviceId: 'device-known', label: 'Chrome on Mac' },
        remoteAddress: '::1',
        headers: { 'cf-connecting-ip': '198.51.100.9', 'x-forwarded-for': '192.0.2.99' },
      });
      expect(located).toEqual(['198.51.100.9']);
      const pending = await app.inject({
        method: 'GET',
        url: '/api/auth/signin/pending',
        headers: { authorization: `Bearer ${bearer}` },
      });
      const [row] = (pending.json() as { requests: { context: SignInContext }[] }).requests;
      expect(row?.context).toMatchObject({
        relation: 'unknown',
        note: 'None of your devices has a public address to compare',
      });
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an approved request can be denied, and its code then stops working', () => {
    const store = new SignInRequestStore();
    const { request: r, secret } = store.create('x', 'dev', 'web', CTX, 'direct|a', 1000);
    const { code } = store.approve(r.id, 1000)!;
    expect(store.deny(r.id, 1000)?.state).toBe('denied');
    expect(store.stateFor(r.id, secret, 1000)).toBe('denied');
    expect(store.redeem(r.id, secret, code, 1000)).toEqual({ ok: false, reason: 'denied' });
    expect(store.deny(r.id, 1000)).toBeUndefined();
  });
});
