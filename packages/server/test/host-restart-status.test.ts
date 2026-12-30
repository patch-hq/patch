// spec/12 § Chat status, § Continue: a host announces a planned restart, the
// server shows its working chats as Host restarting (then Host offline after
// the restart window), and on return the host's facts set the status —
// Failed carrying a Continue that reaches the host.

import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential, mintDaemonKey } from '@patch/auth';
import { decode, encode, type WireEvent, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { RecordStore } from '../src/record-store.js';
import { observe } from './helpers/observe.js';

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

const RESTART_WINDOW_MS = 400;

describe('host restart statuses', () => {
  let dataDir: string;
  let user: { publicKey: string; privateKey: string };
  let url: string;
  let close: () => Promise<void>;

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
    registry.setDaemonKey({
      hostId: 'daemon-2',
      hostName: 'Other host',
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
      hostAway: { graceMs: 0, restartWindowMs: RESTART_WINDOW_MS, minReportedOutageMs: 0 },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    close = () => app.close();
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
        protocol: WIRE_PROTOCOL_VERSION,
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

  async function host(hostId = 'daemon-1'): Promise<{ ws: WebSocket; log: FrameLog }> {
    const key = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId,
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
        protocol: WIRE_PROTOCOL_VERSION,
        outboxEpoch: 'test',
      }),
    );
    return { ws, log };
  }

  /** Every frame the server was already going to send has gone out: a second connection got its answer after them. */
  async function barrier(): Promise<void> {
    const extra = await surface();
    extra.ws.close();
  }

  const facts = (chatId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    chatId,
    turns: [],
    requests: [],
    pending: 0,
    owed: null,
    retrying: null,
    declaredQuestion: false,
    toolSince: null,
    failed: null,
    accountId: null,
    ...over,
  });
  /** What a host sends when it holds these chats (and, with `complete`, only these). */
  const snapshot = (chats: Record<string, unknown>[], complete = false): string =>
    encode({
      type: 'host.chat_facts',
      hostId: 'daemon-1',
      chats,
      ...(complete ? { complete } : {}),
    } as never);
  const turnOf = (chatId: string) => [{ turnId: `t-${chatId}`, branchId: 'main' }];
  /** A host reattaching to (or starting) a turn: its facts, then the chat's state. */
  const running = (chatId: string): string[] => [
    snapshot([facts(chatId, { turns: turnOf(chatId) })]),
    encode({
      type: 'chat.state',
      permissionMode: 'bypassPermissions',
      chatId,
      lastUpdated: Date.now(),
    }),
  ];
  /** A host back after its machine went down: the turn it left open stopped without a result. */
  const stopped = (chatId: string): string[] => [
    snapshot([facts(chatId, { failed: { code: 'turn_stopped', message: '' } })], true),
  ];
  /** A host back with nothing in flight: it names no chat. */
  const attached = (...chats: Record<string, unknown>[]): string => snapshot(chats, true);
  const send = (ws: WebSocket, frames: string[]): void => frames.forEach((f) => ws.send(f));
  /** A host announcing a chat, and the state that puts it in the lists. */
  const spawn = (ws: WebSocket, chatId: string): void => {
    ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId, folder: '/p' }));
    ws.send(
      encode({ type: 'chat.state', permissionMode: 'auto', chatId, lastUpdated: Date.now() }),
    );
  };

  it('an announced restart shows Host restarting with no error, and the host reporting the turn live clears it', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');

    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1', reason: 'restart' }));
    await s.log.until(() => s.log.statuses('c1').includes('host_restarting'), 'host_restarting');
    const offlineFrames = (): number =>
      s.log.frames.filter((f) => f.type === 'host.offline').length;
    const before = offlineFrames();
    h.ws.close();
    await barrier();
    // The link dropping inside the window is the announced gap: not an error, not offline.
    expect(s.log.has('chat.error')).toBe(false);
    expect(offlineFrames()).toBe(before);
    expect(s.log.statuses('c1').at(-1)).toBe('host_restarting');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    send(back.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'running', 'running again');
    await new Promise((r) => setTimeout(r, RESTART_WINDOW_MS + 200));
    // The window no longer applies once the host reattached.
    expect(s.log.statuses('c1').at(-1)).toBe('running');
    back.ws.close();
  });

  it('a host that does not return inside the restart window reads Host offline', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1', reason: 'update' }));
    await s.log.until(() => s.log.statuses('c1').includes('host_restarting'), 'host_restarting');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline', 3000);
    expect(s.log.frames.filter((f) => f.type === 'host.offline').at(-1)).toEqual({
      type: 'host.offline',
      hostId: 'daemon-1',
      reason: 'did not come back after the update',
    });
  });

  it('an unannounced drop is Host offline straight away', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');
    expect(s.log.statuses('c1')).not.toContain('host_restarting');
  });

  it('a frame the record finishes with after the host dropped does not take the chat back to running', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');

    const append = RecordStore.prototype.append;
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const held = vi.spyOn(RecordStore.prototype, 'append').mockImplementation(async function (
      this: RecordStore,
      events,
    ) {
      await released;
      return append.call(this, events);
    });
    try {
      h.ws.send(
        encode({
          type: 'chat.state',
          permissionMode: 'auto',
          chatId: 'c1',
          name: 'the late frame',
          lastUpdated: Date.now(),
        }),
      );
      await vi.waitFor(() => expect(held).toHaveBeenCalled());
      h.ws.close();
      await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');
      const before = s.log.statuses('c1').length;
      release();
      await s.log.until(() => s.log.statuses('c1').length > before, 'the late frame');
      expect(s.log.statuses('c1').slice(before)).toEqual(['host_offline']);
      expect(s.log.frames.filter((f) => f.type === 'chat.state').at(-1)).toMatchObject({
        name: 'the late frame',
      });
    } finally {
      release();
      held.mockRestore();
    }
  });

  // Every chat of an away host reads it, idle ones included; back, each is what
  // its own facts say.
  it('an idle chat reads Host restarting, then Host offline after the window, and idle once the host is back', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'quiet');
    await s.log.until(() => s.log.statuses('quiet').length > 0, 'quiet listed');
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1', reason: 'restart' }));
    await s.log.until(() => s.log.statuses('quiet').includes('host_restarting'), 'restarting');
    h.ws.close();
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'host_offline', 'offline', 3000);

    // Back: it re-announces nothing about this chat and closes its list.
    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    back.ws.send(attached());
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'idle', 'idle again');
    back.ws.close();
  });

  it('a restart announced over a link that never drops stops reading Host restarting when the window ends', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'quiet');
    await s.log.until(() => s.log.statuses('quiet').length > 0, 'quiet listed');
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1', reason: 'update' }));
    await s.log.until(() => s.log.statuses('quiet').includes('host_restarting'), 'restarting');
    // The host never went: once the window ends the chat reads its own status, not offline.
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'idle', 'idle again', 3000);
    expect(s.log.statuses('quiet')).not.toContain('host_offline');
    h.ws.close();
  });

  it('a restart announced by one host for another is dropped', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'quiet');
    await s.log.until(() => s.log.statuses('quiet').length > 0, 'quiet listed');
    const other = await host('daemon-2');
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'other online',
    );
    other.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1', reason: 'update' }));
    await barrier();
    expect(s.log.statuses('quiet')).not.toContain('host_restarting');
    other.ws.close();
    h.ws.close();
  });

  it('an unannounced drop takes idle chats to Host offline too', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'quiet');
    spawn(h.ws, 'busy');
    send(h.ws, running('busy'));
    await s.log.until(() => s.log.statuses('busy').includes('running'), 'running');
    h.ws.close();
    await s.log.until(
      () =>
        s.log.statuses('quiet').at(-1) === 'host_offline' &&
        s.log.statuses('busy').at(-1) === 'host_offline',
      'both offline',
    );
    // The host states the busy chat's turn was cut off, and names nothing else.
    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    back.ws.send(attached(facts('busy', { failed: { code: 'turn_stopped', message: '' } })));
    await s.log.until(() => s.log.statuses('quiet').at(-1) === 'idle', 'quiet idle');
    await s.log.until(() => s.log.statuses('busy').at(-1) === 'failed', 'busy failed');
    back.ws.close();
  });

  it('a host back after going offline gets one quiet line for each chat it interrupted, none for an idle one', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'busy');
    spawn(h.ws, 'accepted');
    h.ws.send(encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'quiet', folder: '/p' }));
    send(h.ws, running('busy'));
    h.ws.send(snapshot([facts('accepted', { pending: 1 })]));
    await s.log.until(() => s.log.statuses('busy').includes('running'), 'running');
    await s.log.until(() => s.log.statuses('accepted').includes('running'), 'accepted running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('busy').at(-1) === 'host_offline', 'offline');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    back.ws.send(attached());
    await back.log.until(() => back.log.has('chat.host_offline_span'), 'the offline line');
    const lines = back.log.frames.filter((f) => f.type === 'chat.host_offline_span') as Array<{
      chatId: string;
      hostName: string;
      from: number;
      to: number;
    }>;
    expect(lines.map((l) => l.chatId).sort()).toEqual(['accepted', 'busy']);
    expect(lines[0]!.from).toBeLessThan(lines[0]!.to);
    expect(lines[0]!.hostName.length).toBeGreaterThan(0);
    back.ws.close();
  });

  it('the host reading offline within the deadline sends no line when it was only restarting', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'busy');
    send(h.ws, running('busy'));
    await s.log.until(() => s.log.statuses('busy').includes('running'), 'running');
    h.ws.send(encode({ type: 'host.restarting', hostId: 'daemon-1', reason: 'restart' }));
    await s.log.until(() => s.log.statuses('busy').at(-1) === 'host_restarting', 'restarting');
    h.ws.close();
    const back = await host();
    back.ws.send(attached());
    await barrier();
    expect(back.log.has('chat.host_offline_span')).toBe(false);
    back.ws.close();
  });

  it('the host reporting a stopped turn sets Failed, and Continue reaches the host', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, running('c1'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    h.ws.close();
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'host_offline', 'host_offline');

    const back = await host();
    await s.log.until(
      () => s.log.frames.filter((f) => f.type === 'host.online').length >= 2,
      'back',
    );
    send(back.ws, stopped('c1'));
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'failed', 'failed');
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    await back.log.until(() => back.log.has('chat.continue_request'), 'continue at host');
    // The chat waited for the user: the one Continue that reached the host is theirs.
    expect(back.log.frames.filter((f) => f.type === 'chat.continue_request')).toHaveLength(1);
    back.ws.close();
  });

  it('a Continue the surface presses again reaches the host again', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, stopped('c1'));
    await s.log.until(() => s.log.statuses('c1').at(-1) === 'failed', 'failed');
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    await h.log.until(
      () => h.log.frames.filter((f) => f.type === 'chat.continue_request').length === 2,
      'both continues at the host',
    );
    h.ws.close();
  });

  it('drops a Continue for a chat that has not failed', async () => {
    const s = await surface();
    const h = await host();
    await s.log.until(() => s.log.has('host.online'), 'host.online');
    spawn(h.ws, 'c1');
    send(h.ws, running('c1'));
    spawn(h.ws, 'c2');
    send(h.ws, stopped('c2'));
    await s.log.until(() => s.log.statuses('c1').includes('running'), 'running');
    await s.log.until(() => s.log.statuses('c2').at(-1) === 'failed', 'failed');
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c1' }));
    s.ws.send(encode({ type: 'chat.continue_request', chatId: 'c2' }));
    await h.log.until(() => h.log.has('chat.continue_request'), 'the failed chat continues');
    expect(
      h.log.frames
        .filter((f) => f.type === 'chat.continue_request')
        .map((f) => (f as { chatId: string }).chatId),
    ).toEqual(['c2']);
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

  it('every chat of a host that has not come back reads Host restarting, then Host offline once the window ends', async () => {
    const user = generateUserKeypair();
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({
      hostId: 'daemon-1',
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    const first = await buildAll({ registry, dataDir, logger: false, hostAway: { graceMs: 0 } });
    await observe(first.chatState, {
      type: 'chat.spawned',
      hostId: 'daemon-1',
      chatId: 'quiet',
      folder: '/p',
    });
    await observe(first.chatState, {
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'quiet',
      lastUpdated: Date.now(),
    });
    await observe(first.chatState, {
      type: 'chat.spawned',
      hostId: 'daemon-1',
      chatId: 'busy',
      folder: '/p',
    });
    await observe(first.chatState, {
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'busy',
      lastUpdated: Date.now(),
    });
    await observe(first.chatState, {
      type: 'host.chat_facts',
      hostId: 'daemon-1',
      chats: [
        {
          chatId: 'busy',
          turns: [{ turnId: 't1', branchId: 'main' }],
          requests: [],
          pending: 0,
          owed: null,
          retrying: null,
          declaredQuestion: false,
          toolSince: null,
          failed: null,
          accountId: null,
        },
      ],
    } as WireEvent);
    await first.chatState.settled();
    await first.app.close();

    const second = await buildAll({
      registry: Registry.load(dataDir),
      dataDir,
      logger: false,
      // Long enough for a busy computer to start the server and be asked inside it.
      hostAway: { graceMs: 0, restartWindowMs: 3_000 },
    });
    try {
      const status = async (id: string): Promise<string | undefined> =>
        (await second.chatState.open(id))?.chatStatus?.state;
      // Inside the window: the host may still be on its way back, whatever each chat was doing.
      expect(await status('quiet')).toBe('host_restarting');
      expect(await status('busy')).toBe('host_restarting');
      await vi.waitFor(
        async () => {
          expect(await status('quiet')).toBe('host_offline');
          expect(await status('busy')).toBe('host_offline');
        },
        { timeout: 10_000 },
      );
    } finally {
      await second.app.close();
    }
  }, 30_000);
});
