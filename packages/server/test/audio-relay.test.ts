// Cross-host audio relay (audio-relay.ts, spec/07 § Voice is a per-host
// capability) — real server, real WSS on the surface-facing leg of
// `/audio/:sessionId`; the other leg is the host link. The host LINK
// itself is `InProcessHostLink` (a synchronous test seam already used by
// `voice-token.test.ts`): a real host socket's hello handshake is async and
// its own `host.host`/`chat.spawned` frames race the auth completing (b1's
// own daemon-connect test proves the handshake elsewhere), which has nothing
// to do with what this file actually verifies — the relay's routing/piping.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { AUDIO_RELAY_READY_TIMEOUT_MS } from '../src/audio-relay.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

function waitOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

interface Received {
  data: Buffer;
  isBinary: boolean;
}

/**
 * Collects every message from the moment it's constructed — a refusal frame
 * can arrive the instant the WSS opens (the relay sends it as soon as it can
 * resolve the session, with nothing else to wait on), so attaching a listener
 * only after `await`ing 'open' can lose it: 'open' and 'message' can both be
 * delivered in the same underlying socket read, ahead of the microtask that
 * `await` resumes on. Mirrors `b1-real-ws.test.ts`'s `FrameLog`.
 */
class MessageLog {
  private readonly received: Received[] = [];
  constructor(ws: WebSocket) {
    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      this.received.push({
        data: Array.isArray(data) ? Buffer.concat(data) : (data as Buffer),
        isBinary,
      });
    });
  }
  async next(timeoutMs = 3000): Promise<Received> {
    const start = Date.now();
    while (this.received.length === 0) {
      if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for message');
      await new Promise((r) => setTimeout(r, 10));
    }
    return this.received.shift() as Received;
  }
}

/** The close a socket saw: its code and reason. */
function waitCloseFrame(
  ws: WebSocket,
  timeoutMs = 3000,
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for close')), timeoutMs);
    ws.once('close', (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString('utf8') });
    });
  });
}

function waitClose(ws: WebSocket, timeoutMs = 3000): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for close')), timeoutMs);
    ws.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function waitFor<T>(pred: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      const found = pred();
      if (found !== undefined) {
        resolve(found);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`waitFor: no match after ${timeoutMs}ms`));
        return;
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe('audio relay: tunnelled over the host link', () => {
  let dataDir: string;
  let serverUrl: string;
  let serverPort: number;
  let closeServer: () => Promise<void>;
  let user: { publicKey: string; privateKey: string };
  let hostLink: InProcessHostLink;

  const HOST_ID = 'daemon-remote-1';
  const CHAT_ID = 'chat-on-remote-1';
  let audioCalls: { active(): number };

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'patch-audio-relay-tunnel-'));
    user = generateUserKeypair();

    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({
      hostId: HOST_ID,
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    registry.upsertSurface({
      surfaceId: 'srf-audio-relay-tunnel-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: Math.floor(Date.now() / 1000),
    });

    hostLink = new InProcessHostLink();
    hostLink.setHostId(HOST_ID);

    const { app, calls } = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: false,
      internalToken: 'test-internal-token-not-for-prod-aaaa',
      hostLink,
    });
    audioCalls = calls;
    await app.listen({ port: 0, host: '127.0.0.1' });

    await hostLink.emit({
      type: 'host.host',
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      hostId: HOST_ID,
      hostName: 'Tom’s MacBook Pro',
      platform: 'darwin',
      arch: 'arm64',
      hostVersion: '0.1.0',
      updateAvailable: false,
      permissionModeDefault: 'default',
      backends: [],
      components: [],
    } as unknown as WireEvent);
    await hostLink.emit({
      type: 'chat.spawned',
      chatId: CHAT_ID,
      hostId: HOST_ID,
      folder: '/home/tom/project',
    });
    const addr = app.server.address() as AddressInfo;
    serverPort = addr.port;
    serverUrl = `ws://127.0.0.1:${serverPort}`;
    closeServer = () => app.close();
  });

  afterEach(async () => {
    await closeServer();
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** Mints a voice note's session. `dial` connects to it and starts it, as a surface does. */
  async function mintToken() {
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-audio-relay-tunnel-1',
      surfaceKind: 'web',
      label: 'browser',
    });
    const res = await fetch(`http://127.0.0.1:${serverPort}/api/voice/token`, {
      method: 'POST',
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ chatId: CHAT_ID, role: 'voice-note', surfaceKind: 'web' }),
    });
    expect(res.status).toBe(200);
    const minted = (await res.json()) as { token: string; sessionId: string; audioUrl: string };
    const connect = (first: string): WebSocket => {
      const ws = new WebSocket(`${serverUrl}${minted.audioUrl}`);
      ws.once('open', () => ws.send(first));
      return ws;
    };
    const start = (over: object = {}): string =>
      JSON.stringify({
        type: 'audio.session_start',
        chatId: CHAT_ID,
        role: 'voice-note',
        token: minted.token,
        ...over,
      });
    return { sessionId: minted.sessionId, start, connect, dial: () => connect(start()) };
  }

  /** The socket is open and its host has been asked to bridge it. */
  async function joined(ws: WebSocket, sessionId: string): Promise<void> {
    await waitOpen(ws);
    await waitFor(() =>
      hostLink.sent.find(
        ({ event }) => event.type === 'patch.audio_relay.open' && event.sessionId === sessionId,
      ),
    );
  }

  const askedOfHost = () =>
    hostLink.sent.filter(({ event }) => event.type.startsWith('patch.audio_relay.'));

  it.each([
    ['no token', { token: undefined }],
    ['a token the account did not sign', { token: 'forged' }],
    ['a role the token was not minted for', { role: 'voice-call' }],
    ['some other frame', { type: 'audio.speak' }],
  ])('knowing the session id opens nothing: %s', async (_name, over) => {
    const { sessionId, start, connect, dial } = await mintToken();
    const intruder = connect(start(over));
    const log = new MessageLog(intruder);
    const closed = waitClose(intruder);
    expect(JSON.parse((await log.next()).data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'auth_failed',
    });
    expect(await closed).toBe(4401);
    expect(askedOfHost()).toEqual([]);
    expect(audioCalls.active()).toBe(0);
    // The session is still there for the surface it was minted for.
    const owner = dial();
    await joined(owner, sessionId);
    owner.close();
  });

  it("a token opens its own session and not another's", async () => {
    const mine = await mintToken();
    const other = await mintToken();
    expect(await waitClose(other.connect(mine.start()))).toBe(4401);
    expect(askedOfHost()).toEqual([]);
  });

  it('opens the bridge over the host link, then tunnels a text frame up and a binary frame down, tagged by sessionId', async () => {
    const { sessionId, start, dial } = await mintToken();
    const client = dial();
    const clientLog = new MessageLog(client);
    await waitOpen(client);

    // The server asked THIS host (not a direct dial) to bridge the session.
    const openFrame = await waitFor(() =>
      hostLink.sent.find((s) => s.event.type === 'patch.audio_relay.open' && s.hostId === HOST_ID),
    );
    expect((openFrame.event as { sessionId: string }).sessionId).toBe(sessionId);

    // Up leg: the surface's text frame is tunnelled, base64, tagged with this sessionId.
    const upFrame = await waitFor(() =>
      hostLink.sent.find(
        (s) =>
          s.event.type === 'patch.audio_relay.frame' &&
          (s.event as { sessionId: string }).sessionId === sessionId,
      ),
    );
    const upEvent = upFrame.event as { data: string; binary: boolean };
    expect(upEvent.binary).toBe(false);
    expect(Buffer.from(upEvent.data, 'base64').toString('utf8')).toBe(start());

    // Down leg: the "daemon" (simulated) tunnels a binary PCM frame back; the
    // surface receives it as a real binary WS frame, not the JSON envelope.
    const pcm = Buffer.from(new Int16Array([1, 2, 3, -1]).buffer);
    await hostLink.emit(
      {
        type: 'patch.audio_relay.frame',
        sessionId,
        data: pcm.toString('base64'),
        binary: true,
      } as unknown as WireEvent,
      HOST_ID,
    );
    const down = await clientLog.next();
    expect(down.isBinary).toBe(true);
    expect(Buffer.compare(down.data, pcm)).toBe(0);

    client.close();
  });

  it('refuses one frame over the audio limit, so a replay goes up in pieces; the pieces all arrive, in order', async () => {
    const { sessionId, dial } = await mintToken();
    const tunnelled = (id: string): number[] =>
      hostLink.sent
        .filter(
          (s) =>
            s.event.type === 'patch.audio_relay.frame' &&
            (s.event as { sessionId: string }).sessionId === id &&
            (s.event as { binary: boolean }).binary,
        )
        .map((s) => Buffer.from((s.event as { data: string }).data, 'base64').readInt16LE(0));

    // Three minutes of 16 kHz PCM16 in one frame is far over what an audio socket may carry.
    const whole = dial();
    await waitOpen(whole);
    const refused = waitCloseFrame(whole);
    whole.send(Buffer.alloc(3 * 60 * 16000 * 2));
    expect((await refused).reason).toMatch(/bytes allowed on an audio session/);
    expect(tunnelled(sessionId)).toEqual([]);

    // The same audio in 40 ms pieces (what live audio sends) is carried whole and in order.
    const second = await mintToken();
    const client = second.dial();
    await waitOpen(client); // the pieces follow the first frame at once, while its token is checked
    const pieces = (3 * 60 * 16000) / 640;
    for (let i = 0; i < pieces; i++) {
      const piece = new Int16Array(640);
      piece[0] = i % 30000;
      client.send(Buffer.from(piece.buffer));
    }
    await waitFor(() => tunnelled(second.sessionId).length >= pieces || undefined, 20000);
    expect(tunnelled(second.sessionId)).toEqual(
      Array.from({ length: pieces }, (_, i) => i % 30000),
    );
    client.close();
  });

  it("tells the surface host_unreachable when the host's local bridge fails (patch.audio_relay.error) — NO FALLBACK", async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    await joined(client, sessionId);
    await hostLink.emit(
      {
        type: 'patch.audio_relay.error',
        sessionId,
        code: 'connect_failed',
        message: 'voice is not installed on this host',
      } as unknown as WireEvent,
      HOST_ID,
    );
    const got = await clientLog.next();
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
    });
    await closePromise;
  });

  it('tells the surface host_unreachable, loudly, when the owning host goes offline MID-SESSION', async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    await joined(client, sessionId);
    hostLink.forget(HOST_ID);
    const got = await clientLog.next();
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
    });
    await closePromise;
  });

  it('refuses with a named host_unreachable when an online host never confirms the tunnelled session', async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client, 12_000);
    await joined(client, sessionId);
    const got = await clientLog.next(12_000);
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
      message: expect.stringContaining('did not answer the call setup'),
    });
    expect(
      hostLink.sent.some(
        (s) =>
          s.event.type === 'patch.audio_relay.close' &&
          (s.event as { sessionId: string }).sessionId === sessionId,
      ),
    ).toBe(true);
    await closePromise;
  }, 20_000);

  it('does not refuse a tunnelled session once the host has confirmed it (ready)', async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    const clientLog = new MessageLog(client);
    await joined(client, sessionId);
    await hostLink.emit(
      { type: 'patch.audio_relay.ready', sessionId } as unknown as WireEvent,
      HOST_ID,
    );
    await new Promise((r) => setTimeout(r, AUDIO_RELAY_READY_TIMEOUT_MS + 500));
    expect(client.readyState).toBe(WebSocket.OPEN);
    await expect(clientLog.next(200)).rejects.toThrow('timeout');
    client.close();
  }, 20_000);

  it('counts a live call while its socket is open, and none after it closes', async () => {
    expect(audioCalls.active()).toBe(0);
    const { sessionId, dial } = await mintToken();
    const client = dial();
    await joined(client, sessionId);
    await waitFor(() => (audioCalls.active() === 1 ? true : undefined));
    client.close();
    await waitFor(() => (audioCalls.active() === 0 ? true : undefined));
  });

  it('refuses a second socket on a live session, and the first keeps working', async () => {
    const { sessionId, dial } = await mintToken();
    const first = dial();
    const firstLog = new MessageLog(first);
    await joined(first, sessionId);

    const second = dial();
    const secondLog = new MessageLog(second);
    const secondClosed = waitClose(second);
    const refusal = await secondLog.next();
    expect(JSON.parse(refusal.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'session_not_found',
      message: `voice session already connected: ${sessionId}`,
    });
    expect(await secondClosed).toBe(4400);
    // The refusal did not close or re-open the host's half.
    expect(hostLink.sent.filter((s) => s.event.type === 'patch.audio_relay.open')).toHaveLength(1);
    expect(hostLink.sent.filter((s) => s.event.type === 'patch.audio_relay.close')).toHaveLength(0);

    const pcm = Buffer.from([1, 2, 3, 4]);
    await hostLink.emit(
      {
        type: 'patch.audio_relay.frame',
        sessionId,
        data: pcm.toString('base64'),
        binary: true,
      } as unknown as WireEvent,
      HOST_ID,
    );
    expect((await firstLog.next()).data.equals(pcm)).toBe(true);
    first.close();
  });

  it('closing the surface socket tells the host to close its half of the bridge', async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    await joined(client, sessionId);
    client.close(1000, 'paused');
    const closeFrame = await waitFor(() =>
      hostLink.sent.find(
        (s) =>
          s.event.type === 'patch.audio_relay.close' &&
          (s.event as { sessionId: string }).sessionId === sessionId,
      ),
    );
    expect(closeFrame.hostId).toBe(HOST_ID);
    expect(closeFrame.event).toMatchObject({ code: 1000, reason: 'paused' });
  });

  it("a patch.audio_relay.close FROM the host closes the surface's own socket the way the host's closed", async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    const closePromise = waitCloseFrame(client);
    await joined(client, sessionId);
    await hostLink.emit(
      {
        type: 'patch.audio_relay.close',
        sessionId,
        code: 1000,
        reason: 'ended_by_agent',
      } as unknown as WireEvent,
      HOST_ID,
    );
    // The surface sees the agent's hang-up as an end, not a dropped line.
    expect(await closePromise).toEqual({ code: 1000, reason: 'ended_by_agent' });
  });

  it("a host close whose code can only be reported (1006) closes the surface's socket bare", async () => {
    const { sessionId, dial } = await mintToken();
    const client = dial();
    const closePromise = waitCloseFrame(client);
    await joined(client, sessionId);
    await hostLink.emit(
      {
        type: 'patch.audio_relay.close',
        sessionId,
        code: 1006,
        reason: '',
      } as unknown as WireEvent,
      HOST_ID,
    );
    expect((await closePromise).code).toBe(1005);
  });

  it('refuses a sessionId this server never minted a route for (session_not_found, then closes)', async () => {
    const client = new WebSocket(`${serverUrl}/audio/not-a-real-session`);
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    const got = await clientLog.next();
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'session_not_found',
    });
    expect(await closePromise).toBe(4400);
  });

  it('still closes with 4400 when the unknown sessionId is too long for a close reason (123 bytes)', async () => {
    const client = new WebSocket(`${serverUrl}/audio/${'é'.repeat(100)}`);
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    const got = await clientLog.next();
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'session_not_found',
    });
    expect(await closePromise).toBe(4400);
  });

  it('refuses a session whose host has gone offline since the token was minted (host_unreachable)', async () => {
    const { sessionId, dial } = await mintToken();
    hostLink.forget(HOST_ID);
    const client = dial();
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    const got = await clientLog.next();
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
    });
    await closePromise;
  });
});
