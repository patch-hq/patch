// spec/02 § Session history — GET /api/hosts/:hostId/session-history and POST .../clear.
//
// The server relays `patch.session_history.request` to the host that holds the data and returns what the host
// answers. An unregistered host is 404, an offline one 503, one too old 409, a silent one 504, a refusal 502.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { SESSION_HISTORY_PROTOCOL, type WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type Request = Extract<WireEvent, { type: 'patch.session_history.request' }>;
type Response = Extract<WireEvent, { type: 'patch.session_history.response' }>;

/** A host that answers the request deterministically, or never. */
class FakeHost extends InProcessHostLink {
  readonly asked: Request[] = [];
  constructor(private readonly answer: ((r: Request) => Partial<Response> | null) | null) {
    super();
    this.protocol = SESSION_HISTORY_PROTOCOL;
    this.addOnlineHost('d1');
  }
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    const sent = super.sendTo(hostId, surfaceId, event);
    if (!sent || event.type !== 'patch.session_history.request') return sent;
    this.asked.push(event);
    const reply = this.answer?.(event);
    if (!reply) return sent;
    void this.emit(
      {
        type: 'patch.session_history.response',
        requestId: event.requestId,
        hostId: 'd1',
        ...reply,
      } as Response,
      hostId,
    );
    return sent;
  }
}

describe('session history routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-session-history-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function bootstrap() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(51));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-history',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-history',
      surfaceKind: 'web',
      label: 'browser',
    });
    return { registry, headers: { authorization: `Bearer ${jwt}` } };
  }

  const sizes = { active: 11, archived: 4, errored: 1, unreadable: 0 };

  it('GET relays a sizes request and returns the host’s sizes', async () => {
    const { registry, headers } = await bootstrap();
    const hostLink = new FakeHost(() => ({ ok: true, sizes }));
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/session-history',
        headers,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ hostId: 'd1', ...sizes });
      expect(hostLink.asked).toMatchObject([{ hostId: 'd1', op: 'sizes' }]);
    } finally {
      await built.app.close();
    }
  });

  it('POST clear relays the scope and returns bytes freed, chats cleared and those skipped', async () => {
    const { registry, headers } = await bootstrap();
    const cleared = {
      bytesFreed: 4,
      chatsCleared: 2,
      skipped: [{ chatId: 'c9', reason: 'in_use' as const }],
    };
    const hostLink = new FakeHost(() => ({ ok: true, cleared }));
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/hosts/d1/session-history/clear',
        headers,
        payload: { scope: 'archived-and-errored' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ hostId: 'd1', ...cleared });
      expect(hostLink.asked).toMatchObject([
        { hostId: 'd1', op: 'clear', scope: 'archived-and-errored' },
      ]);
    } finally {
      await built.app.close();
    }
  });

  it('refuses a missing or unknown scope without asking the host', async () => {
    const { registry, headers } = await bootstrap();
    const hostLink = new FakeHost(() => ({ ok: true }));
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      for (const payload of [{}, { scope: 'everything' }]) {
        const res = await built.app.inject({
          method: 'POST',
          url: '/api/hosts/d1/session-history/clear',
          headers,
          payload,
        });
        expect(res.statusCode).toBe(400);
      }
      expect(hostLink.asked).toEqual([]);
    } finally {
      await built.app.close();
    }
  });

  it('needs a person or host credential', async () => {
    const { registry } = await bootstrap();
    const hostLink = new FakeHost(() => ({ ok: true, sizes }));
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      const get = await built.app.inject({ method: 'GET', url: '/api/hosts/d1/session-history' });
      expect(get.statusCode).toBe(401);
      const post = await built.app.inject({
        method: 'POST',
        url: '/api/hosts/d1/session-history/clear',
        payload: { scope: 'archived' },
      });
      expect(post.statusCode).toBe(401);
      expect(hostLink.asked).toEqual([]);
    } finally {
      await built.app.close();
    }
  });

  it('is 404 for an unregistered host, 503 for an offline one and 409 for one too old, asking none', async () => {
    const { registry, headers } = await bootstrap();
    const hostLink = new FakeHost(() => ({ ok: true, sizes }));
    const built = await buildAll({ logger: false, registry, hostLink, spawnErrorWaitMs: 50 });
    try {
      const unknown = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/nope/session-history',
        headers,
      });
      expect(unknown.statusCode).toBe(404);
      hostLink.protocol = SESSION_HISTORY_PROTOCOL - 1;
      const old = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/session-history',
        headers,
      });
      expect(old.statusCode).toBe(409);
      expect(old.json()).toMatchObject({ error: 'host_too_old' });
      hostLink.protocol = SESSION_HISTORY_PROTOCOL;
      hostLink.dropOnlineHost('d1');
      hostLink.setHostId(null);
      hostLink.reachable = false;
      const offline = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/session-history',
        headers,
      });
      expect(offline.statusCode).toBe(503);
      expect(hostLink.asked).toEqual([]);
    } finally {
      await built.app.close();
    }
  });

  it('is 502 with the host’s reason when the host refuses, never zero bytes', async () => {
    const { registry, headers } = await bootstrap();
    const hostLink = new FakeHost(() => ({
      ok: false,
      error: { code: 'internal', message: 'disk unreadable' },
    }));
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/session-history',
        headers,
      });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'internal', message: 'disk unreadable' });
    } finally {
      await built.app.close();
    }
  });

  it('is 502 when the host answers ok with no result', async () => {
    const { registry, headers } = await bootstrap();
    const hostLink = new FakeHost(() => ({ ok: true }));
    const built = await buildAll({ logger: false, registry, hostLink });
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/session-history',
        headers,
      });
      expect(res.statusCode).toBe(502);
    } finally {
      await built.app.close();
    }
  });
});
