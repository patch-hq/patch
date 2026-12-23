// POST /api/speak-test (spec/09 § Reaching the user): one chat.speak to exactly
// the surface asked for, behind the account credential.

import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { registerCallerAuthority } from '../src/caller/authority.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { registerNotificationRoutes } from '../src/notifications/routes.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(9));

async function setup(): Promise<{
  inject: (
    payload: unknown,
    auth?: boolean,
  ) => Promise<{ status: number; body: Record<string, unknown> }>;
  sent: { surfaceId: string; event: WireEvent }[];
  presence: PresenceTracker;
  close: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'patch-speak-test-'));
  const registry = Registry.load(dir);
  const { accountId } = registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.upsertSurface({ surfaceId: 'cli', surfaceKind: 'terminal', label: 'cli', issuedAt: 1 });
  const jwt = await mintSurfaceCredential({
    userPrivateKey: ACCOUNT.privateKey,
    surfaceId: 'cli',
    surfaceKind: 'terminal',
    label: 'cli',
  });
  const presence = new PresenceTracker();
  const sent: { surfaceId: string; event: WireEvent }[] = [];
  const open = new Set(['desk', 'desk-2', 'phone']);
  const wsHub = {
    sendToSurface: (surfaceId: string, event: WireEvent) => {
      if (!open.has(surfaceId)) return false;
      sent.push({ surfaceId, event });
      return true;
    },
  };
  const app = Fastify();
  registerCallerAuthority(app, registry);
  registerNotificationRoutes(app, {
    logger: pino({ level: 'silent' }),
    registry,
    hostLink: new InProcessHostLink(),
    presence,
    connections: wsHub as never,
    idGenerator: () => 'id1',
  });
  presence.online(accountId, 'desk', 'desktop', 1000);
  presence.online(accountId, 'desk-2', 'desktop', 1000);
  presence.heartbeat(accountId, 'desk-2', 5000);
  presence.online(accountId, 'phone', 'mobile', 1000);
  presence.online(accountId, 'gone', 'desktop', 1000);
  return {
    sent,
    presence,
    close: () => app.close(),
    inject: async (payload, auth = true) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/speak-test',
        ...(auth ? { headers: { authorization: `Bearer ${jwt}` } } : {}),
        payload: payload as never,
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}

describe('POST /api/speak-test', () => {
  it('needs the account credential', async () => {
    const t = await setup();
    expect((await t.inject({ text: 'hi', kind: 'desktop' }, false)).status).toBe(401);
    expect(t.sent).toEqual([]);
    await t.close();
  });

  it('sends one chat.speak to exactly the surface named', async () => {
    const t = await setup();
    const r = await t.inject({ text: 'hello there', surfaceId: 'phone' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, surfaceId: 'phone', surfaceKind: 'mobile' });
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({
      surfaceId: 'phone',
      event: { type: 'chat.speak', message: 'hello there', chatId: 'thread_manager' },
    });
    await t.close();
  });

  it('by kind, picks one live surface of that kind — the most recently heard', async () => {
    const t = await setup();
    const r = await t.inject({ text: 'hi', kind: 'desktop', chatId: 'chatX' });
    expect(r.body['surfaceId']).toBe('desk-2');
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.event).toMatchObject({ chatId: 'chatX' });
    await t.close();
  });

  it('404s for a surface that is not live, and 409s for one with no open socket', async () => {
    const t = await setup();
    expect((await t.inject({ text: 'hi', surfaceId: 'nope' })).status).toBe(404);
    expect((await t.inject({ text: 'hi', surfaceId: 'gone' })).status).toBe(409);
    expect(t.sent).toEqual([]);
    await t.close();
  });

  it('rejects a body that names both, or neither, of surfaceId and kind', async () => {
    const t = await setup();
    expect((await t.inject({ text: 'hi' })).status).toBe(400);
    expect((await t.inject({ text: 'hi', kind: 'mobile', surfaceId: 'phone' })).status).toBe(400);
    expect((await t.inject({ text: '', kind: 'mobile' })).status).toBe(400);
    await t.close();
  });
});
