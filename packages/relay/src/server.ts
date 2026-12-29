// The relay (spec/10 § Relay): a rendezvous that forwards bytes between a Patch
// server and the devices that reach it, and cannot read them. It never holds a
// key. It knows a channel (named by the hash of the server's public key, so only
// the server can hold it), how many devices are on it, and how many bytes move.
//
//   GET /v1/connect?channel=<id>&role=server|client      (WebSocket)
//
//   server  ← {"type":"challenge","nonce":…}
//   server  → {"type":"hello","publicKey":…,"signature":…}   Ed25519 over
//                                  "patch-relay-v1|<channel>|<nonce>"
//   server  ← {"type":"ready"}
//   server  ← {"type":"open","cid":N,"from":…}   a device arrived; `from` stands for its
//                                  address (`hiddenAddress`), absent when not known
//   server  ↔ binary  [cid u32 BE][opaque bytes]
//   server  ← {"type":"close","cid":N}         a device left
//   server  → {"type":"close","cid":N,"reason":…}   drop that device; it is told the reason
//
//   client  ← {"type":"ready"}                 then binary, opaque, both ways
//
// Close codes: 4400 bad request, 4401 server not proven, 4404 server offline,
// 4408 no hello in time, 4409 replaced by a newer connection of the same server,
// 4410 closed by the server, 4429 channel full, 4503 server went away.
// An address that connects too often is answered 429, before any WebSocket is opened.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { isIP, type AddressInfo } from 'node:net';
import { ed25519 } from '@noble/curves/ed25519';
import { randomBytes } from '@noble/hashes/utils';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { countedAddress, hiddenAddress, isLoopbackAddress } from './address.js';
import { closeReason } from './control.js';
import { channelFor, fromBase64Url, toBase64Url } from './crypto.js';
import { badPairSlotClaim, PAIR_SLOT_RE, PairSlotDirectory } from './pair-slots.js';

/** The headers a proxy in front may write the caller's address in. */
export const TRUSTED_PROXIES = ['x-forwarded-for', 'cf-connecting-ip'] as const;

export interface RelayServerOptions {
  port: number;
  host?: string;
  /**
   * The one of those the proxy on this machine writes; its last entry is the caller. Without
   * it nobody that proxy speaks for has a known address, so servers are told nothing of theirs.
   */
  trustedProxy?: (typeof TRUSTED_PROXIES)[number];
  /** Devices allowed on one channel at once. */
  maxClientsPerChannel?: number;
  /** Largest message the relay forwards. A transport frame is at most ~64 KiB. */
  maxMessageBytes?: number;
  /** How long a connecting server has to answer the challenge. */
  helloTimeoutMs?: number;
  /** Ping interval; a socket that misses the next pong is closed. */
  pingIntervalMs?: number;
  /** Pairing-code lookups one address may make a minute (spec/10 § Surface linking). */
  slotLookupsPerMinute?: number;
  /** Pairing-code slot claims one address may make a minute. */
  slotClaimsPerMinute?: number;
  /** Connects one address may make a minute in each role. Not counted for one whose address is not known. */
  connectsPerMinute?: number;
  /** Addresses counted at once for each kind of request; past it, the longest counted is forgotten. */
  maxCountedAddresses?: number;
  /** Bytes held for sockets slow to take them; past it, the one with the most waiting is dropped. */
  maxWaitingBytes?: number;
  /** Clock, for tests. */
  now?: () => number;
  /**
   * Told of every frame the relay forwards, exactly as the relay holds it. For
   * metering — and for the test that proves the relay holds nothing readable.
   */
  onFrame?: (frame: {
    channel: string;
    from: 'server' | 'client';
    binary: boolean;
    bytes: Uint8Array;
  }) => void;
}

export interface RelayServerHandle {
  port: number;
  stats(): { servers: number; clients: number };
  close(): Promise<void>;
}

interface Channel {
  server: WebSocket;
  clients: Map<number, { ws: WebSocket; from: string | undefined }>;
  nextCid: number;
  /** Hides devices' addresses from this server (`hiddenAddress`). */
  key: Uint8Array;
}

const CHANNEL_RE = /^[A-Za-z0-9_-]{22}$/;
/** With more than this waiting for a server, a device is read no faster than its server takes what it sends. */
const SERVER_BACKLOG = 8 * 1024 * 1024;
const SLOW_DOWN = { error: 'slow down' };

export async function createRelayServer(opts: RelayServerOptions): Promise<RelayServerHandle> {
  const maxClients = opts.maxClientsPerChannel ?? 16;
  const maxMessage = opts.maxMessageBytes ?? 128 * 1024;
  const helloTimeout = opts.helloTimeoutMs ?? 10_000;
  const pingEvery = opts.pingIntervalMs ?? 30_000;
  const channels = new Map<string, Channel>();
  const now = opts.now ?? Date.now;
  const slots = new PairSlotDirectory();
  const maxAddresses = opts.maxCountedAddresses ?? 10_000;
  const maxWaiting = opts.maxWaitingBytes ?? 256 * 1024 * 1024;
  let waiting = 0;

  /** The caller's address: the socket's, or what the trusted proxy wrote when the socket is from this machine. */
  const callerAddress = (req: IncomingMessage): string | undefined => {
    const { remoteAddress } = req.socket;
    if (remoteAddress && !isLoopbackAddress(remoteAddress)) return remoteAddress;
    const written = opts.trustedProxy && req.headers[opts.trustedProxy];
    const last = written?.toString().split(',').pop()?.trim() ?? '';
    return isIP(last) ? last : undefined;
  };
  const addressOf = (req: IncomingMessage): string =>
    callerAddress(req) ?? req.socket.remoteAddress ?? '';

  /** Forward a frame; `taken` is called once the socket has taken it, or is gone. */
  function forward(to: WebSocket, bytes: Buffer, taken?: () => void): void {
    waiting += bytes.length;
    to.send(bytes, { binary: true }, () => {
      waiting -= bytes.length;
      taken?.();
    });
    if (waiting <= maxWaiting) return;
    let most = to;
    for (const ws of wss.clients) if (ws.bufferedAmount > most.bufferedAmount) most = ws;
    most.terminate();
  }

  /** One address's minute of requests of one kind. Each call counts one more from `ip`: whether it is refused. */
  function perMinute(limit: number): (ip: string) => boolean {
    /** Oldest window first. */
    const seen = new Map<string, { windowStart: number; count: number }>();
    return (ip) => {
      const t = now();
      for (const [old, w] of seen) {
        if (t - w.windowStart < 60_000) break;
        seen.delete(old);
      }
      const mine = seen.get(ip);
      if (mine) return ++mine.count > limit;
      if (seen.size >= maxAddresses) seen.delete(seen.keys().next().value as string);
      seen.set(ip, { windowStart: t, count: 1 });
      return false;
    };
  }
  const connectsPerMinute = opts.connectsPerMinute ?? 120;
  const connectRefused = {
    server: perMinute(connectsPerMinute),
    client: perMinute(connectsPerMinute),
  };
  const lookupRefused = perMinute(opts.slotLookupsPerMinute ?? 30);
  const claimRefused = perMinute(opts.slotClaimsPerMinute ?? 30);

  const json = (res: import('node:http').ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const http: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://relay');
    if (url.pathname === '/healthz') {
      json(res, 200, { ok: true, ...stats() });
      return;
    }
    // A server claims a pairing-code slot, signed with its own key.
    if (url.pathname === '/v1/pair-slot' && req.method === 'PUT') {
      if (claimRefused(countedAddress(addressOf(req), 48))) return json(res, 429, SLOW_DOWN);
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size <= 2048) return void chunks.push(c);
        // Nothing more is read: the connection goes with the answer.
        req.pause();
        res.once('finish', () => req.destroy());
        json(res, 413, { error: 'too large' });
      });
      req.on('end', () => {
        let claim: unknown;
        try {
          claim = JSON.parse(Buffer.concat(chunks).toString());
        } catch {
          return json(res, 400, { error: 'not json' });
        }
        const bad = badPairSlotClaim(claim, now());
        if (bad) return json(res, 400, { error: bad });
        if (!slots.claim(claim as Parameters<PairSlotDirectory['claim']>[0], now())) {
          return json(res, 409, { error: 'slot full' });
        }
        res.writeHead(204).end();
      });
      return;
    }
    // A device asks which servers hold a slot. Rate-limited per address.
    const asked = /^\/v1\/pair-slot\/([^/]+)$/.exec(url.pathname);
    if (asked && req.method === 'GET') {
      if (lookupRefused(countedAddress(addressOf(req)))) return json(res, 429, SLOW_DOWN);
      const slot = decodeURIComponent(asked[1] as string);
      if (!PAIR_SLOT_RE.test(slot)) return json(res, 400, { error: 'bad slot' });
      json(res, 200, slots.lookup(slot, now()));
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxMessage });

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://relay');
    if (url.pathname !== '/v1/connect') {
      socket.destroy();
      return;
    }
    const channel = url.searchParams.get('channel') ?? '';
    const role = url.searchParams.get('role');
    const address = callerAddress(req);
    if (address && connectRefused[role === 'server' ? role : 'client'](countedAddress(address))) {
      socket.end(
        'HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      );
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      watchLiveness(ws);
      // An oversized or malformed frame is the sender's fault; `ws` has already
      // closed with the right code, and an unhandled 'error' would take the relay down.
      ws.on('error', () => undefined);
      if (!CHANNEL_RE.test(channel) || (role !== 'server' && role !== 'client')) {
        ws.close(4400, 'bad request');
        return;
      }
      if (role === 'server') acceptServer(ws, channel);
      else acceptClient(ws, channel, address);
    });
  });

  function acceptServer(ws: WebSocket, channel: string): void {
    const nonce = toBase64Url(randomBytes(24));
    ws.send(JSON.stringify({ type: 'challenge', nonce }));
    const timer = setTimeout(() => ws.close(4408, 'no hello'), helloTimeout);
    ws.once('close', () => clearTimeout(timer));
    ws.once('message', (data: RawData, isBinary: boolean) => {
      clearTimeout(timer);
      let proven = false;
      try {
        if (isBinary) throw new Error('binary hello');
        const hello = JSON.parse(data.toString()) as { publicKey?: string; signature?: string };
        const pub = fromBase64Url(hello.publicKey ?? '');
        proven =
          channelFor(pub) === channel &&
          ed25519.verify(
            fromBase64Url(hello.signature ?? ''),
            new TextEncoder().encode(`patch-relay-v1|${channel}|${nonce}`),
            pub,
          );
      } catch {
        proven = false;
      }
      if (!proven) {
        ws.close(4401, 'not the server of this channel');
        return;
      }
      const previous = channels.get(channel);
      const entry: Channel = {
        server: ws,
        clients: previous?.clients ?? new Map(),
        nextCid: previous?.nextCid ?? 1,
        key: previous?.key ?? randomBytes(32),
      };
      channels.set(channel, entry);
      previous?.server.close(4409, 'replaced');
      ws.send(JSON.stringify({ type: 'ready' }));
      // Devices that were on the replaced connection are still here: tell the new one.
      for (const [cid, { from }] of entry.clients) {
        ws.send(JSON.stringify({ type: 'open', cid, from }));
      }

      ws.on('message', (frame: RawData, binary: boolean) => {
        opts.onFrame?.({ channel, from: 'server', binary, bytes: new Uint8Array(frame as Buffer) });
        if (binary) {
          const buf = frame as Buffer;
          if (buf.length < 4) return;
          const to = entry.clients.get(buf.readUInt32BE(0))?.ws;
          if (to) forward(to, buf.subarray(4));
          return;
        }
        try {
          const msg = JSON.parse(frame.toString()) as {
            type?: string;
            cid?: number;
            reason?: unknown;
          };
          if (msg.type === 'close' && typeof msg.cid === 'number') {
            entry.clients.get(msg.cid)?.ws.close(4410, closeReason(msg.reason));
          }
        } catch {
          ws.close(4400, 'bad control message');
        }
      });
      ws.once('close', () => {
        if (channels.get(channel) !== entry) return; // replaced: the clients moved with it
        channels.delete(channel);
        for (const client of entry.clients.values()) client.ws.close(4503, 'server went away');
      });
    });
  }

  function acceptClient(ws: WebSocket, channel: string, address: string | undefined): void {
    const entry = channels.get(channel);
    if (!entry) {
      ws.close(4404, 'server offline');
      return;
    }
    if (entry.clients.size >= maxClients) {
      ws.close(4429, 'channel full');
      return;
    }
    const cid = entry.nextCid++;
    const from = address && hiddenAddress(entry.key, address);
    entry.clients.set(cid, { ws, from });
    entry.server.send(JSON.stringify({ type: 'open', cid, from }));
    ws.send(JSON.stringify({ type: 'ready' }));
    ws.on('message', (data: RawData, isBinary: boolean) => {
      opts.onFrame?.({
        channel,
        from: 'client',
        binary: isBinary,
        bytes: new Uint8Array(data as Buffer),
      });
      if (!isBinary) {
        // Control is the relay's alone; a device cannot speak to the server in it.
        ws.close(4400, 'binary only');
        return;
      }
      const payload = data as Buffer;
      const framed = Buffer.allocUnsafe(4 + payload.length);
      framed.writeUInt32BE(cid, 0);
      payload.copy(framed, 4);
      const server = channels.get(channel)?.server;
      if (!server) return;
      if (server.bufferedAmount <= SERVER_BACKLOG) return forward(server, framed);
      ws.pause();
      forward(server, framed, () => ws.resume());
    });
    ws.once('close', () => {
      const live = channels.get(channel);
      if (live?.clients.get(cid)?.ws !== ws) return;
      live.clients.delete(cid);
      if (live.server.readyState === live.server.OPEN) {
        live.server.send(JSON.stringify({ type: 'close', cid }));
      }
    });
  }

  // Liveness: ping everything; a socket that did not answer the last ping is closed.
  // Wired from the upgrade itself: a `noServer` WebSocketServer never emits
  // 'connection', so a listener there left every socket unanswered and closed.
  const alive = new WeakMap<WebSocket, boolean>();
  function watchLiveness(ws: WebSocket): void {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
  }
  const pinger = setInterval(() => {
    slots.sweep(now());
    for (const ws of wss.clients) {
      // A paused socket's answer is waiting to be read.
      if (alive.get(ws) === false && !ws.isPaused) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, pingEvery);
  pinger.unref();

  function stats(): { servers: number; clients: number } {
    let clients = 0;
    for (const c of channels.values()) clients += c.clients.size;
    return { servers: channels.size, clients };
  }

  await new Promise<void>((resolve) => http.listen(opts.port, opts.host ?? '0.0.0.0', resolve));
  return {
    port: (http.address() as AddressInfo).port,
    stats,
    async close() {
      clearInterval(pinger);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
