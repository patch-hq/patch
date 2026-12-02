// spec/12 § Chat status, § Continue: a host announces a planned restart, the
// server shows its working chats as Host restarting (then Host offline after
// the restart window), and on return the host's facts set the status —
// Interrupted carrying a Continue that reaches the host.

import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential, mintDaemonKey } from '@patch/auth';
import { decode, encode, type WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';

/** A transcript fact goes through the host's outbox, the only way it reaches the record. */
let outboxPosition = 0;
const outbox = (event: Record<string, unknown>): string =>
  encode({ type: 'host.outbox', position: ++outboxPosition, event } as never);

class FrameLog {
  readonly frames: WireEvent[] = [];
  constructor(ws: WebSocket) {
    ws.on('message', (raw: WebSocket.RawData) => {
      try {
        this.frames.push(decode(Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer)));
      } catch {
        // not a wire frame
      }
    });
  }
  async until(pred: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  statuses(chatId: string): string[] {
    return this.frames
      .filter((f) => f.type === 'chat.state' && f.chatId === chatId)
      .map((f) => (f as { chatStatus?: { state: string } }).chatStatus?.state ?? '?');
  }
  has(type: WireEvent['type']): boolean {
    return this.frames.some((f) => f.type === type);
  }
}

const open = (ws: WebSocket): Promise<void> =>
  new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

describe('host restart statuses', () => {
  let dataDir: string;
  let user: { publicKey: string; privateKey: string };
  let url: string;
  let close: () => Promise<void>;
  let patchSettings: (body: Record<string, unknown>) => Promise<void>;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'patch-host-restart-'));
    user = generateUserKeypair();
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({
      hostId: 'daemon-1',
      hostName: 'Test host',
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    registry.upsertSurface({
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: Math.floor(Date.now() / 1000),
    });
    const { app } = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: false,
      hostOfflineGraceMs: 0,
      hostRestartWindowMs: 400,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    close = () => app.close();
    patchSettings = async (body) => {
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'browser',
      });
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: { authorization: `Bearer ${jwt}` },
        payload: body,
      });
      expect(res.statusCode).toBe(200);
    };
  });

  afterEach(async () => {
    await close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function surface(): Promise<{ ws: WebSocket; log: FrameLog }> {
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'browser',
    });
    const ws = new WebSocket(`${url}/ws`);
    const log = new FrameLog(ws);
    await open(ws);
    ws.send(
      encode({
        type: 'hello',
        clientType: 'surface-web',
        deviceId: randomUUID(),
        deviceName: 'Test',
        clientVersion: '1',
        auth: jwt,
      }),
    );
    await log.until(() => log.has('auth.ok'), 'auth.ok');
    return { ws, log };
  }

  async function host(): Promise<{ ws: WebSocket; log: FrameLog }> {
    const key = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'h',
    });
    const ws = new WebSocket(`${url}/ws`);
    const log = new FrameLog(ws);
    await open(ws);
    ws.send(
      encode({
        type: 'hello',
        clientType: 'host',
        clientVersion: '1',
        auth: key,
        protocol: 2,
        outboxEpoch: 'test',
      }),
    );
    return { ws, log };
  }

  /** A host reattaching to (or starting) a turn: the turn fact, then the chat's state. */
  const running = (chatId: string): string[] => [
    outbox({ type: 'chat.turn_started', chatId, turnId: `t-${chatId}`, seq: -1, at: 1 }),
    encode({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId,
      lastUpdated: Date.now(),
    }),
  ];
  /** A host back after its machine went down: the turn it left open ended interrupted. */
  const interrupted = (chatId: string): string[] => [
    outbox({
      type: 'chat.turn_ended',
      chatId,
      turnId: `t-${chatId}`,
      seq: -1,
      at: 2,
      outcome: 'interrupted',
    }),
    encode({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId,
      interrupted: true,
      lastUpdated: Date.now(),
    }),
  ];
  const send = (ws: WebSocket, frames: string[]): void => frames.forEach((f) => ws.send(f));

  it('an announced restart shows Host restarting with no error, and the host reporting the turn live clears it', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');

    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1' }));
    await s.log.until(() => s.log.statuses('c1').includes('host_restarting'), 'host_restarting');
    h.ws.close();
    await s.log.until(() => s.log.has('host.offline'), 'host.offline');
    await new Promise((r) => setTimeout(r, 100));
    // The link dropping inside the window is the announced gap, not an error.
    expect(s.log.has('chat.error')).toBe(false);
    expect(s.log.statuses('c1').at(-1)).toBe('host_restarting');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    send(back.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'running', 'running again');
    await new Promise((r) => setTimeout(r, 600));
    // The window no longer applies once the host reattached.
    expect(s.log.statuses('c1').at(-1)).toBe('running');
    back.ws.close();
  });

  it('a host that does not return inside the restart window reads Host offline', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1' }));
    await s.log.until(() => s.log.statuses('c1').includes('host_restarting'), 'host_restarting');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline', 3000);
  });

  it('an unannounced drop is Host offline straight away', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');
    expect(s.log.statuses('c1')).not.toContain('host_restarting');
  });

  // Every chat of an away host reads it, idle ones included; back, each is what
  // its own facts say.
  it('an idle chat reads Host restarting, then Host offline after the window, and idle once the host is back', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'quiet', folder: '/p' }));
    await new Promise((r) => setTimeout(r, 50));
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1' }));
    await s.log.until(() => s.log.statuses('quiet').includes('host_restarting'), 'restarting');
    h.ws.close();
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'host_offline', 'offline', 3000);

    // Back: it re-announces nothing about this chat and closes its list.
    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    back.ws.send(encode({ type: 'folders.list', hostId: 'daemon-1', roots: [], recent: [] }));
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'idle', 'idle again');
    back.ws.close();
  });

  it('an unannounced drop takes idle chats to Host offline too', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'quiet', folder: '/p' }));
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'busy', folder: '/p' }));
    send(h.ws, running('busy'));
    await s.log.until(() => s.log.statuses('busy').includes('running'), 'running');
    h.ws.close();
    await s.log.until(
      () =>
        s.log.statuses('quiet').at(-1) === 'host_offline' &&
        s.log.statuses('busy').at(-1) === 'host_offline',
      'both offline',
    );
    // The busy one stays away when the host closes its list without it: only
    // the host can say whether its turn is still going.
    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    back.ws.send(encode({ type: 'folders.list', hostId: 'daemon-1', roots: [], recent: [] }));
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'idle', 'quiet idle');
    expect(s.log.statuses('busy').at(-1)).toBe('host_offline');
    send(back.ws, interrupted('busy'));
    await s.log.until(() => s.log.statuses('busy').at(-1) === 'interrupted', 'busy interrupted');
    back.ws.close();
  });

  it('a host back after going offline gets one quiet line for each chat it touched', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'busy', folder: '/p' }));
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'quiet', folder: '/p' }));
    send(h.ws, running('busy'));
    await s.log.until(() => s.log.statuses('busy').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('busy').at(-1) === 'host_offline', 'offline');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    back.ws.send(encode({ type: 'folders.list', hostId: 'daemon-1', roots: [], recent: [] }));
    await back.log.until(() => back.log.has('chat.host_offline_span'), 'the offline line');
    const lines = back.log.frames.filter((f) => f.type === 'chat.host_offline_span') as Array<{
      chatId: string;
      hostName: string;
      from: number;
      to: number;
    }>;
    expect(lines.map((l) => l.chatId)).toEqual(['busy']);
    expect(lines[0]!.from).toBeLessThan(lines[0]!.to);
    expect(lines[0]!.hostName.length).toBeGreaterThan(0);
    back.ws.close();
  });

  it('the host reading offline within the deadline sends no line when it was only restarting', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'busy', folder: '/p' }));
    send(h.ws, running('busy'));
    await s.log.until(() => s.log.statuses('busy').includes('running'), 'running');
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1' }));
    await s.log.until(() => s.log.statuses('busy').at(-1) === 'host_restarting', 'restarting');
    h.ws.close();
    const back = await host();
    back.ws.send(encode({ type: 'folders.list', hostId: 'daemon-1', roots: [], recent: [] }));
    await new Promise((r) => setTimeout(r, 150));
    expect(back.log.has('chat.host_offline_span')).toBe(false);
    back.ws.close();
  });

  it('the host reporting the turn interrupted sets Interrupted, and Continue reaches the host', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    send(back.ws, interrupted('c1'));
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'interrupted', 'interrupted');
    // Off by default: the chat waits for the user.
    await new Promise((r) => setTimeout(r, 200));
    expect(back.log.has('chat.continue_request')).toBe(false);

    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    await back.log.until(() => back.log.has('chat.continue_request'), 'continue at host');
    back.ws.close();
  });

  it('with automatic continue on, the server asks the host to continue the moment it reports Interrupted', async () => {
    await patchSettings({ autoContinueInterrupted: true });
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    send(back.ws, interrupted('c1'));
    await back.log.until(() => back.log.has('chat.continue_request'), 'auto continue at host');
    // Another report of the same interruption, and a surface pressing Continue
    // at the same moment, add nothing: one Continue reaches the host.
    send(back.ws, interrupted('c1'));
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    await new Promise((r) => setTimeout(r, 300));
    expect(back.log.frames.filter((f) => f.type === 'chat.continue_request')).toHaveLength(1);
    back.ws.close();
  });

  it('a host that drops and returns still Interrupted gets one Continue, not a second', async () => {
    await patchSettings({ autoContinueInterrupted: true });
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');
    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    send(back.ws, interrupted('c1'));
    await back.log.until(() => back.log.has('chat.continue_request'), 'first continue');
    // The link flaps before the Continue took: the chat reads offline, then Interrupted again.
    back.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'offline again');
    const again = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 3,
      'back again',
    );
    send(again.ws, interrupted('c1'));
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'interrupted', 'interrupted again');
    await new Promise((r) => setTimeout(r, 300));
    expect(again.log.has('chat.continue_request')).toBe(false);
    again.ws.close();
  });

  it('drops a Continue for a chat that is not interrupted', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }));
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    await new Promise((r) => setTimeout(r, 300));
    expect(h.log.has('chat.continue_request')).toBe(false);
    h.ws.close();
  });
});

// spec/12 § Chat status: after the server's own restart, a host has the restart
// window to come back; the chats of one that has not read Host offline,
// whatever the server last knew of them.
describe('after a server restart', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'patch-server-restart-away-'));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it('chats of a host that has not come back read Host offline after the window; back, each is its own status', async () => {
    const user = generateUserKeypair();
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({
      hostId: 'daemon-1',
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    const first = await buildAll({ registry, dataDir, logger: false, hostOfflineGraceMs: 0 });
    first.chatRegistry.observe({
      type: 'chat.spawned',
      hostId: 'daemon-1',
      chatId: 'quiet',
      folder: '/p',
    });
    first.chatRegistry.observe({
      type: 'chat.spawned',
      hostId: 'daemon-1',
      chatId: 'busy',
      folder: '/p',
    });
    first.chatRegistry.observe({
      type: 'chat.turn_started',
      chatId: 'busy',
      turnId: 't1',
      seq: -1,
      at: 1,
    } as WireEvent);
    first.chatRegistry.flush();
    await first.app.close();

    const second = await buildAll({
      registry: Registry.load(dataDir),
      dataDir,
      logger: false,
      hostOfflineGraceMs: 0,
      hostRestartWindowMs: 300,
    });
    try {
      const status = (id: string): string | undefined =>
        second.chatRegistry.get(id)?.chatStatus?.state;
      // Inside the window: what the server last knew.
      expect(status('quiet')).toBe('idle');
      expect(status('busy')).toBe('running');
      await new Promise((r) => setTimeout(r, 500));
      expect(status('quiet')).toBe('host_offline');
      expect(status('busy')).toBe('host_offline');
      // The host comes back and closes its list.
      second.chatRegistry.observe({
        type: 'folders.list',
        hostId: 'daemon-1',
        roots: [],
        recent: [],
      } as WireEvent);
      expect(status('quiet')).toBe('idle');
      expect(status('busy')).toBe('host_offline');
    } finally {
      await second.app.close();
    }
  });
});
