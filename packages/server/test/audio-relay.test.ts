// Cross-host audio relay (audio-relay.ts, spec/07 § Voice is a per-host
// capability) — real server, real WSS on both legs of `/audio/:sessionId`
// (the surface-facing socket AND a bare `ws` server standing in for the
// host's own :3003 audio WSS, which this relay never talks to in-process —
// it only knows the address a `host.host` report names). The host LINK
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
import WebSocket, { WebSocketServer } from 'ws';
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

describe("audio relay: /audio/:sessionId routes to the session's own host", () => {
  let dataDir: string;
  let serverUrl: string;
  let serverPort: number;
  let closeServer: () => Promise<void>;
  let user: { publicKey: string; privateKey: string };
  let hostLink: InProcessHostLink;
  let fakeUpstream: WebSocketServer;
  let fakeUpstreamPort: number;

  const HOST_ID = 'daemon-mac-1';
  const CHAT_ID = 'chat-on-mac-1';

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'patch-audio-relay-'));
    user = generateUserKeypair();

    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({
      hostId: HOST_ID,
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    registry.upsertSurface({
      surfaceId: 'srf-audio-relay-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: Math.floor(Date.now() / 1000),
    });

    // Stand-in for the Mac host's own audio WSS at :3003 — a bare `ws`
    // server, exactly as reachable-but-otherwise-opaque as the real thing is
    // to this relay (it only pipes bytes; it never runs the STT/TTS pipeline).
    fakeUpstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => fakeUpstream.once('listening', resolve));
    fakeUpstreamPort = (fakeUpstream.address() as AddressInfo).port;

    hostLink = new InProcessHostLink();
    hostLink.setHostId(HOST_ID);

    const { app } = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: false,
      internalToken: 'test-internal-token-not-for-prod-aaaa',
      hostLink,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });

    // The chat's host self-describes with an audioRelayHost pointing at the
    // fake upstream, and spawns the chat this test relays a session for —
    // AFTER buildAll, whose wiring (chatRegistry.observe, wsHub's host cache)
    // is what actually listens for these; emitting earlier is emitting to no
    // one, since `InProcessHostLink.emit` delivers synchronously to
    // whatever is subscribed at the moment it is called.
    hostLink.emit({
      type: 'host.host',
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      autoJobUsage: [],
      hostId: HOST_ID,
      hostName: 'Mac',
      platform: 'darwin',
      arch: 'arm64',
      hostVersion: '0.1.0',
      updateAvailable: false,
      permissionModeDefault: 'default',
      permissionOverrides: 0,
      runsManager: false,
      audioRelayHost: `127.0.0.1:${fakeUpstreamPort}`,
      backends: [],
      components: [],
    } as unknown as WireEvent);
    hostLink.emit({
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
    fakeUpstream.close();
    await closeServer();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function mintToken(): Promise<{ sessionId: string; audioUrl: string }> {
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-audio-relay-1',
      surfaceKind: 'web',
      label: 'browser',
    });
    const res = await fetch(`http://127.0.0.1:${serverPort}/api/voice/token`, {
      method: 'POST',
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ chatId: CHAT_ID, role: 'voice-note', surfaceKind: 'web' }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { sessionId: string; audioUrl: string };
  }

  it("relays a text frame up and a binary frame down, to and from the chat's OWN host", async () => {
    const { audioUrl } = await mintToken();

    const upstreamConnected = new Promise<WebSocket>((resolve) => {
      fakeUpstream.once('connection', (ws) => resolve(ws));
    });
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const clientLog = new MessageLog(client);
    await waitOpen(client);
    const upstream = await upstreamConnected;
    const upstreamLog = new MessageLog(upstream);

    // Up leg: the surface's `audio.session_start` (a JSON text frame) arrives
    // at the host's own audio WSS unchanged.
    client.send(JSON.stringify({ type: 'audio.session_start', chatId: CHAT_ID }));
    const up = await upstreamLog.next();
    expect(up.isBinary).toBe(false);
    expect(JSON.parse(up.data.toString('utf8'))).toEqual({
      type: 'audio.session_start',
      chatId: CHAT_ID,
    });

    // Down leg: raw PCM16 binary from the "daemon" reaches the surface intact.
    const pcm = Buffer.from(new Int16Array([1, 2, 3, -1]).buffer);
    upstream.send(pcm);
    const down = await clientLog.next();
    expect(down.isBinary).toBe(true);
    expect(Buffer.compare(down.data, pcm)).toBe(0);

    client.close();
  });

  it("the host ending the call (ended_by_agent) reaches the surface as that, and the surface's close reaches the host as its own", async () => {
    for (const [from, code, reason] of [
      ['host', 1000, 'ended_by_agent'],
      ['surface', 4000, 'paused'],
    ] as const) {
      const { audioUrl } = await mintToken();
      const upstreamConnected = new Promise<WebSocket>((resolve) => {
        fakeUpstream.once('connection', (ws) => resolve(ws));
      });
      const client = new WebSocket(`${serverUrl}${audioUrl}`);
      await waitOpen(client);
      const upstream = await upstreamConnected;
      const far = from === 'host' ? client : upstream;
      const closed = waitCloseFrame(far);
      (from === 'host' ? upstream : client).close(code, reason);
      expect(await closed).toEqual({ code, reason });
    }
  });

  it('queues a frame sent before the upstream leg finishes connecting, and still delivers it in order', async () => {
    const { audioUrl } = await mintToken();
    const upstreamConnected = new Promise<WebSocket>((resolve) => {
      fakeUpstream.once('connection', (ws) => resolve(ws));
    });
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    // Sent the instant the client's own socket opens — same timing as
    // `audioSession.ts`'s real `audio.session_start`, which races the
    // relay's still-connecting upstream leg (network hop to another host).
    client.once('open', () => client.send('first'));
    const upstream = await upstreamConnected;
    const upstreamLog = new MessageLog(upstream);
    const got = await upstreamLog.next();
    expect(got.data.toString('utf8')).toBe('first');
    client.close();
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
    const { audioUrl } = await mintToken();
    hostLink.forget(HOST_ID);
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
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

describe('audio relay: tunnelled over the host link (no audioRelayHost declared)', () => {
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

    const { app, audioCalls: calls } = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: false,
      internalToken: 'test-internal-token-not-for-prod-aaaa',
      hostLink,
    });
    audioCalls = calls;
    await app.listen({ port: 0, host: '127.0.0.1' });

    // This host reports NO audioRelayHost at all — the real-world default for
    // any host that isn't co-located with the server (config.ts).
    hostLink.emit({
      type: 'host.host',
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      autoJobUsage: [],
      hostId: HOST_ID,
      hostName: 'Tom’s MacBook Pro',
      platform: 'darwin',
      arch: 'arm64',
      hostVersion: '0.1.0',
      updateAvailable: false,
      permissionModeDefault: 'default',
      permissionOverrides: 0,
      runsManager: false,
      backends: [],
      components: [],
    } as unknown as WireEvent);
    hostLink.emit({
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

  async function mintToken(): Promise<{ sessionId: string; audioUrl: string }> {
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
    return (await res.json()) as { sessionId: string; audioUrl: string };
  }

  it('opens the bridge over the host link, then tunnels a text frame up and a binary frame down, tagged by sessionId', async () => {
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const clientLog = new MessageLog(client);
    await waitOpen(client);

    // The server asked THIS host (not a direct dial) to bridge the session.
    const openFrame = await waitFor(() =>
      hostLink.sent.find((s) => s.event.type === 'patch.audio_relay.open' && s.hostId === HOST_ID),
    );
    expect((openFrame.event as { sessionId: string }).sessionId).toBe(sessionId);

    // Up leg: the surface's text frame is tunnelled, base64, tagged with this sessionId.
    client.send(JSON.stringify({ type: 'audio.session_start', chatId: CHAT_ID }));
    const upFrame = await waitFor(() =>
      hostLink.sent.find(
        (s) =>
          s.event.type === 'patch.audio_relay.frame' &&
          (s.event as { sessionId: string }).sessionId === sessionId,
      ),
    );
    const upEvent = upFrame.event as { data: string; binary: boolean };
    expect(upEvent.binary).toBe(false);
    expect(JSON.parse(Buffer.from(upEvent.data, 'base64').toString('utf8'))).toEqual({
      type: 'audio.session_start',
      chatId: CHAT_ID,
    });

    // Down leg: the "daemon" (simulated) tunnels a binary PCM frame back; the
    // surface receives it as a real binary WS frame, not the JSON envelope.
    const pcm = Buffer.from(new Int16Array([1, 2, 3, -1]).buffer);
    hostLink.emit(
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

  it("tells the surface host_unreachable when the host's local bridge fails (patch.audio_relay.error) — NO FALLBACK", async () => {
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    await waitOpen(client);
    hostLink.emit(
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
    const { audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client);
    await waitOpen(client);
    hostLink.forget(HOST_ID);
    const got = await clientLog.next();
    expect(JSON.parse(got.data.toString('utf8'))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
    });
    await closePromise;
  });

  it('refuses with a named host_unreachable when an online host never confirms the tunnelled session', async () => {
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const clientLog = new MessageLog(client);
    const closePromise = waitClose(client, 12_000);
    await waitOpen(client);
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
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const clientLog = new MessageLog(client);
    await waitOpen(client);
    hostLink.emit({ type: 'patch.audio_relay.ready', sessionId } as unknown as WireEvent, HOST_ID);
    await new Promise((r) => setTimeout(r, AUDIO_RELAY_READY_TIMEOUT_MS + 500));
    expect(client.readyState).toBe(WebSocket.OPEN);
    await expect(clientLog.next(200)).rejects.toThrow('timeout');
    client.close();
  }, 20_000);

  it('counts a live call while its socket is open, and none after it closes', async () => {
    expect(audioCalls.active()).toBe(0);
    const { audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    await waitOpen(client);
    await waitFor(() => (audioCalls.active() === 1 ? true : undefined));
    client.close();
    await waitFor(() => (audioCalls.active() === 0 ? true : undefined));
  });

  it('closing the surface socket tells the host to close its half of the bridge', async () => {
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    await waitOpen(client);
    await waitFor(() => hostLink.sent.find((s) => s.event.type === 'patch.audio_relay.open'));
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
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const closePromise = waitCloseFrame(client);
    await waitOpen(client);
    hostLink.emit(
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
    const { sessionId, audioUrl } = await mintToken();
    const client = new WebSocket(`${serverUrl}${audioUrl}`);
    const closePromise = waitCloseFrame(client);
    await waitOpen(client);
    hostLink.emit(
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
});
