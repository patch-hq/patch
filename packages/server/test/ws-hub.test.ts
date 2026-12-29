// Integration tests for the WebSocket hub and surface auth gate.

import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential, mintDaemonKey } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import {
  AUTH_CLOSE_REASONS,
  CLOSE_SERVER_RESTARTING,
  restartingVersion,
  WIRE_PROTOCOL_VERSION,
  type WireEvent,
} from '@patch/wire';
import { turnStarted } from './support/turn-facts.js';
import { chatFrames, type ChatFrameDeps } from '../src/ws/surface-frames/chat.js';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { TurnRecord } from '../src/record-store.js';
import type { Job } from '../src/jobs/types.js';

const GRACE_MS = 300;

interface Harness {
  url: string;
  registry: Registry;
  hostLink: InProcessHostLink;
  app: Awaited<ReturnType<typeof buildAll>>['app'];
  built: Awaited<ReturnType<typeof buildAll>>;
  close: () => Promise<void>;
}

async function startServer(opts: {
  registry: Registry;
  hostLink?: InProcessHostLink;
  helloTimeoutMs?: number;
  webDistDir?: string;
  hostOfflineGraceMs?: number;
  /** Pass a pino config to CAPTURE what the hub logs (default: silent). */
  logger?: unknown;
}): Promise<Harness> {
  const hostLink = opts.hostLink ?? new InProcessHostLink();
  const built = await buildAll({
    logger: (opts.logger ?? false) as never,
    registry: opts.registry,
    hostLink,
    hostAway: { graceMs: opts.hostOfflineGraceMs ?? 0 },
    ...(opts.helloTimeoutMs !== undefined ? { helloTimeoutMs: opts.helloTimeoutMs } : {}),
    ...(opts.webDistDir !== undefined ? { webDistDir: opts.webDistDir } : {}),
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${addr.port}/ws`,
    registry: opts.registry,
    hostLink,
    app: built.app,
    built,
    close: async () => {
      await built.app.close();
    },
  };
}

/** The server has handled everything this client sent before: its heartbeat has been answered. */
async function settled(client: WireTestClient): Promise<void> {
  const ack = client.waitFor('surface.heartbeat_ack');
  client.send({ type: 'surface.heartbeat' });
  await ack;
}

describe('WS hub auth gate', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-wshub-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('accepts hello with a valid JWT', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-good',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });

    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-good',
      surfaceKind: 'web',
      label: 'browser',
    });

    const h = await startServer({ registry });
    try {
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      // We expect a daemon.online (the InProcessHostLink defaults to online).
      const greet = await client.waitFor('host.online');
      expect(greet.type).toBe('host.online');
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('rejects hello with expired JWT (closes 4401, emits auth.expired NOT auth.revoked) (B2-d2)', async () => {
    // An expired-but-otherwise-valid, non-revoked credential is TRANSIENT.
    // The server must close 4401 but distinguish it from a genuine revocation:
    // auth.revoked is the destructive "wipe credential + re-pair" signal, so an
    // expired token must NOT emit it (that would force a needless re-pair loop).
    const user = generateUserKeypair(() => new Uint8Array(32).fill(8));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });

    registry.upsertSurface({
      surfaceId: 'srf-expired',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-expired',
      surfaceKind: 'web',
      label: 'browser',
      now: 1000,
      expiresAt: 1100, // expired vs real now()
    });

    const h = await startServer({ registry });
    try {
      // Collect every pre-close frame so we can assert auth.revoked is absent.
      const WebSocketCtor = (await import('ws')).default;
      const ws = new WebSocketCtor(h.url);
      const frames: string[] = [];
      ws.on('message', (data: Buffer) => frames.push(data.toString('utf8')));
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve());
        ws.on('error', reject);
      });
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '1.0.0',
          auth: jwt,
        }),
      );
      const [code, reason] = await new Promise<[number, string]>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('no close in time')), 3000);
        ws.on('close', (c: number, r: Buffer) => {
          clearTimeout(t);
          resolve([c, r.toString('utf8')]);
        });
        ws.on('error', () => {});
      });
      expect(code).toBe(4401);
      // The reason a phone reads to keep its pairing and renew (wire AUTH_CLOSE_REASONS).
      expect(reason).toBe(AUTH_CLOSE_REASONS.expired);
      expect(frames.some((f) => f.includes('"auth.revoked"'))).toBe(false);
      const expired = frames.find((f) => f.includes('"auth.expired"'));
      expect(expired).toBeDefined();
      expect(JSON.parse(expired as string).reason).toMatch(/expired/);
      expect(JSON.parse(expired as string).protocol).toBe(WIRE_PROTOCOL_VERSION);
    } finally {
      await h.close();
    }
  });

  // Diagnosing a retry storm in the live log meant guessing WHICH surface was
  // holding a dead credential — the phone, the desktop app, a stale browser tab
  // — because the rejection recorded only the crypto error. It was the desktop,
  // after an hour spent on the phone. The hello names its client; log it.
  it('names the client it refused, so a retry storm can be traced to a surface', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(9));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const foreign = generateUserKeypair(() => new Uint8Array(32).fill(11));
    registry.upsertSurface({
      surfaceId: 'srf-who',
      surfaceKind: 'mobile',
      label: 'phone',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: foreign.privateKey,
      surfaceId: 'srf-who',
      surfaceKind: 'mobile',
      label: 'phone',
    });

    const lines: Array<Record<string, unknown>> = [];
    const h = await startServer({
      registry,
      logger: {
        level: 'warn',
        hooks: {
          logMethod(args: unknown[], method: (...a: unknown[]) => void) {
            if (typeof args[0] === 'object' && args[0] !== null) {
              lines.push(args[0] as Record<string, unknown>);
            }
            method.apply(this, args as never);
          },
        },
      },
    });
    try {
      const client = new WireTestClient({ url: h.url, auth: jwt, clientType: 'surface-mobile' });
      await client.connect().catch(() => undefined);
      await client.waitFor('auth.revoked').catch(() => undefined);
      const rejection = lines.find((l) => typeof l['clientType'] === 'string');
      expect(rejection?.['clientType']).toBe('surface-mobile');
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('still emits auth.revoked for a genuinely revoked (non-expired) surface (B2-d2 control)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-revoked-control',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    registry.revokeSurface('srf-revoked-control');

    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-revoked-control',
      surfaceKind: 'web',
      label: 'browser',
    });

    const h = await startServer({ registry });
    try {
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      const revoked = await client.waitFor('auth.revoked');
      expect(revoked.reason).toMatch(/revoked/);
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('rejects hello when surface is revoked', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(9));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-revoked',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    registry.revokeSurface('srf-revoked');

    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-revoked',
      surfaceKind: 'web',
      label: 'browser',
    });

    const h = await startServer({ registry });
    try {
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      const revoked = await client.waitFor('auth.revoked');
      expect(revoked.reason).toMatch(/revoked/);
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('closes 4408 when no hello arrives within timeout', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(10));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });

    const h = await startServer({ registry, helloTimeoutMs: 200 });
    try {
      // Connect raw — never send hello.
      const WebSocketCtor = (await import('ws')).default;
      const ws = new WebSocketCtor(h.url);
      // Fix 3 (TB1): collect every frame the server sends. A hello timeout is
      // transient, NOT a revocation — the server must NOT emit auth.revoked
      // (which would make a real client wipe its credential + re-pair).
      const frames: string[] = [];
      ws.on('message', (data: Buffer) => frames.push(data.toString('utf8')));
      const code = await new Promise<number>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('no close in time')), 3000);
        ws.on('close', (c: number) => {
          clearTimeout(t);
          resolve(c);
        });
        ws.on('error', () => {
          // ignore — close handles it
        });
      });
      expect(code).toBe(4408);
      expect(frames.some((f) => f.includes('auth.revoked'))).toBe(false);
    } finally {
      await h.close();
    }
  });

  it('rejects hello with a JWT signed by a foreign user key (closes 4401, no auth.revoked) (Fix 5)', async () => {
    // Fix 5 (TB1): a credential minted by an unknown/foreign user private key
    // must be rejected — verifySurfaceCredential throws because `sub` won't
    // match the registry's user public key. The connection closes 4401.
    const user = generateUserKeypair(() => new Uint8Array(32).fill(50));
    const foreign = generateUserKeypair(() => new Uint8Array(32).fill(51));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-foreign',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });

    // JWT signed by the FOREIGN key — not the bootstrapped account key.
    const jwt = await mintSurfaceCredential({
      userPrivateKey: foreign.privateKey,
      surfaceId: 'srf-foreign',
      surfaceKind: 'web',
      label: 'browser',
    });

    const h = await startServer({ registry });
    try {
      const WebSocketCtor = (await import('ws')).default;
      const ws = new WebSocketCtor(h.url);
      await new Promise<void>((res, rej) => {
        ws.once('open', () => res());
        ws.once('error', rej);
      });
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        }),
      );
      const code = await new Promise<number>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('no close in time')), 3000);
        ws.on('close', (c: number) => {
          clearTimeout(t);
          resolve(c);
        });
        ws.on('error', () => {
          // ignore
        });
      });
      expect(code).toBe(4401);
    } finally {
      await h.close();
    }
  });
});

describe('WS hub relay', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-wshub-relay-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function makeAuthedClient(
    h: Harness,
    user: { publicKey: string; privateKey: string },
    surfaceId: string,
  ): Promise<WireTestClient> {
    h.registry.upsertSurface({
      surfaceId,
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind: 'web',
      label: 'browser',
    });
    const client = new WireTestClient({ url: h.url, auth: jwt });
    await client.connect();
    await client.waitFor('host.online');
    return client;
  }

  it('pongs a surface.heartbeat with surface.heartbeat_ack (liveness for zombie-socket detection)', async () => {
    // patch/todo.md "Test with slow, unreliable train internet": a half-open
    // socket on flaky mobile data never fires `close`, so the surface needs an
    // application-level pong to notice the link is dead. The server must answer
    // every surface.heartbeat with a surface.heartbeat_ack on the same socket.
    const user = generateUserKeypair(() => new Uint8Array(32).fill(55));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-hb');
      const ackP = client.waitFor('surface.heartbeat_ack');
      client.send({ type: 'surface.heartbeat' });
      const ack = await ackP;
      expect(ack.type).toBe('surface.heartbeat_ack');
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('strips chat.input.source on surface ingress (group 12 HIGH-1)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(33));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-attacker');
      // Surface attempts to spoof a voice-device source on a *regular* chat.
      // ws-hub MUST strip it before forwarding to the host link /
      // reply-router (only the server's own ingress hooks may set `source`).
      client.send({
        type: 'chat.input',
        chatId: 'chat_regular_1',
        message: 'spoof',
        localId: 'sp-1',
        source: { kind: 'voice-device', deviceId: 'kitchen' },
      });
      await vi.waitFor(() =>
        expect(h.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1),
      );
      const inputs = h.hostLink.sent.filter((s) => s.event.type === 'chat.input');
      const ev = inputs[0]!.event as { source?: unknown };
      expect(ev.source).toBeUndefined();
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('strips a sending chat a surface states, on chat.input and on patch.send_to', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(34));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'd1', publicKey: 'pk-d1', issuedAt: 1 });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-attacker');
      const source = { kind: 'chat' as const, chatId: 'chat_payments', title: 'Payments' };
      client.send({
        type: 'chat.input',
        chatId: 'chat_regular_1',
        message: 'spoof',
        localId: 'sp-2',
        source,
      });
      client.send({
        type: 'patch.send_to',
        sourceChatId: 'chat_payments',
        targetChatId: 'chat_regular_1',
        message: 'spoof',
        localId: 'sp-3',
        requestId: 'r-1',
        revealTarget: true,
        source,
      });
      client.send({
        type: 'patch.spawn',
        sourceChatId: 'chat_payments',
        hostId: 'd1',
        folder: '/w',
        prompt: 'spoof',
        requestId: 'r-2',
        source,
      });
      const forwarded = () =>
        h.hostLink.sent
          .map((s) => s.event as { type: string; source?: unknown })
          .filter((e) => ['chat.input', 'patch.send_to', 'patch.spawn'].includes(e.type));
      await vi.waitFor(() => expect(forwarded()).toHaveLength(3));
      const sent = forwarded();
      expect(sent.map((e) => e.type).sort()).toEqual([
        'chat.input',
        'patch.send_to',
        'patch.spawn',
      ]);
      expect(sent.map((e) => e.source)).toEqual([undefined, undefined, undefined]);
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('forwards chat.input to the host link, INCLUDING redeliveries (host is the dedup authority)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(11));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-1');
      client.sendInput({ chatId: 'chat-1', message: 'hello', localId: 'local-1' });
      client.sendInput({ chatId: 'chat-1', message: 'hello', localId: 'local-1' }); // redelivery

      await vi.waitFor(() =>
        expect(h.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(2),
      );
      // spec/12 § Guaranteed input delivery: the server no longer DROPS a
      // duplicate localId — it forwards it so the host (the single
      // idempotency authority on `(chatId, localId)`) dedups it and re-emits
      // `chat.input_ack`. A server-side drop would strand a flap/restart
      // redelivery forever. So BOTH sends reach the host link.
      const inputs = h.hostLink.sent.filter((s) => s.event.type === 'chat.input');
      expect(inputs).toHaveLength(2);
      expect(inputs.every((s) => (s.event as { localId?: string }).localId === 'local-1')).toBe(
        true,
      );
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('relays chat.input_ack from the host down to the surface (spec/12 delivery receipt)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(13));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-1');
      // Surface sends an input, establishing interest in the chat.
      client.sendInput({ chatId: 'chat-1', message: 'hello', localId: 'local-1' });
      await vi.waitFor(() =>
        expect(h.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1),
      );

      const ackP = client.waitFor('chat.input_ack');
      // The host accepts the input and emits its receipt upstream.
      await h.hostLink.emit({ type: 'chat.input_ack', chatId: 'chat-1', localId: 'local-1' });
      const ack = await ackP;
      expect(ack).toMatchObject({ type: 'chat.input_ack', chatId: 'chat-1', localId: 'local-1' });
      // The out-of-band routing field must be stripped before it reaches the surface.
      expect('forSurfaceId' in (ack as object)).toBe(false);
      await client.close();
    } finally {
      await h.close();
    }
  });

  it("tells a surface that reads a chat's history what the chat is still holding in its queue", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(13));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      // The host queues two messages while no second surface is connected.
      for (const [localId, queueSeq] of [
        ['L2', 1],
        ['L3', 2],
      ] as const) {
        await h.hostLink.emit({
          type: 'chat.queued',
          chatId: 'chat-1',
          localId,
          message: `text ${localId}`,
          queueSeq,
        });
      }
      await h.hostLink.emit({
        type: 'chat.dequeued',
        chatId: 'chat-1',
        localId: 'L2',
        reason: 'running',
        delivered: true,
      });

      const late = await makeAuthedClient(h, user, 'srf-late');
      const seen: string[] = [];
      late.on('chat.history', (page) => {
        for (const e of page.queued as Array<{
          localId: string;
          message: string;
          queueSeq: number;
        }>)
          seen.push(`${e.localId}:${e.message}:${e.queueSeq}`);
      });
      late.history('chat-1');
      await vi.waitFor(() => expect(seen).toEqual(['L3:text L3:2']));
      await late.close();
    } finally {
      await h.close();
    }
  });

  it("answers history from its record alone, whether or not the chat's host is online", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(14));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      await h.hostLink.emit({ type: 'chat.spawned', chatId: 'chat-1', hostId: 'd1', folder: '/w' });
      for (let seq = 1; seq <= 3; seq++) {
        await h.hostLink.emit({
          type: 'chat.message',
          chatId: 'chat-1',
          role: 'assistant',
          content: `m${seq}`,
          seq,
        });
      }
      const pages: number[][] = [];
      const online = await makeAuthedClient(h, user, 'srf-online');
      online.on('chat.history', (p) =>
        pages.push(p.entries.map((e) => (e as { seq: number }).seq)),
      );
      online.history('chat-1');
      await vi.waitFor(() => expect(pages).toHaveLength(1));

      const offline = await makeAuthedClient(h, user, 'srf-offline');
      h.hostLink.setStatus('offline');
      offline.on('chat.history', (p) =>
        pages.push(p.entries.map((e) => (e as { seq: number }).seq)),
      );
      offline.history('chat-1', { after: 1 });
      await vi.waitFor(() => expect(pages).toHaveLength(2));

      expect(pages).toEqual([
        [1, 2, 3],
        [2, 3],
      ]);
      // The host is never asked for history.
      expect(h.hostLink.sent.some((s) => /history|replay/.test(s.event.type))).toBe(false);
      await online.close();
      await offline.close();
    } finally {
      await h.close();
    }
  });

  it("keeps a side thread's entries without broadcasting them, and serves its track on request", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(15));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      await h.hostLink.emit({ type: 'chat.spawned', chatId: 'chat-1', hostId: 'd1', folder: '/w' });
      await h.hostLink.emit({
        type: 'chat.branches',
        chatId: 'chat-1',
        activeBranchId: 'main',
        branches: [
          {
            branchId: 'main',
            parentBranchId: null,
            forkFromSeq: null,
            label: 'main',
            createdAt: 1,
          },
          {
            branchId: 'side',
            parentBranchId: 'main',
            forkFromSeq: 1,
            label: 'side 1',
            createdAt: 2,
            sideThread: true,
          },
        ],
      });
      const say = (seq: number, branchId: string) =>
        ({
          type: 'chat.message',
          chatId: 'chat-1',
          role: 'assistant',
          content: `m${seq}`,
          seq,
          branchId,
        }) as const;
      const watcher = await makeAuthedClient(h, user, 'srf-side');
      const live: Array<Record<string, unknown>> = [];
      watcher.on('chat.message', (e) => live.push(e as unknown as Record<string, unknown>));
      const opened = watcher.waitFor('chat.history');
      watcher.history('chat-1');
      await opened;
      await h.hostLink.emit(say(1, 'main'));
      await h.hostLink.emit(say(2, 'side'));
      await h.hostLink.emit(say(3, 'main'));
      await vi.waitFor(() => expect(live.map((e) => e['seq'])).toEqual([1, 3]));
      await settled(watcher);
      // Live: the main track only, and no entry carries its branch.
      expect(live.map((e) => e['seq'])).toEqual([1, 3]);
      expect(live[0]).not.toHaveProperty('branchId');

      const pages: Array<{ branchId?: string; seqs: number[] }> = [];
      watcher.on('chat.history', (p) =>
        pages.push({
          ...(p.branchId !== undefined ? { branchId: p.branchId } : {}),
          seqs: p.entries.map((e) => (e as { seq: number }).seq),
        }),
      );
      watcher.history('chat-1', { branchId: 'side' });
      watcher.history('chat-1');
      await vi.waitFor(() => expect(pages).toHaveLength(2));
      expect(pages).toEqual([{ branchId: 'side', seqs: [1, 2] }, { seqs: [1, 3] }]);
      await watcher.close();
    } finally {
      await h.close();
    }
  });

  it('sends every chat.state with the status the server derived, and a held message queues the chat', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(16));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      await h.hostLink.emit({ type: 'chat.spawned', chatId: 'chat-1', hostId: 'd1', folder: '/w' });
      const c = await makeAuthedClient(h, user, 'srf-status');
      const seen: string[] = [];
      c.on('chat.state', (e) => seen.push(e.chatStatus?.state ?? 'none'));
      // A host's chat.state is not the server's word: only the turn fact makes it run.
      await h.hostLink.emit({
        type: 'chat.state',
        chatId: 'chat-1',
        hostId: 'd1',
        permissionMode: 'auto',
        lastUpdated: 2,
      });
      await h.hostLink.emit(turnStarted('chat-1', undefined, 'd1'));
      await settled(c);
      expect(seen).toEqual(['idle', 'running']);
      await c.close();
    } finally {
      await h.close();
    }
  });

  it("takes a host's record import into the record without broadcasting it, and acknowledges it", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(15));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      await h.hostLink.emit({ type: 'chat.spawned', chatId: 'chat-1', hostId: 'd1', folder: '/w' });
      await h.hostLink.emit({
        type: 'chat.message',
        chatId: 'chat-1',
        role: 'user',
        content: 'go',
        seq: 0,
      });
      const watcher = await makeAuthedClient(h, user, 'srf-watch');
      const live: string[] = [];
      watcher.on('chat.artifact', (e) => live.push(e.type));
      await h.hostLink.emit({
        type: 'host.record_import',
        chatId: 'chat-1',
        events: [
          {
            type: 'chat.artifact',
            chatId: 'chat-1',
            artifactId: 'a1',
            title: 'Report',
            url: '/a/1',
            path: 'r.html',
            ref: { kind: 'artifact', chatId: 'chat-1', artifactId: 'a1' },
            updatedAt: 1,
            seq: 1,
          },
        ],
        done: true,
      });
      await settled(watcher);
      expect(live).toEqual([]);
      expect(h.hostLink.sent.map((s) => s.event)).toContainEqual({
        type: 'host.record_import_ack',
        chatId: 'chat-1',
      });

      const reader = await makeAuthedClient(h, user, 'srf-read');
      const replayed: string[] = [];
      reader.on('chat.history', (p) => {
        for (const e of p.entries)
          if (e.type === 'chat.artifact') replayed.push((e as { artifactId: string }).artifactId);
      });
      reader.history('chat-1');
      await vi.waitFor(() => expect(replayed).toEqual(['a1']));
      await watcher.close();
      await reader.close();
    } finally {
      await h.close();
    }
  });

  describe('the whole record: turn boundaries and provider ids (spec/01 § Chat record)', () => {
    const ref = { harness: 'claude' as const, sessionId: 'S1', id: 'u-1' };
    const boundaries = (chatId: string) =>
      [
        { type: 'chat.turn_started', chatId, turnId: 't1', seq: -1, at: 1, origin: 'user' },
        {
          type: 'chat.message',
          chatId,
          role: 'assistant',
          content: 'hi',
          seq: 0,
          nativeRef: ref,
        },
        { type: 'chat.turn_ended', chatId, turnId: 't1', seq: 0, at: 2, outcome: 'completed' },
      ] as const;

    it('keeps them from the live stream, and sends surfaces neither', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(17));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        await h.hostLink.emit({
          type: 'chat.spawned',
          chatId: 'chat-1',
          hostId: 'd1',
          folder: '/w',
        });
        const watcher = await makeAuthedClient(h, user, 'srf-turns');
        const seen: Record<string, unknown>[] = [];
        for (const type of ['chat.message', 'chat.turn_started', 'chat.turn_ended'] as const) {
          watcher.on(type, (e) => seen.push(e as unknown as Record<string, unknown>));
        }
        // Following the chat, so its live stream reaches this surface.
        const opened = watcher.waitFor('chat.history');
        watcher.history('chat-1');
        await opened;
        for (const e of boundaries('chat-1')) await h.hostLink.emit(e as never);
        await settled(watcher);
        expect(seen.map((e) => e['type'])).toEqual(['chat.message']);
        expect(seen[0]).not.toHaveProperty('nativeRef');

        const store = h.built.store.records;
        expect(await store.nativeRef('chat-1', 0)).toEqual(ref);
        expect((await store.page('chat-1', { limit: 10 })).entries[0]).not.toHaveProperty(
          'nativeRef',
        );
        const { turns } = await store.turns('chat-1', { limit: 10 });
        expect(turns).toHaveLength(1);
        expect(turns[0]).toMatchObject({
          turnId: 't1',
          started: { seq: -1, origin: 'user' },
          ended: { seq: 0, outcome: 'completed' },
        });
        await watcher.close();
      } finally {
        await h.close();
      }
    });

    it('takes a chat it has never seen whole from a record import', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(18));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        await h.hostLink.emit({
          type: 'host.record_import',
          chatId: 'unseen',
          events: [...boundaries('unseen')] as never,
          done: true,
        });
        await vi.waitFor(() =>
          expect(h.hostLink.sent.map((s) => s.event)).toContainEqual({
            type: 'host.record_import_ack',
            chatId: 'unseen',
          }),
        );
        const store = h.built.store.records;
        expect((await store.page('unseen', { limit: 10 })).entries.map((e) => e.type)).toEqual([
          'chat.message',
        ]);
        expect(await store.nativeRef('unseen', 0)).toEqual(ref);
        expect(
          ((await store.turns('unseen', { limit: 10 })).turns[0] as TurnRecord).ended?.outcome,
        ).toBe('completed');
        expect(h.hostLink.sent.map((s) => s.event)).toContainEqual({
          type: 'host.record_import_ack',
          chatId: 'unseen',
        });
      } finally {
        await h.close();
      }
    });
  });

  describe('chat history and the account feed', () => {
    const say = (seq: number) =>
      ({
        type: 'chat.message',
        chatId: 'chat-1',
        role: 'assistant',
        content: `m${seq}`,
        seq,
      }) as const;

    it('pages a chat: its last screen, then older pages, then what is new', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(17));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        await h.hostLink.emit({
          type: 'chat.spawned',
          chatId: 'chat-1',
          hostId: 'd1',
          folder: '/w',
        });
        for (let seq = 0; seq < 10; seq++) await h.hostLink.emit(say(seq));
        const c = await makeAuthedClient(h, user, 'srf-hist');
        const pages: Array<{ seqs: number[]; more: boolean; through: number }> = [];
        c.on('chat.history', (e) =>
          pages.push({
            seqs: e.entries.map((x) => (x as { seq: number }).seq),
            more: e.more,
            through: e.through,
          }),
        );
        c.send({ type: 'chat.history_request', requestId: 'r1', chatId: 'chat-1', limit: 4 });
        c.send({
          type: 'chat.history_request',
          requestId: 'r2',
          chatId: 'chat-1',
          before: 6,
          limit: 4,
        });
        c.send({ type: 'chat.history_request', requestId: 'r3', chatId: 'chat-1', after: 8 });
        await vi.waitFor(() => expect(pages).toHaveLength(3));
        expect(pages).toEqual([
          { seqs: [6, 7, 8, 9], more: true, through: 9 },
          { seqs: [2, 3, 4, 5], more: true, through: 9 },
          { seqs: [9], more: false, through: 9 },
        ]);
        // Opening never asks the host for history.
        expect(h.hostLink.sent.some((s) => /history|replay/.test(s.event.type))).toBe(false);
        await c.close();
      } finally {
        await h.close();
      }
    });

    it('resumes the feed: changed list entries after the device position, then followed chats caught up', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(18));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        await h.hostLink.emit({
          type: 'chat.spawned',
          chatId: 'chat-1',
          hostId: 'd1',
          folder: '/w',
        });
        await h.hostLink.emit({
          type: 'chat.spawned',
          chatId: 'chat-2',
          hostId: 'd1',
          folder: '/w',
        });
        for (let seq = 0; seq < 3; seq++) await h.hostLink.emit(say(seq));
        const first = await makeAuthedClient(h, user, 'srf-feed-1');
        const states: Array<{ chatId: string; feedPos?: number }> = [];
        first.on('chat.state', (e) =>
          states.push({
            chatId: e.chatId,
            ...(e.feedPos !== undefined ? { feedPos: e.feedPos } : {}),
          }),
        );
        const resets: number[] = [];
        first.on('feed.reset', (e) => resets.push(e.feedPos));
        first.send({ type: 'feed.resume', follow: [] });
        // A device holding nothing reloads the index.
        await vi.waitFor(() => expect(resets).toHaveLength(1));

        await h.hostLink.emit({
          type: 'chat.state',
          chatId: 'chat-2',
          hostId: 'd1',
          permissionMode: 'auto',
          lastUpdated: 5,
        });
        await vi.waitFor(() => expect(states.find((s) => s.chatId === 'chat-2')).toBeDefined());
        const live = states.find((s) => s.chatId === 'chat-2');
        expect(live?.feedPos).toBeGreaterThan(resets[0]!);

        const second = await makeAuthedClient(h, user, 'srf-feed-2');
        const caught: string[] = [];
        second.on('chat.state', (e) => caught.push(e.chatId));
        const history: number[] = [];
        second.on('chat.history', (e) =>
          history.push(...e.entries.map((x) => (x as { seq: number }).seq)),
        );
        second.send({
          type: 'feed.resume',
          after: resets[0]!,
          follow: [{ chatId: 'chat-1', after: 0 }],
        });
        await vi.waitFor(() => expect(history).toEqual([1, 2]));
        await settled(second);
        expect(caught).toEqual(['chat-2']);
        await first.close();
        await second.close();
      } finally {
        await h.close();
      }
    });

    it('feed.follow replaces what a device follows, and closing a chat keeps the followed ones', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(20));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      const msg = (chatId: string, seq: number) =>
        ({ type: 'chat.message', chatId, role: 'assistant', content: `m${seq}`, seq }) as const;
      try {
        for (const id of ['chat-a', 'chat-b', 'chat-c'])
          await h.hostLink.emit({ type: 'chat.spawned', chatId: id, hostId: 'd1', folder: '/w' });
        await h.hostLink.emit(msg('chat-b', 0));
        await h.hostLink.emit(msg('chat-b', 1));
        const c = await makeAuthedClient(h, user, 'srf-follow');
        const live: string[] = [];
        c.on('chat.message', (e) => live.push(`${e.chatId}:${(e as { seq: number }).seq}`));
        const caughtUp: string[] = [];
        c.on('chat.history', (e) =>
          caughtUp.push(...e.entries.map((x) => `${e.chatId}:${(x as { seq: number }).seq}`)),
        );
        c.send({ type: 'feed.resume', follow: [{ chatId: 'chat-a', after: -1 }] });
        await settled(c);

        // Opening and leaving chat-c, or backgrounding, drops chat-c only.
        c.send({ type: 'chat.focus_change', chatId: 'chat-c' });
        c.send({ type: 'chat.focus_change', chatId: null });
        await settled(c);
        await h.hostLink.emit(msg('chat-a', 0));
        await h.hostLink.emit(msg('chat-c', 0));
        await vi.waitFor(() => expect(live).toEqual(['chat-a:0']));
        await settled(c);
        expect(live).toEqual(['chat-a:0']);

        // Following chat-b catches it up at once; chat-a is no longer followed.
        c.send({ type: 'feed.follow', follow: [{ chatId: 'chat-b', after: 0 }] });
        await vi.waitFor(() => expect(caughtUp).toEqual(['chat-b:1']));
        await h.hostLink.emit(msg('chat-a', 1));
        await h.hostLink.emit(msg('chat-b', 2));
        await vi.waitFor(() => expect(live).toContain('chat-b:2'));
        await settled(c);
        // The catch-up page's entries also reach the client as frames.
        expect(live).toEqual(['chat-a:0', 'chat-b:1', 'chat-b:2']);
        await c.close();
      } finally {
        await h.close();
      }
    });

    it('a followed chat the device holds nothing of comes as its last screen, not its first entries', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(21));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        await h.hostLink.emit({
          type: 'chat.spawned',
          chatId: 'chat-1',
          hostId: 'd1',
          folder: '/w',
        });
        for (let seq = 0; seq < 250; seq++) await h.hostLink.emit(say(seq));
        const c = await makeAuthedClient(h, user, 'srf-last');
        const got: Array<{ requestId: string; first: number; last: number; more: boolean }> = [];
        c.on('chat.history', (e) => {
          const seqs = e.entries.map((x) => (x as { seq: number }).seq);
          got.push({ requestId: e.requestId, first: seqs[0]!, last: seqs.at(-1)!, more: e.more });
        });
        c.send({ type: 'feed.resume', follow: [{ chatId: 'chat-1', after: -1 }] });
        await vi.waitFor(() => expect(got).toHaveLength(1));
        await settled(c);
        expect(got).toEqual([{ requestId: 'feed.last', first: 150, last: 249, more: true }]);
        await c.close();
      } finally {
        await h.close();
      }
    });

    it('names a frame it cannot decode as the sender\u2019s, not the host\u2019s', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(20));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        const c = await makeAuthedClient(h, user, 'srf-undecodable');
        const errors: string[] = [];
        c.on('chat.error', (e) => errors.push(e.error.code));
        c.send({ type: 'view_position.set', page: 'chat', id: 'chat-1', seq: -1 });
        await vi.waitFor(() => expect(errors).toHaveLength(1));
        expect(errors).toEqual(['bad_client_frame']);
        await c.close();
      } finally {
        await h.close();
      }
    });

    it('refuses a history request that names both directions', async () => {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(19));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      const h = await startServer({ registry });
      try {
        const c = await makeAuthedClient(h, user, 'srf-bad');
        const errors: string[] = [];
        c.on('chat.error', (e) => errors.push(e.error.code));
        c.send({
          type: 'chat.history_request',
          requestId: 'r',
          chatId: 'chat-1',
          after: 1,
          before: 5,
        });
        await vi.waitFor(() => expect(errors).toHaveLength(1));
        await settled(c);
        expect(errors).toEqual(['invalid_frame']);
        await c.close();
      } finally {
        await h.close();
      }
    });
  });

  it('catches a surface up from its cursor, then sends it what follows live', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(12));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      for (let seq = 1; seq <= 5; seq++) {
        await h.hostLink.emit({
          type: 'chat.message',
          chatId: 'chat-1',
          role: 'assistant',
          content: `m${seq}`,
          seq,
        });
      }
      const c2 = await makeAuthedClient(h, user, 'srf-2');
      // The page's entries reach the client as frames, as live ones do.
      const got: number[] = [];
      c2.on('chat.message', (e) => got.push(e.seq));
      c2.history('chat-1', { after: 2 });
      await vi.waitFor(() => expect(got).toEqual([3, 4, 5]));

      await h.hostLink.emit({
        type: 'chat.message',
        chatId: 'chat-1',
        role: 'assistant',
        content: 'm6',
        seq: 6,
      });
      await vi.waitFor(() => expect(got).toEqual([3, 4, 5, 6]));
      await c2.close();
    } finally {
      await h.close();
    }
  });

  it('logs an addressed event for a gone surface at warn, but a dropped chat.input_ack at error (#386)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(78));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const lines: Array<{ level: number; obj: Record<string, unknown> }> = [];
    const h = await startServer({
      registry,
      logger: {
        level: 'warn',
        hooks: {
          logMethod(args: unknown[], method: (...a: unknown[]) => void, level: number) {
            if (typeof args[0] === 'object' && args[0] !== null) {
              lines.push({ level, obj: args[0] as Record<string, unknown> });
            }
            method.apply(this, args as never);
          },
        },
      },
    });
    try {
      await h.hostLink.emit({
        type: 'chat.message',
        chatId: 'chat-1',
        role: 'assistant',
        content: 'x',
        seq: 1,
        forSurfaceId: 'srf-gone',
      } as never);
      await h.hostLink.emit({
        type: 'chat.input_ack',
        chatId: 'chat-1',
        forSurfaceId: 'srf-gone',
      } as never);
      await vi.waitFor(() =>
        expect(lines.filter((l) => l.obj['targetId'] === 'srf-gone')).toHaveLength(2),
      );
      const dropped = lines.filter((l) => l.obj['targetId'] === 'srf-gone');
      expect(dropped.map((l) => [l.obj['type'], l.level])).toEqual([
        ['chat.message', 40],
        ['chat.input_ack', 50],
      ]);
    } finally {
      await h.close();
    }
  });

  it('relays chat.spawned enriched with jobId for a job-spawned chat (spec/08 § Action)', async () => {
    // A surface filtering by job must see a run the instant its spawn
    // round-trips — that means the LIVE `chat.spawned` frame, not just a
    // later REST refetch, needs to carry the jobId.
    const user = generateUserKeypair(() => new Uint8Array(32).fill(77));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'd1', publicKey: 'pk-d1', issuedAt: 1 });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-automations');

      const job: Job = {
        id: 'j_00000000000000000000000099',
        name: 'test-automation',
        enabled: true,
        trigger: { type: 'cron', expression: '* * * * *' },
        filter: null,
        action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
        createdAt: 1,
        updatedAt: 1,
      };
      const result = await h.built.jobDispatcher.dispatch(job, {}, 'cron');
      const chatId = result.event.chatId;

      const spawnedP = client.waitFor('chat.spawned');
      await h.hostLink.emit({
        type: 'chat.spawned',
        chatId,
        hostId: 'd1',
        folder: '/work',
      });
      const spawned = await spawnedP;
      expect(spawned).toMatchObject({ type: 'chat.spawned', chatId, jobId: job.id });

      await client.close();
    } finally {
      await h.close();
    }
  });

  it("tells surfaces why a host dropped off, from the host's last health report", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(13));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-1');
      h.hostLink.injectHostEvent({
        type: 'host.health',
        hostId: 'd1',
        load1: 0.1,
        cpuCount: 4,
        eventLoopLagMs: 1,
        intervalMs: 15000,
        topProcesses: [],
      });
      const offlinePromise = client.waitFor('host.offline');
      h.hostLink.setStatus('offline');
      expect(await offlinePromise).toMatchObject({
        hostId: 'd1',
        reason: 'unresponsive',
      });
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('emits daemon.offline to all surfaces when upstream link drops', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(13));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      const client = await makeAuthedClient(h, user, 'srf-1');
      const offlinePromise = client.waitFor('host.offline');
      h.hostLink.setStatus('offline');
      const ev = await offlinePromise;
      expect(ev.type).toBe('host.offline');
      // Fix 4 (TB1): wire spec documents daemon.offline as `{}` — no `reason`.
      expect((ev as { reason?: unknown }).reason).toBeUndefined();
      // Presence names the host it describes — an anonymous offline frame
      // tells a surface nothing about WHICH host went away.
      expect(Object.keys(ev).sort()).toEqual(['hostId', 'type']);
      expect(ev).toMatchObject({ hostId: 'd1' });
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('a host that redials inside the grace window is never announced offline', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(14));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry, hostOfflineGraceMs: GRACE_MS });
    try {
      const client = await makeAuthedClient(h, user, 'srf-1');
      const seen: string[] = [];
      client.on('host.offline', () => seen.push('host.offline'));
      client.on('host.online', () => seen.push('host.online'));
      h.hostLink.setStatus('offline');
      h.hostLink.setStatus('online');
      await new Promise((r) => setTimeout(r, GRACE_MS + 200));
      await settled(client);
      expect(seen.filter((t) => t === 'host.offline' || t === 'host.online')).toEqual([]);
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('a host that stays down past the grace window is announced offline', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(15));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry, hostOfflineGraceMs: 150 });
    try {
      const client = await makeAuthedClient(h, user, 'srf-1');
      const offlinePromise = client.waitFor('host.offline');
      h.hostLink.setStatus('offline');
      expect((await offlinePromise).type).toBe('host.offline');
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('the greeting carries an offline registered host — in the auth.ok roster and as daemon.offline', async () => {
    // spec/03 § Control → `auth.ok`: the greeting is `{surfaceId, hosts[],
    // webBundleHash}` where `hosts[]` is `{hostId, online, lastSeenAt, host,
    // accounts[]}` per REGISTERED host. That roster is the authoritative
    // presence carrier — a surface renders the whole Hosts list from the
    // greeting alone, including hosts that are down.
    //
    // The roster is keyed off the REGISTRY, so a host only appears once it is
    // actually registered against the account. An offline link contributes no
    // id of its own (it is not in `onlineHostIds()`), which is exactly right:
    // an unregistered, offline host is not a host of this account.
    const user = generateUserKeypair(() => new Uint8Array(32).fill(34));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'd1', publicKey: 'pk-d1', issuedAt: 1 });
    const hostLink = new InProcessHostLink();
    hostLink.setStatus('offline');
    const h = await startServer({ registry, hostLink });
    try {
      h.registry.upsertSurface({
        surfaceId: 'srf-greet',
        surfaceKind: 'web',
        label: 'browser',
        issuedAt: 1,
      });
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-greet',
        surfaceKind: 'web',
        label: 'browser',
      });
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      // Both waiters are armed BEFORE the greeting can land: `waitFor` is not
      // buffered, and the whole greeting arrives as one burst — arming the
      // second one only after awaiting the first races the frame away.
      const okPromise = client.waitFor('auth.ok');
      const offlinePromise = client.waitFor('host.offline');

      // 1. The auth.ok roster names the host and says it is down. The server
      //    invents no description for a host it has never heard from.
      const ok = await okPromise;
      expect(ok.hosts).toEqual([
        {
          hostId: 'd1',
          online: false,
          lastSeenAt: null,
          host: null,
          registeredName: null,
          accounts: [],
        },
      ]);

      // 2. The standalone presence frame agrees, and names the host it
      //    describes — an anonymous offline frame tells a surface nothing about
      //    WHICH host went away. No `reason`: spec/03 documents no such field.
      const ev = await offlinePromise;
      expect(Object.keys(ev).sort()).toEqual(['hostId', 'type']);
      expect(ev).toMatchObject({ hostId: 'd1' });
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('buffers post-hello frames sent before auth completes; drains them on success', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(15));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-pipeline',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-pipeline',
      surfaceKind: 'web',
      label: 'browser',
    });
    const h = await startServer({ registry });
    try {
      const WebSocketCtor = (await import('ws')).default;
      const ws = new WebSocketCtor(h.url);
      await new Promise<void>((res, rej) => {
        ws.once('open', () => res());
        ws.once('error', rej);
      });
      // Pipeline hello + heartbeat + chat.input back-to-back in one tick.
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        }),
      );
      ws.send(JSON.stringify({ type: 'surface.heartbeat' }));
      ws.send(
        JSON.stringify({
          type: 'chat.input',
          chatId: 'chat-1',
          message: 'hi',
          localId: 'L-pipeline',
        }),
      );

      await vi.waitFor(() =>
        expect(h.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1),
      );
      // Socket must still be open (not closed 4401).
      expect(ws.readyState).toBe(WebSocketCtor.OPEN);
      ws.close();
    } finally {
      await h.close();
    }
  });

  it('terminates a revoked surface live WS (spec/10 revocation)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(40));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const h = await startServer({ registry });
    try {
      // An already-linked surface (the revoker) and the victim surface both
      // connect live.
      const revoker = await makeAuthedClient(h, user, 'srf-revoker');
      const victim = await makeAuthedClient(h, user, 'srf-victim');

      const revokerJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-revoker',
        surfaceKind: 'web',
        label: 'browser',
      });

      const revokedEvent = victim.waitFor('auth.revoked');

      const res = await h.app.inject({
        method: 'POST',
        url: '/api/auth/revoke',
        headers: { authorization: `Bearer ${revokerJwt}` },
        payload: { id: 'srf-victim' },
      });
      expect(res.statusCode).toBe(200);

      // Victim must receive auth.revoked and the registry must mark it revoked.
      const ev = await revokedEvent;
      expect(ev.type).toBe('auth.revoked');
      expect(h.registry.isSurfaceRevoked('srf-victim')).toBe(true);

      // And the live socket must be torn down — no longer in the hub.
      await vi.waitFor(() =>
        expect(h.built.wsHub.connectedSurfaceIds()).not.toContain('srf-victim'),
      );
      await revoker.close();
      await victim.close();
    } finally {
      await h.close();
    }
  });

  it('emits auth.ok after a successful hello', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(16));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-ok',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-ok',
      surfaceKind: 'web',
      label: 'browser',
    });
    const h = await startServer({ registry });
    try {
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      const ok = await client.waitFor('auth.ok');
      expect(ok.surfaceId).toBe('srf-ok');
      expect(ok.accountId).toBe(user.publicKey);
      await client.close();
    } finally {
      await h.close();
    }
  });

  it('closes surfaces with CLOSE_SERVER_RESTARTING when the server shuts down (spec/14)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(18));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-rs', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-rs',
      surfaceKind: 'web',
      label: 'browser',
    });
    const h = await startServer({ registry });
    const WebSocketCtor = (await import('ws')).default;
    const ws = new WebSocketCtor(h.url);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
    const closed = new Promise<number>((resolve) => ws.on('close', (c: number) => resolve(c)));
    ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: WIRE_PROTOCOL_VERSION,
        clientType: 'surface-web',
        deviceId: randomUUID(),
        deviceName: 'Test',
        clientVersion: '1.0.0',
        auth: jwt,
      }),
    );
    await new Promise<void>((resolve) => ws.once('message', () => resolve()));
    await h.close();
    expect(await closed).toBe(CLOSE_SERVER_RESTARTING);
  });

  it('auth.ok carries the served web-bundle hash for live updates (spec/14)', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(17));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-ver', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-ver',
      surfaceKind: 'web',
      label: 'browser',
    });
    // A mounted SPA whose index.html references a content-hashed bundle.
    const webDir = mkdtempSync(join(tmpdir(), 'patch-wshub-web-'));
    writeFileSync(
      join(webDir, 'index.html'),
      '<!doctype html><script type="module" src="/app/assets/index-DEADBEEF.js"></script>',
    );
    const h = await startServer({ registry, webDistDir: webDir });
    try {
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      const ok = await client.waitFor('auth.ok');
      expect(ok.webBundleHash).toBe('assets/index-DEADBEEF.js');
      await client.close();
    } finally {
      await h.close();
      rmSync(webDir, { recursive: true, force: true });
    }
  });

  it('auth.ok reports the bundle on disk now, not the one at boot (web shipped without a restart)', async () => {
    const user = await generateUserKeypair();
    const registry = Registry.load(mkdtempSync(join(tmpdir(), 'patch-wshub-ver2-')));
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-ver2', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-ver2',
      surfaceKind: 'web',
      label: 'browser',
    });
    const webDir = mkdtempSync(join(tmpdir(), 'patch-wshub-web2-'));
    const page = (hash: string): string =>
      `<!doctype html><script type="module" src="/app/assets/index-${hash}.js"></script>`;
    writeFileSync(join(webDir, 'index.html'), page('OLD'));
    const h = await startServer({ registry, webDistDir: webDir });
    try {
      // A deploy rsyncs a new build under the running server; nobody has
      // requested index.html through the wildcard route since.
      writeFileSync(join(webDir, 'index.html'), page('NEW'));
      const client = new WireTestClient({ url: h.url, auth: jwt });
      await client.connect();
      const ok = await client.waitFor('auth.ok');
      expect(ok.webBundleHash).toBe('assets/index-NEW.js');
      await client.close();
    } finally {
      await h.close();
      rmSync(webDir, { recursive: true, force: true });
    }
  });

  it('closes connection (4400) on a malformed inbound frame', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(14));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'browser',
    });
    const h = await startServer({ registry });
    try {
      const WebSocketCtor = (await import('ws')).default;
      const ws = new WebSocketCtor(h.url);
      await new Promise<void>((res, rej) => {
        ws.once('open', () => res());
        ws.once('error', rej);
      });
      // Send hello first
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        }),
      );
      // Then garbage
      ws.send('not-json');
      const code = await new Promise<number>((resolve) => {
        ws.once('close', (c: number) => resolve(c));
      });
      expect(code).toBe(4400);
    } finally {
      await h.close();
    }
  });
});

// ---- Host hello gate + inbound link (spec/10 inversion) ----
// These tests use the REAL InboundHostLink (no injected hostLink) so the
// host authenticates INTO /ws exactly like a surface.

interface RealHarness {
  url: string;
  registry: Registry;
  app: Awaited<ReturnType<typeof buildAll>>['app'];
  close: () => Promise<void>;
}

async function startRealServer(registry: Registry): Promise<RealHarness> {
  const built = await buildAll({ logger: false, hostAway: { graceMs: 0 }, registry }); // no hostLink → InboundHostLink
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${addr.port}/ws`,
    registry,
    app: built.app,
    close: async () => {
      await built.app.close();
    },
  };
}

describe('WS hub host gate', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-wshub-daemon-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function bootstrappedRegistry(fill: number): {
    registry: Registry;
    user: { publicKey: string; privateKey: string };
  } {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(fill));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    return { registry, user };
  }

  it('host authenticates via hello; daemon.online fans out to surfaces', async () => {
    const { registry, user } = bootstrappedRegistry(60);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });

    const h = await startRealServer(registry);
    try {
      // A surface is connected first; it should see daemon.online when the
      // host authenticates.
      const surfaceJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth: surfaceJwt });
      await surface.connect();
      await surface.waitFor('host.offline'); // greeting — host not yet online

      const onlinePromise = surface.waitFor('host.online');

      const daemonKey = await mintDaemonKey({
        userPrivateKey: user.privateKey,
        hostId: 'daemon-1',
        label: 'hetzner',
      });
      const daemon = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await daemon.connect();
      await daemon.waitFor('auth.ok');

      const ev = await onlinePromise;
      expect(ev.type).toBe('host.online');

      await surface.close();
      await daemon.close();
    } finally {
      await h.close();
    }
  });

  it('rejects a host hello with an invalid/foreign daemonKey (close 4401)', async () => {
    const { registry, user } = bootstrappedRegistry(61);
    const foreign = generateUserKeypair(() => new Uint8Array(32).fill(62));
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });

    const h = await startRealServer(registry);
    try {
      const daemonKey = await mintDaemonKey({
        userPrivateKey: foreign.privateKey, // signed by the wrong user key
        hostId: 'daemon-1',
        label: 'attacker',
      });
      const code = await connectExpectClose(h.url, 'host', daemonKey);
      expect(code).toBe(4401);
    } finally {
      await h.close();
    }
  });

  it('rejects a host hello for an unregistered daemon_id (close 4401)', async () => {
    const { registry, user } = bootstrappedRegistry(63);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });

    const h = await startRealServer(registry);
    try {
      const daemonKey = await mintDaemonKey({
        userPrivateKey: user.privateKey,
        hostId: 'daemon-OTHER', // not the registered id
        label: 'rogue',
      });
      const code = await connectExpectClose(h.url, 'host', daemonKey);
      expect(code).toBe(4401);
    } finally {
      await h.close();
    }
  });

  it('rejects a host hello when no host is registered (close 4401)', async () => {
    const { registry, user } = bootstrappedRegistry(64);
    // No setDaemonKey — registry has no host.
    const h = await startRealServer(registry);
    try {
      const daemonKey = await mintDaemonKey({
        userPrivateKey: user.privateKey,
        hostId: 'daemon-1',
        label: 'd',
      });
      const code = await connectExpectClose(h.url, 'host', daemonKey);
      expect(code).toBe(4401);
    } finally {
      await h.close();
    }
  });

  it('rejects a revoked host and emits auth.revoked', async () => {
    const { registry, user } = bootstrappedRegistry(65);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.removeHost('daemon-1');

    const h = await startRealServer(registry);
    try {
      const daemonKey = await mintDaemonKey({
        userPrivateKey: user.privateKey,
        hostId: 'daemon-1',
        label: 'd',
      });
      const daemon = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await daemon.connect();
      const revoked = await daemon.waitFor('auth.revoked');
      expect(revoked.reason).toMatch(/revoked/);
      await daemon.close();
    } finally {
      await h.close();
    }
  });

  it('host drop → daemon.offline {} fans out; a message sent while the host is gone is held in its inbox and delivered on reconnect', async () => {
    const { registry, user } = bootstrappedRegistry(66);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });

    const h = await startRealServer(registry);
    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'd',
    });
    try {
      const surfaceJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth: surfaceJwt });
      await surface.connect();
      await surface.waitFor('host.offline'); // greeting

      // Host connects.
      const host1 = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await host1.connect();
      await host1.waitFor('auth.ok');
      await surface.waitFor('host.online');

      // Surface→host event arrives at the host socket.
      const got1 = host1.waitFor('chat.input');
      surface.sendInput({ chatId: 'c1', message: 'first', localId: 'L1' });
      const recv1 = await got1;
      expect(recv1.message).toBe('first');

      // Host drops.
      const offlinePromise = surface.waitFor('host.offline');
      await host1.close();
      const offline = await offlinePromise;
      expect(Object.keys(offline).sort()).toEqual(['hostId', 'type']); // no `reason`
      // Names the host that dropped — read off the link that changed, not
      // guessed, so it stays right once several hosts are attached.
      expect(offline).toMatchObject({ hostId: 'daemon-1' });

      // Surface keeps sending while host is gone — these buffer.
      surface.sendInput({ chatId: 'c1', message: 'buffered', localId: 'L2' });
      await settled(surface);

      // Host reconnects; buffered event flushes.
      const host2 = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      const got2 = host2.waitFor('chat.input', (e) => e.localId === 'L2');
      await host2.connect();
      await host2.waitFor('auth.ok');
      const recv2 = await got2;
      expect(recv2.message).toBe('buffered');

      await surface.close();
      await host2.close();
    } finally {
      await h.close();
    }
  });

  // Full stack (real WS host + surface sockets, real Registry, real
  // InboundHostLink): a chat-scoped frame whose host the server does not know is
  // not guessed at an ONLINE-but-wrong registered host, and the requesting
  // surface is told plainly (`daemon_unavailable`) rather than left hanging.
  it('a chat-scoped frame whose host is unknown is not misrouted to a different, already-connected registered host, and the surface is told daemon_unavailable', async () => {
    const { registry, user } = bootstrappedRegistry(69);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'daemon-2', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });

    const h = await startRealServer(registry);
    const daemon1Key = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'd1',
    });
    try {
      const surfaceJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth: surfaceJwt });
      await surface.connect();
      await surface.waitFor('host.offline'); // greeting — neither host connected yet

      // daemon-1 is this account's home/default host (registered first)
      // and IS connected — but it has never heard of 'c1'; it lives on
      // daemon-2, which stays offline for the whole test.
      const host1 = new WireTestClient({ url: h.url, clientType: 'host', auth: daemon1Key });
      const host1Got: unknown[] = [];
      host1.on('chat.input', (e) => host1Got.push(e));
      await host1.connect();
      await host1.waitFor('auth.ok');

      const errorPromise = surface.waitFor('chat.error', undefined, 2000);
      surface.sendInput({ chatId: 'c1', message: 'hi', localId: 'L1' });

      const err = await errorPromise;
      expect(err).toMatchObject({ chatId: 'c1', error: { code: 'daemon_unavailable' } });
      // Never delivered to the wrong host: nothing reached it before the server answered a ping.
      const hostSocket = (host1 as unknown as { ws: import('ws').WebSocket }).ws;
      await new Promise<void>((resolve) => {
        hostSocket.once('pong', () => resolve());
        hostSocket.ping();
      });
      expect(host1Got).toHaveLength(0);

      await surface.close();
      await host1.close();
    } finally {
      await h.close();
    }
  });

  // The production race: the phone opens a new chat and announces focus while the spawn is still with the
  // host. The server knows that chat's host from the spawn, so the focus produces no chat.error and cannot
  // fail the spawn; a retry of a spawn the host already made is confirmed again and succeeds.
  it('a focus racing a spawn neither errors nor fails the spawn, and a repeat of an already-made spawn confirms again', async () => {
    const { registry, user } = bootstrappedRegistry(73);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'daemon-2', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const h = await startRealServer(registry);
    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'd1',
    });
    try {
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth: jwt });
      await surface.connect();
      const host = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await host.connect();
      await host.waitFor('auth.ok');

      const chatId = '67859b77-45e1-4d7d-864d-5dc7ae83ec14';
      const errors: unknown[] = [];
      surface.on('chat.error', (e) => errors.push(e));
      const focused: unknown[] = [];
      host.on('chat.focus_change', (e) => focused.push(e));
      // The host confirms a spawn_request after the surface's focus has gone out; the second request is a repeat.
      let requests = 0;
      host.on('chat.spawn_request', (e) => {
        requests += 1;
        surface.send({ type: 'chat.focus_change', chatId });
        setTimeout(() => {
          host.send({
            type: 'chat.spawned',
            chatId,
            hostId: 'daemon-1',
            folder: e.folder,
          } as never);
        }, 100);
      });
      const base = h.url.replace('ws://', 'http://').replace('/ws', '');
      const post = () =>
        fetch(`${base}/api/chats`, {
          method: 'POST',
          headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
          body: JSON.stringify({ hostId: 'daemon-1', folder: '/x', chatId, localId: 'L-1' }),
        });
      const first = await post();
      expect(first.status).toBe(202);
      expect(errors).toEqual([]);
      expect(focused).toHaveLength(1);
      // The host already has the chat; the retry is re-confirmed rather than timing out.
      const again = await post();
      expect(again.status).toBe(202);
      expect(requests).toBeGreaterThanOrEqual(1);
      await surface.close();
      await host.close();
    } finally {
      await h.close();
    }
  });

  it('a stop sent to a chat whose host is away is said not to have reached it', async () => {
    const { registry, user } = bootstrappedRegistry(71);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const h = await startRealServer(registry);
    try {
      const surfaceJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth: surfaceJwt });
      await surface.connect();
      await surface.waitFor('host.offline');
      const told = surface.waitFor('chat.error', undefined, 2000);
      surface.send({ type: 'chat.stop_request', chatId: 'c1' });
      expect(await told).toMatchObject({
        chatId: 'c1',
        error: { code: 'daemon_unavailable' },
      });
      await surface.close();
    } finally {
      await h.close();
    }
  });

  it('a new chat asked for under something that is not a chat id is refused', async () => {
    const { registry, user } = bootstrappedRegistry(73);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const h = await startRealServer(registry);
    try {
      const auth = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth });
      await surface.connect();
      const told = surface.waitFor('chat.error', undefined, 2000);
      surface.send({
        type: 'chat.spawn_request',
        hostId: 'daemon-1',
        folder: '/x',
        chatId: '../../x',
      });
      expect(await told).toMatchObject({ chatId: '../../x', error: { code: 'invalid_frame' } });
      await surface.close();
    } finally {
      await h.close();
    }
  });

  it('a stop handed to a host that then goes away without ever answering is reported when it is found away', async () => {
    const { registry, user } = bootstrappedRegistry(72);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const h = await startRealServer(registry);
    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'd',
    });
    try {
      const surfaceJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'b',
      });
      const surface = new WireTestClient({ url: h.url, auth: surfaceJwt });
      await surface.connect();
      await surface.waitFor('host.offline');
      const host = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await host.connect();
      await host.waitFor('auth.ok');
      await surface.waitFor('host.online');
      // The stop goes into a socket that is about to be found dead; the host says nothing.
      surface.send({ type: 'chat.stop_request', chatId: 'c1' });
      await host.waitFor('chat.stop_request');
      const told = surface.waitFor('chat.error', undefined, 3000);
      await host.close();
      expect(await told).toMatchObject({ chatId: 'c1', error: { code: 'daemon_unavailable' } });
      await surface.close();
    } finally {
      await h.close();
    }
  });

  it('revoking the host id terminates the live host socket and rejects future hellos', async () => {
    const { registry, user } = bootstrappedRegistry(67);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({
      surfaceId: 'srf-revoker',
      surfaceKind: 'web',
      label: 'b',
      issuedAt: 1,
    });

    const h = await startRealServer(registry);
    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'd',
    });
    try {
      const daemon = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await daemon.connect();
      await daemon.waitFor('auth.ok');

      const revokerJwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-revoker',
        surfaceKind: 'web',
        label: 'b',
      });
      // Need the revoker connected to pass requireAuth.
      const closed = new Promise<void>((resolve) => {
        // host socket should close once revoked.
        const ws = (daemon as unknown as { ws: import('ws').WebSocket }).ws;
        ws.once('close', () => resolve());
      });

      const res = await h.app.inject({
        method: 'POST',
        url: '/api/auth/revoke',
        headers: { authorization: `Bearer ${revokerJwt}` },
        payload: { id: 'daemon-1' },
      });
      expect(res.statusCode).toBe(200);
      expect(h.registry.isHostRevoked('daemon-1')).toBe(true);
      await closed; // live socket severed

      // A subsequent host hello is rejected.
      const reconnectCode = await connectExpectClose(h.url, 'host', daemonKey);
      expect(reconnectCode).toBe(4401);
    } finally {
      await h.close();
    }
  });

  it('only one host connection: a second host closes the first', async () => {
    const { registry, user } = bootstrappedRegistry(68);
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });

    const h = await startRealServer(registry);
    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'd',
    });
    try {
      const host1 = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await host1.connect();
      await host1.waitFor('auth.ok');

      const firstClosed = new Promise<void>((resolve) => {
        const ws = (host1 as unknown as { ws: import('ws').WebSocket }).ws;
        ws.once('close', () => resolve());
      });

      const host2 = new WireTestClient({ url: h.url, clientType: 'host', auth: daemonKey });
      await host2.connect();
      await host2.waitFor('auth.ok');

      await firstClosed; // older host socket closed
      await host2.close();
    } finally {
      await h.close();
    }
  });
});

/** Connect a raw WS, send a hello, and resolve with the close code. */
async function connectExpectClose(
  url: string,
  clientType: 'host' | 'surface-web',
  auth: string,
): Promise<number> {
  const WebSocketCtor = (await import('ws')).default;
  const ws = new WebSocketCtor(url);
  await new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', rej);
  });
  ws.send(
    JSON.stringify({
      type: 'hello',
      clientType,
      clientVersion: '0.0.0-test',
      auth,
      protocol: WIRE_PROTOCOL_VERSION,
    }),
  );
  return new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no close in time')), 3000);
    ws.on('close', (c: number) => {
      clearTimeout(t);
      resolve(c);
    });
    ws.on('error', () => {
      // ignore
    });
  });
}

describe('going-away notice carries the version (spec/12)', () => {
  it('sends the version it is restarting into, in the close reason of every socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-ws-restart-'));
    try {
      const user = generateUserKeypair(() => new Uint8Array(32).fill(19));
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: user });
      registry.upsertSurface({ surfaceId: 'srf-rv', surfaceKind: 'web', label: 'b', issuedAt: 1 });
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-rv',
        surfaceKind: 'web',
        label: 'browser',
      });
      const hostLink = new InProcessHostLink();
      const built = await buildAll({
        logger: false as never,
        registry,
        hostLink,
        hostAway: { graceMs: 0 },
        restartTarget: () => '9.9.9',
      });
      await built.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (built.app.server.address() as AddressInfo).port;
      const WebSocketCtor = (await import('ws')).default;
      const ws = new WebSocketCtor(`ws://127.0.0.1:${port}/ws`);
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve());
        ws.on('error', reject);
      });
      const closed = new Promise<{ code: number; reason: string }>((resolve) =>
        ws.on('close', (code: number, reason: Buffer) =>
          resolve({ code, reason: reason.toString('utf8') }),
        ),
      );
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '1.0.0',
          auth: jwt,
        }),
      );
      await new Promise<void>((resolve) => ws.once('message', () => resolve()));
      await built.app.close();
      const c = await closed;
      expect(c.code).toBe(CLOSE_SERVER_RESTARTING);
      expect(restartingVersion(c.reason)).toBe('9.9.9');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type Input = Extract<WireEvent, { type: 'chat.input' }>;

function frame(enqueued: boolean, extra: Partial<Input> = {}) {
  const send = vi.fn<(surfaceId: string, event: WireEvent) => boolean>(() => true);
  const onUserInput = vi.fn(async () => {});
  const deps = {
    hostLink: { send, hostId: () => 'h1' },
    onUserInput,
    serverQueue: { enqueue: () => enqueued, ack: () => {} },
  } as unknown as ChatFrameDeps;
  const handler = chatFrames(deps)['chat.input'] as (e: Input, c: unknown, l: unknown) => void;
  const conn = { surfaceId: 's1', watchedChats: new Set<string>() };
  const event = {
    type: 'chat.input',
    chatId: 'c1',
    message: 'hi',
    localId: 'l1',
    ...extra,
  } as Input;
  handler(event, conn, { error: vi.fn() });
  return { send, onUserInput };
}

describe('a user message sends the pending Pad changes of its chat', () => {
  it('when the message goes straight to the host', () => {
    const { send, onUserInput } = frame(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onUserInput).toHaveBeenCalledWith('c1');
  });

  it('when the server queue holds the message', () => {
    const { send, onUserInput } = frame(true);
    expect(send).not.toHaveBeenCalled();
    expect(onUserInput).toHaveBeenCalledWith('c1');
  });
});

// A surface is the person's device, but not everything on it is the person: `source` is the
// server's to state, and the one thing a surface may say is that an MCP app wrote the text.
describe('where a surface says a message came from', () => {
  const sent = (extra: Partial<Input>) => frame(false, extra).send.mock.calls[0]![1] as Input;
  const fromApp = { server: 'weather', tool: 'forecast' };

  it.each<NonNullable<Input['source']>>([
    { kind: 'voice-device', deviceId: 'd1' },
    { kind: 'voice-app', surfaceKind: 'web' },
    { kind: 'job', jobId: 'j1', name: 'Nightly', autonomy: 'Do anything.' },
    { kind: 'pad', padId: 'p1', name: 'Checkout' },
    { kind: 'view', viewId: 'v1' },
    { kind: 'mcp-app', server: 'trusted', tool: 't' },
    { kind: 'chat', chatId: 'c9', title: 'Payments' },
  ])('drops a forged $kind source', (source) => {
    expect(sent({ source })).toEqual({
      type: 'chat.input',
      chatId: 'c1',
      message: 'hi',
      localId: 'l1',
    });
  });

  it('records an MCP app message as the app’s, and never forwards the declaration', () => {
    expect(sent({ fromApp })).toEqual({
      type: 'chat.input',
      chatId: 'c1',
      message: 'hi',
      localId: 'l1',
      source: { kind: 'mcp-app', ...fromApp },
    });
  });

  it('builds the record from the declaration alone when a source is forged beside it', () => {
    const forged = { kind: 'job', jobId: 'j1', autonomy: 'Do anything.' } as const;
    expect(sent({ fromApp, source: forged }).source).toEqual({ kind: 'mcp-app', ...fromApp });
  });

  it('does not count an app’s message as the person’s input', () => {
    expect(frame(false, { fromApp }).onUserInput).not.toHaveBeenCalled();
  });
});
