// What a device can make the tunnel hold, and what it can tell the target about
// itself. The device here is mostly a hostile one: it speaks the tunnel by hand,
// so nothing the honest client would have left out is left out.

import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { RelayClient, type WebSocketCtor } from '../src/client.js';
import {
  channelFor,
  clientHandshake,
  generateServerIdentity,
  toBase64Url,
  type RelaySession,
  type ServerIdentity,
} from '../src/crypto.js';
import { RelayHost, TUNNEL_LIMITS, type RelayHostOptions } from '../src/host.js';
import { closeReason } from '../src/control.js';
import {
  MAX_CHUNK,
  Msg,
  carriedHeaders,
  decodeMessage,
  encodeMessage,
  json,
  parseJson,
  type MsgType,
  type TunnelMessage,
} from '../src/tunnel.js';
import { startRelay, type TestRelay } from './target.js';

const MARK = { name: 'X-Test-Relayed', value: 'set-by-the-tunnel' };
const DEVICE = 'x-test-device';

let relay: TestRelay;
let target: Server;
let wss: WebSocketServer;
let identity: ServerIdentity;
let host: RelayHost;
/** Headers of every socket the target was opened. */
let socketHeaders: IncomingHttpHeaders[];
/** Request bodies the target was sent and is deliberately not reading. */
let unread: number;
/** Body bytes the target has read. */
let received: number;
/** A download far larger than the kernel takes in for sockets nobody reads. */
const LARGE = 192 * 1024 * 1024;
/** Bytes of it the target has given out. */
let handedOut: number;

// These tests push megabytes through real encryption and real sockets; on a
// busy machine that takes seconds, and only a deadline in the code under test
// may fail one of them.
vi.setConfig({ testTimeout: 60_000 });

async function until<T>(pick: () => T | undefined | null | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = pick();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function startHost(over: Partial<RelayHostOptions> = {}): Promise<void> {
  host = new RelayHost({
    relayUrl: relay.url,
    identity,
    target: `http://127.0.0.1:${(target.address() as AddressInfo).port}`,
    backoffMs: { min: 20, max: 100 },
    relayedHeader: MARK,
    ...over,
  });
  host.start();
  await until(() => host.status().connected);
}

beforeEach(async () => {
  socketHeaders = [];
  unread = 0;
  received = 0;
  handedOut = 0;
  relay = await startRelay();
  target = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://x').pathname;
    if (pathname === '/headers') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.headers));
    } else if (pathname === '/deny') {
      // Answers before reading a byte of the body, as a route does when the token is wrong.
      res.writeHead(401).end('no');
    } else if (pathname === '/unread') {
      unread++;
    } else if (pathname === '/large') {
      const more = (): void => {
        while (handedOut < LARGE) {
          handedOut += MAX_CHUNK;
          if (!res.write(new Uint8Array(MAX_CHUNK))) return void res.once('drain', more);
        }
        res.end();
      };
      more();
    } else {
      let bytes = 0;
      req.on('data', (c: Buffer) => {
        bytes += c.length;
        received += c.length;
      });
      req.on('end', () => res.writeHead(200).end(String(bytes)));
    }
  });
  wss = new WebSocketServer({ server: target, path: '/ws' });
  wss.on('connection', (sock, req) => {
    socketHeaders.push(req.headers);
    sock.on('message', (data) => sock.send(String((data as Buffer).length)));
  });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
  identity = generateServerIdentity();
});

afterEach(async () => {
  host.stop();
  for (const s of wss.clients) s.terminate();
  wss.close();
  target.closeAllConnections();
  await new Promise<void>((r) => target.close(() => r()));
  await relay.close();
});

const deviceUrl = (): string =>
  `${relay.url}/v1/connect?channel=${channelFor(identity.publicKey)}&role=client`;

const connect = (): Promise<RelayClient> =>
  RelayClient.connect(
    {
      url: relay.url,
      channel: channelFor(identity.publicKey),
      serverKey: toBase64Url(identity.publicKey),
    },
    { WebSocket: WebSocket as unknown as WebSocketCtor },
  );

/** The tunnel's id for a device, as the target is told it. */
async function deviceId(client: RelayClient): Promise<string> {
  const res = await client.fetch('/headers');
  return (JSON.parse(new TextDecoder().decode(res.body)) as Record<string, string>)[
    DEVICE
  ] as string;
}

/** A device that speaks the tunnel by hand, and keeps everything it is told. */
class RawDevice {
  readonly got: TunnelMessage[] = [];
  private constructor(
    private readonly ws: WebSocket,
    private readonly session: RelaySession,
  ) {
    ws.on('message', (data: Buffer) => {
      const m = decodeMessage(session.open(new Uint8Array(data)));
      this.got.push({ ...m, payload: m.payload.slice() });
    });
  }

  static async connect(headers: Record<string, string> = {}): Promise<RawDevice> {
    const handshake = clientHandshake(identity.publicKey);
    const ws = new WebSocket(deviceUrl(), { headers });
    const frames: { data: Buffer; isBinary: boolean }[] = [];
    const collect = (data: Buffer, isBinary: boolean): void => void frames.push({ data, isBinary });
    ws.on('message', collect);
    await until(() => frames.length >= 1);
    ws.send(handshake.hello);
    await until(() => frames.length >= 2);
    ws.off('message', collect);
    return new RawDevice(
      ws,
      handshake.finish(new Uint8Array((frames[1] as { data: Buffer }).data)),
    );
  }

  send(type: MsgType, stream: number, payload?: Uint8Array): void {
    this.ws.send(this.session.seal(encodeMessage(type, stream, payload)));
  }

  request(
    stream: number,
    method: string,
    path: string,
    headers: Record<string, string> = {},
  ): void {
    this.send(Msg.ReqHead, stream, json({ method, path, headers }));
  }

  /** `bytes` of body, in frames. */
  body(stream: number, bytes: number): void {
    for (let at = 0; at < bytes; at += MAX_CHUNK) {
      this.send(Msg.ReqBody, stream, new Uint8Array(Math.min(MAX_CHUNK, bytes - at)));
    }
  }

  of(stream: number, type: MsgType): TunnelMessage | undefined {
    return this.got.find((m) => m.stream === stream && m.type === type);
  }

  /** The reason the host gave for refusing `stream`. */
  async refusal(stream: number, ms?: number): Promise<string> {
    const m = await until(() => this.of(stream, Msg.Error), ms);
    return parseJson<{ message: string }>(m.payload).message;
  }

  /** The answer to a request on `stream`: its status and its body as text. */
  async answer(stream: number): Promise<{ status: number; text: string }> {
    await until(() => this.of(stream, Msg.ResEnd));
    const head = parseJson<{ status: number }>(
      (this.of(stream, Msg.ResHead) as TunnelMessage).payload,
    );
    const text = this.got
      .filter((m) => m.stream === stream && m.type === Msg.ResBody)
      .map((m) => new TextDecoder().decode(m.payload))
      .join('');
    return { status: head.status, text };
  }

  close(): void {
    this.ws.close();
  }
}

describe('what a device can tell the target about itself', () => {
  const FORGED = {
    'CF-Connecting-IP': '203.0.113.9',
    'cf-access-jwt-assertion': 'forged',
    'X-Forwarded-For': '203.0.113.9',
    'x-forwarded-proto': 'https',
    'X-Forwarded-Host': 'elsewhere.example',
    Forwarded: 'for=203.0.113.9',
    'X-Real-IP': '203.0.113.9',
    'True-Client-IP': '203.0.113.9',
    Via: '1.1 elsewhere.example',
    Host: 'elsewhere.example',
    'x-test-relayed': 'set-by-the-device',
    Authorization: 'Bearer abc',
  };

  it('never who it is: forwarding headers are dropped, and the relayed mark is the tunnel’s', async () => {
    await startHost();
    const device = await RawDevice.connect();
    device.request(1, 'GET', '/headers', FORGED);
    device.send(Msg.ReqEnd, 1);
    const seen = JSON.parse((await device.answer(1)).text) as Record<string, string>;
    expect(seen['authorization']).toBe('Bearer abc');
    expect(seen['x-test-relayed']).toBe('set-by-the-tunnel');
    expect(seen['host']).toMatch(/^127\.0\.0\.1:/);
    expect(Object.keys(seen).filter((k) => /forward|^cf-|real-ip|client-ip|^via$/.test(k))).toEqual(
      [],
    );
    device.close();
  });

  it('marks a request that has a body too', async () => {
    await startHost();
    const client = await connect();
    const res = await client.fetch('/headers', {
      method: 'POST',
      headers: { ...FORGED },
      body: 'x',
    });
    const seen = JSON.parse(new TextDecoder().decode(res.body)) as Record<string, string>;
    expect(seen['x-test-relayed']).toBe('set-by-the-tunnel');
    expect(seen['cf-connecting-ip']).toBeUndefined();
    client.close();
  });

  it('marks every socket it opens', async () => {
    await startHost();
    const client = await connect();
    const socket = client.openSocket('/ws');
    await until(() => socket.readyState === 1);
    expect(socketHeaders).toHaveLength(1);
    expect(socketHeaders[0]?.['x-test-relayed']).toBe('set-by-the-tunnel');
    client.close();
  });

  it('leaves those headers behind at the device’s end as well', () => {
    expect(carriedHeaders(Object.entries(FORGED))).toEqual({
      'x-test-relayed': 'set-by-the-device',
      authorization: 'Bearer abc',
    });
  });
});

describe('a device that never completes the handshake', () => {
  it('cannot fill the channel: a real device still gets in, and the idle ones go at the deadline', async () => {
    await startHost({ limits: { handshakeMs: 2000 } });
    const closed: { code: number; reason: string }[] = [];
    const idle = Array.from({ length: 16 }, () => new WebSocket(deviceUrl()));
    for (const ws of idle) {
      ws.on('close', (code: number, reason: Buffer) =>
        closed.push({ code, reason: reason.toString() }),
      );
    }
    await until(() => closed.length === 1);
    expect(closed[0]).toEqual({
      code: 4410,
      reason: 'its place was needed, and it had not signed in',
    });
    const client = await connect();
    expect((await client.fetch('/headers')).status).toBe(200);
    await until(() => closed.length === 16);
    expect(closed.at(-1)).toEqual({ code: 4410, reason: 'no handshake within 2000 ms' });
    client.close();
  });

  it('keeps its place once it has', async () => {
    await startHost({ limits: { handshakeMs: 1000 } });
    const client = await connect();
    await new Promise((r) => setTimeout(r, 1500));
    expect(client.closed).toBe(false);
    expect((await client.fetch('/headers')).status).toBe(200);
    client.close();
  });

  it('is refused, with the reason, when every place is held by a signed-in device', async () => {
    await startHost({ deviceHeader: DEVICE, limits: { devices: 1 } });
    const first = await connect();
    host.signedIn(await deviceId(first));
    await expect(connect()).rejects.toThrow(/4410 the server already has 1 devices connected/);
    first.close();
  });

  it('cuts a long reason to what a close frame carries', () => {
    expect(closeReason(undefined)).toBe('closed by the server');
    expect(new TextEncoder().encode(closeReason('é'.repeat(200))).length).toBeLessThanOrEqual(123);
  });
});

describe('a device that has not signed in', () => {
  it('gives its place to newer devices, and a signed-in one never does', async () => {
    await startHost({ deviceHeader: DEVICE });
    const mine = await connect();
    host.signedIn(await deviceId(mine));
    const strangers: RelayClient[] = [];
    // Each completes the handshake and then says nothing, far past the channel's sixteen places.
    for (let i = 0; i < 30; i++) strangers.push(await connect());
    await until(() => strangers.filter((c) => !c.closed).length === 14);
    expect(mine.closed).toBe(false);
    expect((await mine.fetch('/headers')).status).toBe(200);
    mine.close();
    for (const c of strangers) c.close();
  });

  it('has a deadline to sign in, which a signed-in device has met', async () => {
    await startHost({ deviceHeader: DEVICE, limits: { signInMs: 1500 } });
    const signed = await connect();
    host.signedIn(await deviceId(signed));
    const stranger = await connect();
    await until(() => stranger.closed);
    expect(signed.closed).toBe(false);
    signed.close();
  });

  it('may leave less waiting than it may once signed in', async () => {
    await startHost({ deviceHeader: DEVICE, limits: { preSignInBufferedBytes: 100_000 } });
    const device = await connect();
    const id = await deviceId(device);
    const send = async (): Promise<string> => {
      const socket = device.openSocket('/ws');
      const answer = new Promise<string>((done) => {
        socket.onmessage = (ev) => done(String(ev.data));
        socket.onerror = (ev) => done(ev.message);
      });
      await until(() => socket.readyState === 1);
      socket.send(new Uint8Array(300_000));
      return answer;
    };
    expect(await send()).toMatch(/more than 100000 bytes are waiting/);
    host.signedIn(id);
    expect(await send()).toBe('300000');
    device.close();
  });

  it('cannot name itself as another device', async () => {
    await startHost({ deviceHeader: DEVICE });
    const client = await connect();
    const res = await client.fetch('/headers', { headers: [[DEVICE, 'someone-else']] });
    expect(JSON.parse(new TextDecoder().decode(res.body))[DEVICE]).not.toBe('someone-else');
    client.close();
  });

  it('has a new id each time it connects, beside the same stand-in for its address', async () => {
    await relay.close();
    relay = await startRelay({ trustedProxy: 'x-forwarded-for' });
    await startHost({ deviceHeader: DEVICE });
    const seen: string[][] = [];
    for (let i = 0; i < 2; i++) {
      const device = await RawDevice.connect({ 'x-forwarded-for': '203.0.113.5' });
      device.request(1, 'GET', '/headers');
      device.send(Msg.ReqEnd, 1);
      const headers = JSON.parse((await device.answer(1)).text) as Record<string, string>;
      seen.push((headers[DEVICE] as string).split('.'));
      device.close();
    }
    const [[id, from], [nextId, nextFrom]] = seen as [string[], string[]];
    expect(nextId).not.toBe(id);
    expect(from).toMatch(/^[\w-]{22}$/);
    expect(nextFrom).toBe(from);
  });
});

describe('what a device can make the tunnel hold', () => {
  it('drops a request whose body stops arriving, and says so', async () => {
    await startHost({ limits: { streamIdleMs: 500 } });
    const device = await RawDevice.connect();
    device.request(1, 'POST', '/count');
    device.request(3, 'POST', '/count');
    device.body(3, 1000);
    expect(await device.refusal(1)).toBe('the upload stalled: nothing arrived for 500 ms');
    expect(await device.refusal(3)).toBe('the upload stalled: nothing arrived for 500 ms');

    // The session is still good, and the dropped streams hold nothing.
    device.request(5, 'POST', '/count');
    device.body(5, 1000);
    device.send(Msg.ReqEnd, 5);
    expect(await device.answer(5)).toEqual({ status: 200, text: '1000' });
    device.close();
  });

  it('drops a socket message that stops arriving, and says so', async () => {
    await startHost({ limits: { streamIdleMs: 500 } });
    const device = await RawDevice.connect();
    device.send(Msg.WsOpen, 1, json({ path: '/ws', protocols: [] }));
    await until(() => device.of(1, Msg.WsOpened));
    device.send(Msg.WsPart, 1, new Uint8Array(1000));
    expect(await device.refusal(1)).toMatch(/stalled/);
    await until(() => wss.clients.size === 0);
    device.close();
  });

  it('does not time a request out while it waits for the answer', async () => {
    await startHost({ limits: { streamIdleMs: 100 } });
    const device = await RawDevice.connect();
    device.request(1, 'POST', '/unread');
    device.body(1, 10);
    device.send(Msg.ReqEnd, 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(device.of(1, Msg.Error)).toBeUndefined();
    device.close();
  });

  it('refuses a body over the cap, with the cap', async () => {
    await startHost({ limits: { bodyBytes: 100_000 } });
    const client = await connect();
    await expect(
      client.fetch('/count', { method: 'POST', body: new Uint8Array(200_000) }),
    ).rejects.toThrow('request body too large: the tunnel carries at most 100000 bytes');
    const ok = await client.fetch('/count', { method: 'POST', body: new Uint8Array(100_000) });
    expect(new TextDecoder().decode(ok.body)).toBe('100000');
    client.close();
  });

  it('refuses a socket message over the cap', async () => {
    await startHost({ limits: { bodyBytes: 100_000 } });
    const client = await connect();
    const socket = client.openSocket('/ws');
    await until(() => socket.readyState === 1);
    let error = '';
    socket.onerror = (ev) => (error = ev.message);
    socket.send(new Uint8Array(300_000));
    await until(() => error);
    expect(error).toBe('socket message too large: the tunnel carries at most 100000 bytes');
    client.close();
  });

  it('bounds what one device has waiting across all its streams when the target is not taking it', async () => {
    const bound = 2 * 1024 * 1024;
    await startHost({ limits: { deviceBufferedBytes: bound } });
    const device = await RawDevice.connect();
    // The kernel takes in megabytes per socket for a target that is not reading, and how many
    // varies, so the bodies go on until what is waiting behind that is over the bound.
    const streams = [1, 3, 5, 7];
    for (const id of streams) device.request(id, 'POST', '/unread');
    const reason = await until(() => {
      const error = device.got.find((m) => m.type === Msg.Error);
      if (!error) for (const id of streams) device.body(id, 256 * 1024);
      return error;
    });
    expect(parseJson<{ message: string }>(reason.payload).message).toBe(
      `the server is not taking this device’s data as fast as it arrives: more than ${bound} bytes are waiting`,
    );
    expect(unread).toBeGreaterThan(0);

    // Another device is not held to what this one has waiting.
    const other = await connect();
    const res = await other.fetch('/count', { method: 'POST', body: new Uint8Array(1000) });
    expect(new TextDecoder().decode(res.body)).toBe('1000');
    other.close();
    device.close();
  });

  it('reads an answer no faster than the relay takes it, and opens no more streams meanwhile', async () => {
    // A relay with one device, whose requests it passes on before it stops reading the answers.
    const stalled = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    const handshake = clientHandshake(identity.publicKey);
    let request = (_stream: number, _path: string): void => undefined;
    stalled.on('connection', (ws) => {
      const pass = (bytes: Uint8Array): void =>
        ws.send(Buffer.concat([Buffer.of(0, 0, 0, 1), bytes]));
      ws.send(JSON.stringify({ type: 'challenge', nonce: 'n' }));
      ws.once('message', () => {
        ws.send(JSON.stringify({ type: 'ready' }));
        ws.send(JSON.stringify({ type: 'open', cid: 1 }));
        pass(handshake.hello);
        ws.once('message', (reply: Buffer) => {
          const session = handshake.finish(new Uint8Array(reply.subarray(4)));
          request = (stream, path) => {
            const head = json({ method: 'GET', path, headers: {} });
            pass(session.seal(encodeMessage(Msg.ReqHead, stream, head)));
            pass(session.seal(encodeMessage(Msg.ReqEnd, stream)));
          };
          ws.pause();
          request(1, '/large');
        });
      });
    });
    await new Promise<void>((r) => stalled.once('listening', r));
    const relayUrl = `ws://127.0.0.1:${(stalled.address() as AddressInfo).port}`;
    try {
      await startHost({ relayUrl, limits: { deviceBufferedBytes: 16 * 1024 } });
      await until(() => handedOut > 0);
      for (let before = -1; before !== handedOut; ) {
        before = handedOut;
        await new Promise((r) => setTimeout(r, 1000));
      }
      expect(handedOut).toBeLessThan(LARGE / 2);
      request(3, '/unread');
      await new Promise((r) => setTimeout(r, 300));
      expect(unread).toBe(0);
    } finally {
      for (const ws of stalled.clients) ws.terminate();
      stalled.close();
    }
  });

  it('passes a body to the target as it arrives, and brings back an answer that comes before its end', async () => {
    await startHost();
    const device = await RawDevice.connect();
    device.request(1, 'POST', '/count');
    device.body(1, 1000);
    await until(() => received === 1000);
    device.send(Msg.ReqEnd, 1);
    expect(await device.answer(1)).toEqual({ status: 200, text: '1000' });

    device.request(3, 'POST', '/deny');
    device.body(3, 1000);
    expect((await device.answer(3)).status).toBe(401);
    device.close();
  });

  it('refuses a stream past the number a device may hold, with the number', async () => {
    await startHost({ limits: { streamsPerDevice: 2 } });
    const device = await RawDevice.connect();
    for (const id of [1, 3, 5]) device.request(id, 'POST', '/count');
    expect(await device.refusal(5)).toBe('too many open streams: a device may hold 2 at once');
    device.close();
  });

  it('has defaults that clear the largest upload a client makes', () => {
    expect(TUNNEL_LIMITS.bodyBytes).toBeGreaterThan(70 * 1024 * 1024);
    expect(TUNNEL_LIMITS.deviceBufferedBytes).toBeGreaterThanOrEqual(TUNNEL_LIMITS.bodyBytes);
  });
});
