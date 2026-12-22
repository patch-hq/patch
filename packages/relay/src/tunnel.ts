// What the two ends say to each other INSIDE the encrypted session: HTTP
// requests and WebSockets, multiplexed as numbered streams. The relay never
// sees any of this; it is the plaintext of a transport frame (crypto.ts).
//
//   [type u8][stream u32 BE][payload]
//
// A request is REQ_HEAD, any number of REQ_BODY chunks, REQ_END; the answer is
// RES_HEAD, RES_BODY chunks, RES_END (or RES_ERROR in place of any of them). A
// socket is WS_OPEN, then WS_OPENED, then WS_TEXT / WS_BINARY either way, then
// WS_CLOSE from whichever side ends it. A socket message bigger than a frame is
// sent as WS_PART frames carrying its leading bytes, then one WS_TEXT /
// WS_BINARY with the rest: the receiver joins them into the one message.
//
// PING (stream 0) is the device's keepalive: the server answers PONG. It keeps a
// quiet session from being dropped as idle on the way, and tells the device
// when the path to its server has died without a close. A server from before
// PING ignores it, as every end ignores a type it does not know.

import { MAX_PLAINTEXT } from './crypto.js';
import { utf8Decode, utf8Encode } from './utf8.js';

// A plain object rather than an enum: this file is also bundled for the phone,
// whose compiler does not inline `const enum` across files.
export const Msg = {
  ReqHead: 1,
  ReqBody: 2,
  ReqEnd: 3,
  ResHead: 4,
  ResBody: 5,
  ResEnd: 6,
  Error: 7,
  Cancel: 8,
  Ping: 9,
  Pong: 10,
  WsOpen: 16,
  WsOpened: 17,
  WsText: 18,
  WsBinary: 19,
  WsClose: 20,
  WsPart: 21,
} as const;
export type MsgType = (typeof Msg)[keyof typeof Msg];

export interface TunnelMessage {
  type: MsgType;
  stream: number;
  payload: Uint8Array;
}

/** The most body bytes one frame carries: a frame's budget less the 5-byte header. */
export const MAX_CHUNK = MAX_PLAINTEXT - 5;

export type HeaderMap = Record<string, string>;

export interface RequestHead {
  method: string;
  /** Path and query only (`/api/chats?limit=5`), never an origin. */
  path: string;
  headers: HeaderMap;
}

export interface ResponseHead {
  status: number;
  statusText: string;
  headers: HeaderMap;
}

export interface SocketOpen {
  path: string;
  protocols: string[];
}

export interface SocketClose {
  code: number;
  reason: string;
}

export function encodeMessage(
  type: MsgType,
  stream: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, stream);
  out.set(payload, 5);
  return out;
}

export function decodeMessage(frame: Uint8Array): TunnelMessage {
  if (frame.length < 5) throw new Error('tunnel message is shorter than its header');
  return {
    type: frame[0] as MsgType,
    stream: new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1),
    payload: frame.subarray(5),
  };
}

export const json = (value: unknown): Uint8Array => utf8Encode(JSON.stringify(value));
export const parseJson = <T>(payload: Uint8Array): T => JSON.parse(utf8Decode(payload)) as T;
export const utf8 = utf8Encode;
export const text = utf8Decode;

/** Split a body into frame-sized chunks. */
export function* chunks(body: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at < body.length; at += MAX_CHUNK) yield body.subarray(at, at + MAX_CHUNK);
}

/**
 * One socket message as tunnel messages: `WsPart`s for all but its last frame's
 * worth, then `final` (`WsText` or `WsBinary`) with the rest. An empty message
 * is one empty `final`.
 */
export function* socketMessage(
  final: typeof Msg.WsText | typeof Msg.WsBinary,
  bytes: Uint8Array,
): Generator<[MsgType, Uint8Array]> {
  let at = 0;
  for (; bytes.length - at > MAX_CHUNK; at += MAX_CHUNK) {
    yield [Msg.WsPart, bytes.subarray(at, at + MAX_CHUNK)];
  }
  yield [final, bytes.subarray(at)];
}

/** The `WsPart`s of a socket message so far, joined with its final frame. */
export class SocketMessageParts {
  private parts: Uint8Array[] = [];
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  /** Bytes held of a message that is not whole yet. */
  get size(): number {
    return this.bytes;
  }

  /** Hold a leading part. False when the message has grown past `maxBytes`. */
  add(part: Uint8Array): boolean {
    this.bytes += part.length;
    if (this.bytes > this.maxBytes) {
      this.parts = [];
      this.bytes = 0;
      return false;
    }
    this.parts.push(part.slice());
    return true;
  }

  /** The whole message, given its final frame; the parts start over. */
  finish(last: Uint8Array): Uint8Array {
    if (this.parts.length === 0) return last;
    const out = new Uint8Array(this.bytes + last.length);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    out.set(last, at);
    this.parts = [];
    this.bytes = 0;
    return out;
  }
}

/** Headers a tunnel does not carry: they describe one hop, not the request. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'accept-encoding',
]);

/**
 * Headers a proxy adds to say who the caller is. Whoever ends the tunnel is the
 * caller's only witness, so what the caller says of itself in these is dropped.
 */
const FORWARDING =
  /^(forwarded|via|x-forwarded-.*|x-real-ip|x-client-ip|x-cluster-client-ip|true-client-ip|cf-.*|fastly-client-ip|fly-client-ip|x-envoy-.*)$/;

export function carriedHeaders(headers: Iterable<[string, string]>): HeaderMap {
  const out: HeaderMap = {};
  for (const [k, v] of headers) {
    const name = k.toLowerCase();
    if (!HOP_BY_HOP.has(name) && !FORWARDING.test(name)) out[name] = v;
  }
  return out;
}
