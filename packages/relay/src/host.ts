// The server's side of a relayed connection (spec/10 § Relay). The Patch server
// dials OUT to the relay, which is why it works from behind a home router with
// no port opened and no address to give out; devices dial the same relay and are
// matched by channel. Each device gets its own encrypted session, and the host
// ends that session on the server's own loopback address: a request that comes
// through the tunnel is made again, as an ordinary request, against the server
// that is listening next door, and a socket is opened the same way. So nothing
// about the API changes for the relay, and nothing in it has to know.

import { ed25519 } from '@noble/curves/ed25519';
import { randomBytes } from '@noble/hashes/utils';
import { WebSocket as NodeWebSocket } from 'ws';
import {
  RelaySession,
  RelayCryptoError,
  channelFor,
  serverAccept,
  toBase64Url,
  type ServerIdentity,
} from './crypto.js';
import {
  MAX_CHUNK,
  Msg,
  SocketMessageParts,
  carriedHeaders,
  socketMessage,
  decodeMessage,
  encodeMessage,
  json,
  parseJson,
  text,
  utf8,
  type HeaderMap,
  type MsgType,
  type RequestHead,
  type SocketClose,
  type SocketOpen,
} from './tunnel.js';

export interface RelayHostLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

const MiB = 1024 * 1024;

/**
 * What the tunnel lets devices hold. A device is nobody until the server behind
 * the tunnel has checked its token and said so (`signedIn`): until then its
 * place is one a newer device can take, and it has a deadline to earn it.
 */
export interface TunnelLimits {
  /**
   * Devices on the channel at once. The last place is kept free by giving up the
   * oldest device that has not signed in; one that has is never given up.
   */
  devices: number;
  /** How long a device has to complete the encrypted handshake before its place is given up. */
  handshakeMs: number;
  /**
   * How long after its handshake a device has to sign in. Only with
   * `deviceHeader`: a server that is not told which device is which can never
   * say one signed in.
   */
  signInMs: number;
  /** Requests and sockets one device may have open at once. */
  streamsPerDevice: number;
  /** The largest request body, and the largest socket message, a device may send. */
  bodyBytes: number;
  /**
   * Bytes from one device, across its streams, that have arrived and the target has not yet
   * taken. A device with more than this of its answers unsent may open no more streams.
   */
  deviceBufferedBytes: number;
  /** The same for a device that has not signed in. Only with `deviceHeader`, as `signInMs`. */
  preSignInBufferedBytes: number;
  /** How long an unfinished request body or socket message may go without another byte. */
  streamIdleMs: number;
}

/** `bodyBytes` clears the largest upload a server route accepts (a 70 MiB artifact) with room for its framing. */
export const TUNNEL_LIMITS: TunnelLimits = {
  devices: 16,
  handshakeMs: 10_000,
  signInMs: 60_000,
  streamsPerDevice: 64,
  bodyBytes: 80 * MiB,
  deviceBufferedBytes: 80 * MiB,
  preSignInBufferedBytes: 4 * MiB,
  streamIdleMs: 60_000,
};

export interface RelayHostOptions {
  /** The relay's `wss://` address. */
  relayUrl: string;
  identity: ServerIdentity;
  /** Where the real server listens, e.g. `http://127.0.0.1:3000`. */
  target: string;
  logger?: RelayHostLogger;
  /** Overrides of `TUNNEL_LIMITS`. */
  limits?: Partial<TunnelLimits>;
  /**
   * Set on every request and socket the tunnel opens to the target, replacing
   * whatever a device sent under that name: how the target tells a relayed
   * caller from a local one, since both arrive from loopback.
   */
  relayedHeader?: { name: string; value: string };
  /**
   * Set beside `relayedHeader` to an id made for the device the request or
   * socket came from, followed by `.` and what stands for the device's address
   * when the relay says. The target hands the id back to `signedIn` once it has
   * checked that device's credential.
   */
  deviceHeader?: string;
  /** Reconnect backoff to the relay. */
  backoffMs?: { min: number; max: number };
  /**
   * How often to ping the relay (default 30 s). A relay may drop a connection it
   * thinks is idle, and a dead one can look open for a long time: after two
   * pings in a row go unanswered the connection is dropped and dialled again.
   */
  keepaliveMs?: number;
}

export interface RelayHostStatus {
  /** True while the relay has accepted this server onto its channel. */
  connected: boolean;
  /** Devices with an established encrypted session right now. */
  sessions: number;
  /** Why the last attempt to reach the relay failed, if it did. */
  lastError: string | null;
}

/** What the relay says to the server. */
interface ControlMessage {
  type: string;
  nonce?: string;
  cid?: number;
  /** Stands for the device's address (`hiddenAddress`). A relay may not say. */
  from?: string;
}

type Timer = ReturnType<typeof setTimeout>;

interface Stream {
  /** Ends whatever the stream holds at the target: the request, or the socket. */
  abort: AbortController;
  /** Runs out when an unfinished body or socket message stops arriving. */
  idle?: Timer;
  /** A request whose body is still arriving. */
  request?: PendingRequest;
  socket?: NodeWebSocket;
  /** The leading parts of a socket message from the device still arriving. */
  parts?: SocketMessageParts;
}

interface PendingRequest {
  method: string;
  path: string;
  headers: Headers;
  /** Body bytes so far. */
  bytes: number;
  /** Where the body goes once the first of it has arrived and the request is under way. */
  body?: ReadableStreamDefaultController<Uint8Array>;
}

interface ClientState {
  session: RelaySession | null;
  streams: Map<number, Stream>;
  /** Names the device to the target, and is what `signedIn` takes. */
  id: string;
  /** Stands for its address, so it is the same when the device reconnects. */
  from: string | undefined;
  /** The target has checked this device's credential. */
  proven: boolean;
  /** Bytes it may have waiting, each way: more once it is proven. */
  mayBuffer: number;
  /** Bytes for this device that the connection to the relay has not taken yet. */
  unsent: number;
  /** Runs out on a device that has not completed the handshake, then on one that has not signed in. */
  deadline: Timer;
}

/** Resolves when the connection to the relay has taken the message, or is gone. */
type Say = (type: MsgType, payload?: Uint8Array) => Promise<void>;

/** Bytes a device has sent that the target has not taken yet. */
function buffered(client: ClientState): number {
  let n = 0;
  for (const s of client.streams.values()) {
    // The body's queue has no high-water mark, so its desired size is minus what it holds.
    n += (s.parts?.size ?? 0) - (s.request?.body?.desiredSize ?? 0);
  }
  return n;
}

const SOCKET_CODE_OK = (code: number): boolean =>
  code === 1000 ||
  (code >= 3000 && code <= 4999) ||
  (code >= 1001 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006);

/**
 * A request path is appended to the server's own address, so it has to be a
 * path: without a leading `/`, `@elsewhere.example/x` makes the URL's host
 * `elsewhere.example` and the host would fetch from there for whoever asked.
 */
function isTargetPath(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('/');
}

/** Headers on an answer that describe how the target sent it, not what it says. */
const DROP_RESPONSE = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'content-encoding',
]);

export class RelayHost {
  private ws: NodeWebSocket | null = null;
  private clients = new Map<number, ClientState>();
  private stopped = true;
  private connected = false;
  private lastError: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private readonly listeners = new Set<(s: RelayHostStatus) => void>();

  private readonly limits: TunnelLimits;

  constructor(private readonly opts: RelayHostOptions) {
    this.limits = { ...TUNNEL_LIMITS, ...opts.limits };
  }

  /** The channel devices reach this server on. */
  get channel(): string {
    return channelFor(this.opts.identity.publicKey);
  }

  status(): RelayHostStatus {
    let sessions = 0;
    for (const c of this.clients.values()) if (c.session) sessions++;
    return { connected: this.connected, sessions, lastError: this.lastError };
  }

  onStatus(listener: (s: RelayHostStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.ws?.close(1000, 'stopping');
    this.ws = null;
    this.dropAll();
    this.setConnected(false);
  }

  private emitStatus(): void {
    const s = this.status();
    for (const l of this.listeners) l(s);
  }

  private setConnected(connected: boolean): void {
    this.connected = connected;
    this.emitStatus();
  }

  private connect(): void {
    const url = `${this.opts.relayUrl.replace(/\/+$/, '')}/v1/connect?channel=${this.channel}&role=server`;
    const ws = new NodeWebSocket(url);
    this.ws = ws;
    let openedAt = 0;
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      try {
        if (isBinary) this.fromClient(data);
        else this.control(ws, JSON.parse(data.toString()) as ControlMessage);
      } catch (e) {
        this.opts.logger?.warn({ err: String(e) }, 'relay: dropped a bad frame');
      }
    });
    let unanswered = 0;
    let keepalive: ReturnType<typeof setInterval> | null = null;
    ws.on('open', () => {
      openedAt = Date.now();
      keepalive = setInterval(() => {
        if (unanswered >= 2) {
          this.lastError = 'the relay stopped answering pings';
          this.opts.logger?.warn(
            { channel: this.channel },
            'relay: no answer to pings; redialling',
          );
          ws.terminate();
          return;
        }
        unanswered++;
        ws.ping();
      }, this.opts.keepaliveMs ?? 30_000);
      keepalive.unref?.();
    });
    ws.on('pong', () => {
      unanswered = 0;
    });
    ws.on('error', (e: Error) => {
      this.lastError = e.message;
    });
    ws.on('close', (code: number, reason: Buffer) => {
      if (keepalive) clearInterval(keepalive);
      if (this.ws !== ws) return;
      this.ws = null;
      this.dropAll();
      this.lastError =
        this.lastError ?? `relay closed the connection (${code} ${reason.toString()})`;
      this.setConnected(false);
      if (this.stopped) return;
      // A connection that held for a while was a good one: start the backoff over.
      if (openedAt && Date.now() - openedAt > 10_000) this.attempts = 0;
      const { min, max } = this.opts.backoffMs ?? { min: 1_000, max: 30_000 };
      const delay = Math.min(max, min * 2 ** this.attempts++) * (0.75 + Math.random() * 0.5);
      this.retry = setTimeout(() => this.connect(), delay);
      this.retry.unref?.();
    });
  }

  private control(ws: NodeWebSocket, msg: ControlMessage): void {
    switch (msg.type) {
      case 'challenge': {
        const sig = ed25519.sign(
          utf8(`patch-relay-v1|${this.channel}|${msg.nonce ?? ''}`),
          this.opts.identity.secretKey,
        );
        ws.send(
          JSON.stringify({
            type: 'hello',
            publicKey: toBase64Url(this.opts.identity.publicKey),
            signature: toBase64Url(sig),
          }),
        );
        return;
      }
      case 'ready':
        this.lastError = null;
        this.setConnected(true);
        this.opts.logger?.info({ channel: this.channel }, 'relay: reachable through the relay');
        return;
      case 'open': {
        const cid = msg.cid;
        if (typeof cid !== 'number') return;
        this.dropClient(cid);
        const { devices, handshakeMs, preSignInBufferedBytes, deviceBufferedBytes } = this.limits;
        if (this.clients.size >= devices && !this.evictUnproven()) {
          this.closeDevice(cid, `the server already has ${devices} devices connected`);
          return;
        }
        this.clients.set(cid, {
          session: null,
          streams: new Map(),
          id: toBase64Url(randomBytes(16)),
          from: msg.from,
          proven: false,
          mayBuffer: this.opts.deviceHeader ? preSignInBufferedBytes : deviceBufferedBytes,
          unsent: 0,
          deadline: this.deadline(cid, handshakeMs, `no handshake within ${handshakeMs} ms`),
        });
        // The relay refuses a device past its own cap before this host hears of
        // it, so a full channel would shut a real device out: keep a place free.
        if (this.clients.size >= devices) this.evictUnproven(cid);
        return;
      }
      case 'close':
        if (typeof msg.cid === 'number') this.dropClient(msg.cid);
        return;
      default:
        return;
    }
  }

  private fromClient(frame: Buffer): void {
    if (frame.length < 4) return;
    const cid = frame.readUInt32BE(0);
    const client = this.clients.get(cid);
    if (!client) return;
    const payload = new Uint8Array(frame.buffer, frame.byteOffset + 4, frame.length - 4);
    if (client.session === null) {
      try {
        const accepted = serverAccept(this.opts.identity, payload);
        client.session = accepted.session;
        clearTimeout(client.deadline);
        const { signInMs } = this.limits;
        if (this.opts.deviceHeader) {
          client.deadline = this.deadline(cid, signInMs, `no sign-in within ${signInMs} ms`);
        }
        this.ws?.send(withCid(cid, accepted.reply));
        this.emitStatus();
      } catch {
        this.closeDevice(cid, 'the handshake was not a hello for this server');
      }
      return;
    }
    try {
      const msg = decodeMessage(client.session.open(payload));
      this.dispatch(cid, client, msg.type, msg.stream, msg.payload);
    } catch (e) {
      if (e instanceof RelayCryptoError) {
        this.closeDevice(cid, `the encrypted session failed: ${e.message}`);
      } else {
        this.opts.logger?.warn({ cid, err: String(e) }, 'relay: bad tunnel message');
      }
    }
  }

  private async reply(
    cid: number,
    client: ClientState,
    type: MsgType,
    stream: number,
    payload?: Uint8Array,
  ): Promise<void> {
    const ws = this.ws;
    if (
      !client.session ||
      ws?.readyState !== NodeWebSocket.OPEN ||
      this.clients.get(cid) !== client
    )
      return;
    const frame = withCid(cid, client.session.seal(encodeMessage(type, stream, payload)));
    client.unsent += frame.length;
    await new Promise<void>((taken) => ws.send(frame, () => taken()));
    client.unsent -= frame.length;
  }

  /**
   * What the target is sent: the headers the tunnel carries from the device, and
   * the mark of a relayed caller, which no device can set or remove.
   */
  private targetHeaders(client: ClientState, fromDevice: HeaderMap = {}): HeaderMap {
    const headers = carriedHeaders(Object.entries(fromDevice));
    const mark = this.opts.relayedHeader;
    if (mark) headers[mark.name.toLowerCase()] = mark.value;
    const device = this.opts.deviceHeader;
    const { id, from } = client;
    if (device) headers[device.toLowerCase()] = from ? `${id}.${from}` : id;
    return headers;
  }

  private dispatch(
    cid: number,
    client: ClientState,
    type: number,
    id: number,
    payload: Uint8Array,
  ): void {
    const limits = this.limits;
    const say: Say = (t, p) => this.reply(cid, client, t, id, p);
    /** Refuse the stream: tell the device why and let go of everything it held. */
    const refuse = (message: string): void => {
      say(Msg.Error, json({ message }));
      this.endStream(client, id);
    };
    const s = client.streams.get(id);
    const open = (): Stream | null => {
      if (s) {
        refuse(`stream ${id} is already open`);
        return null;
      }
      if (client.streams.size >= limits.streamsPerDevice) {
        refuse(`too many open streams: a device may hold ${limits.streamsPerDevice} at once`);
        return null;
      }
      if (client.unsent > client.mayBuffer) {
        refuse(`more than ${client.mayBuffer} bytes of this device’s answers are still unsent`);
        return null;
      }
      const stream: Stream = { abort: new AbortController() };
      client.streams.set(id, stream);
      return stream;
    };
    /** More of an unfinished body or socket message is owed: start its idle deadline over. */
    const more = (stream: Stream): void => {
      if (stream.idle) {
        stream.idle.refresh();
        return;
      }
      stream.idle = setTimeout(
        () => refuse(`the upload stalled: nothing arrived for ${limits.streamIdleMs} ms`),
        limits.streamIdleMs,
      );
      stream.idle.unref();
    };
    /** The body or socket message is all here, or no longer wanted. */
    const whole = (stream: Stream): void => {
      clearTimeout(stream.idle);
      delete stream.idle;
      delete stream.request;
    };
    const room = (bytes: number): boolean => {
      if (buffered(client) + bytes <= client.mayBuffer) return true;
      refuse(
        `the server is not taking this device’s data as fast as it arrives: more than ${client.mayBuffer} bytes are waiting`,
      );
      return false;
    };
    const tooLarge = (what: string): void =>
      refuse(`${what} too large: the tunnel carries at most ${limits.bodyBytes} bytes`);

    switch (type) {
      case Msg.ReqHead: {
        const stream = open();
        if (!stream) return;
        try {
          const head = parseJson<RequestHead>(payload);
          if (!isTargetPath(head.path)) return refuse(`bad path: ${JSON.stringify(head.path)}`);
          stream.request = {
            method: head.method,
            path: head.path,
            headers: new Headers(this.targetHeaders(client, head.headers)),
            bytes: 0,
          };
        } catch (e) {
          return refuse(`bad request head: ${e instanceof Error ? e.message : String(e)}`);
        }
        more(stream);
        return;
      }
      case Msg.ReqBody: {
        const r = s?.request;
        if (!s || !r) return;
        r.bytes += payload.length;
        if (r.bytes > limits.bodyBytes) return tooLarge('request body');
        if (!room(payload.length)) return;
        if (!r.body) {
          // The request starts with the first of its body, and the target takes
          // the rest as it arrives. No high-water mark: the queue's size is what
          // the target has not taken, which is what `buffered` bounds.
          const body = new ReadableStream<Uint8Array>(
            { start: (c) => void (r.body = c), cancel: () => whole(s) },
            new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
          );
          void this.runRequest(client, id, s, r, body, say);
        }
        r.body?.enqueue(payload.slice());
        more(s);
        return;
      }
      case Msg.ReqEnd: {
        const r = s?.request;
        if (!s || !r) return;
        whole(s);
        if (r.body) r.body.close();
        else void this.runRequest(client, id, s, r, null, say);
        return;
      }
      case Msg.Ping:
        say(Msg.Pong);
        return;
      case Msg.Cancel:
        this.endStream(client, id);
        return;
      case Msg.WsOpen: {
        const stream = open();
        if (!stream) return;
        let target: NodeWebSocket;
        try {
          const { path, protocols } = parseJson<SocketOpen>(payload);
          if (!isTargetPath(path)) return refuse(`could not open the socket: bad path`);
          target = new NodeWebSocket(this.opts.target.replace(/^http/, 'ws') + path, protocols, {
            headers: this.targetHeaders(client),
          });
        } catch (e) {
          return refuse(`could not open the socket: ${e instanceof Error ? e.message : String(e)}`);
        }
        stream.socket = target;
        stream.parts = new SocketMessageParts(limits.bodyBytes);
        stream.abort.signal.addEventListener('abort', () => target.terminate());
        const live = (): boolean => client.streams.get(id) === stream;
        let opened = false;
        target.on('open', () => {
          opened = true;
          say(Msg.WsOpened);
        });
        target.on('message', (data: Buffer, isBinary: boolean) => {
          const bytes = new Uint8Array(data.buffer, data.byteOffset, data.length);
          for (const [t, part] of socketMessage(isBinary ? Msg.WsBinary : Msg.WsText, bytes)) {
            say(t, part);
          }
        });
        target.on('error', (e: Error) => {
          if (!opened && live()) refuse(`could not open the socket: ${e.message}`);
        });
        target.on('close', (code: number, reason: Buffer) => {
          if (!live()) return;
          this.endStream(client, id);
          say(Msg.WsClose, json({ code, reason: reason.toString() } satisfies SocketClose));
        });
        return;
      }
      case Msg.WsPart: {
        if (!s?.parts || !room(payload.length)) return;
        if (!s.parts.add(payload)) return tooLarge('socket message');
        more(s);
        return;
      }
      case Msg.WsText:
      case Msg.WsBinary: {
        if (!s?.parts || !s.socket) return;
        const message = s.parts.finish(payload);
        whole(s);
        s.socket.send(type === Msg.WsText ? text(message) : message);
        return;
      }
      case Msg.WsClose: {
        if (!s?.socket) return;
        const { code, reason } = parseJson<SocketClose>(payload);
        // A close the device asked for is a clean one: the stream goes, the socket closes in its own time.
        client.streams.delete(id);
        clearTimeout(s.idle);
        s.socket.close(SOCKET_CODE_OK(code) ? code : 1000, reason);
        return;
      }
      default:
        return;
    }
  }

  private async runRequest(
    client: ClientState,
    id: number,
    s: Stream,
    r: PendingRequest,
    body: ReadableStream<Uint8Array> | null,
    say: Say,
  ): Promise<void> {
    try {
      const res = await fetch(this.opts.target + r.path, {
        method: r.method,
        headers: r.headers,
        ...(body ? { body, duplex: 'half' } : {}),
        redirect: 'manual',
        signal: s.abort.signal,
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        if (!DROP_RESPONSE.has(k)) headers[k] = v;
      });
      say(Msg.ResHead, json({ status: res.status, statusText: res.statusText, headers }));
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // The target is read no faster than the relay takes the answer.
          for (let at = 0; at < value.length; at += MAX_CHUNK)
            await say(Msg.ResBody, value.subarray(at, at + MAX_CHUNK));
        }
      }
      say(Msg.ResEnd);
    } catch (e) {
      if (!s.abort.signal.aborted) {
        const message = `the server did not answer: ${e instanceof Error ? e.message : String(e)}`;
        say(Msg.Error, json({ message }));
      }
    } finally {
      // An answer that came before the body had all arrived leaves the rest of it unwanted.
      if (client.streams.get(id) === s) this.endStream(client, id);
    }
  }

  private dropClient(cid: number): void {
    const c = this.clients.get(cid);
    if (!c) return;
    this.clients.delete(cid);
    clearTimeout(c.deadline);
    for (const id of [...c.streams.keys()]) this.endStream(c, id);
    this.emitStatus();
  }

  /** The target checked this device's credential: it keeps its place from now on. */
  signedIn(deviceId: string): void {
    for (const c of this.clients.values()) {
      if (c.id !== deviceId) continue;
      c.proven = true;
      c.mayBuffer = this.limits.deviceBufferedBytes;
      clearTimeout(c.deadline);
    }
  }

  private deadline(cid: number, ms: number, reason: string): Timer {
    const timer = setTimeout(() => this.closeDevice(cid, reason), ms);
    timer.unref();
    return timer;
  }

  /** Give up the place of the longest-waiting device that has not signed in, other than `keep`. */
  private evictUnproven(keep?: number): boolean {
    for (const [cid, c] of this.clients) {
      if (c.proven || cid === keep) continue;
      this.closeDevice(cid, 'its place was needed, and it had not signed in');
      return true;
    }
    return false;
  }

  /** Have the relay close a device, which frees its place on the channel, and say why. */
  private closeDevice(cid: number, reason: string): void {
    this.opts.logger?.warn({ cid, reason }, 'relay: closing a device');
    this.ws?.send(JSON.stringify({ type: 'close', cid, reason }));
    this.dropClient(cid);
  }

  private endStream(client: ClientState, id: number): void {
    const s = client.streams.get(id);
    if (!s) return;
    client.streams.delete(id);
    clearTimeout(s.idle);
    s.abort.abort();
  }

  private dropAll(): void {
    for (const cid of [...this.clients.keys()]) this.dropClient(cid);
  }
}

function withCid(cid: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  new DataView(out.buffer).setUint32(0, cid);
  out.set(payload, 4);
  return out;
}
