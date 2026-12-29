// The pairing-slot directory (spec/10 § Surface linking). A short pairing code
// is typed on a new device that knows nothing about the server yet, so something
// has to say which server the code is for. The relay does, and holds no more than
// it already holds: a server tells it "I hold slot 7KQ for five minutes", signed
// with its own key, and a device asks "who holds 7KQ?" and is told the channel
// and the server's PUBLIC key, which is what a pairing code carried anyway. The
// slot is the public half of the code; the secret half and the pairing nonce
// never come here, so the relay learns nothing it could pair with.

import { ed25519 } from '@noble/curves/ed25519';
import { channelFor, fromBase64Url, toBase64Url, type ServerIdentity } from './crypto.js';
import { utf8Encode } from './utf8.js';

export const PAIR_SLOT_RE = /^[2-9A-HJKMNP-Z]{3}$/;
/** The longest a slot may be held: a code lives five minutes, with slack for clocks. */
export const PAIR_SLOT_MAX_MS = 10 * 60 * 1000;
/** Servers listed under one slot at once; a device tries each in turn. */
export const PAIR_SLOT_MAX_SERVERS = 8;

/** The slot has as many servers as it lists: a code in another slot can still be held. */
export class PairSlotFullError extends Error {
  constructor() {
    super('The relay would not hold the pairing code (HTTP 409)');
  }
}

export interface PairSlotClaim {
  /** The server's Ed25519 public key, base64url. */
  publicKey: string;
  slot: string;
  /**
   * A server reached at a public address rather than through the relay names it
   * here (`https://host`). Absent: the slot is held through the relay channel.
   */
  server?: string;
  /** Unix ms the server stops holding the slot. */
  expiresAt: number;
  signature: string;
}

/** A server held through the relay: what a device connects to and pins. */
export interface PairSlotServer {
  channel: string;
  /** The server's public key, base64url: what a device pins. */
  serverKey: string;
}

/** A server with a public address: a device completes pairing with it directly over HTTPS. */
export interface PairSlotDirect {
  /** `https://host[:port]`, no path. */
  server: string;
  serverKey: string;
}

/**
 * What a lookup answers: servers reached through the relay by channel, and servers with a
 * public address reached directly.
 */
export interface PairSlotAnswer {
  servers: PairSlotServer[];
  direct: PairSlotDirect[];
}

/** What the server signs to claim a slot. A public address is part of what is signed. */
export function pairSlotMessage(
  slot: string,
  channel: string,
  expiresAt: number,
  server?: string,
): Uint8Array {
  return utf8Encode(
    server === undefined
      ? `patch-relay-slot-v1|${slot}|${channel}|${expiresAt}`
      : `patch-relay-slot-v2|${slot}|${channel}|${expiresAt}|${server}`,
  );
}

/** Whether an address names the machine that dials it. `URL` writes every IPv4 spelling as four numbers. */
function isLoopback(url: string): boolean {
  return /^((.*\.)?localhost\.?|(127|0)\.[\d.]+|\[::(1|ffff:7f.*)?\])$/.test(new URL(url).hostname);
}

/** Whether an address is on the network of whoever dials it: a private or link-local address, or a name only that network knows. */
function isLocalNetwork(url: string): boolean {
  const { hostname } = new URL(url);
  if (hostname.startsWith('[')) return /^\[(f[cd]|fe[89ab]|::ffff:)/.test(hostname);
  if (/^[\d.]+$/.test(hostname))
    return /^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(
      hostname,
    );
  return /^[^.]+\.?$|\.(local|lan|home|internal|home\.arpa)\.?$/.test(hostname);
}

/**
 * Whether a device sent to `server` by the directory at `relayUrl` may dial it. Anyone can claim a slot, so an
 * address on the device's own machine or network counts only when the relay it asked is there too.
 */
const mayBeListed = (server: string, relayUrl: string): boolean =>
  isLoopback(relayUrl) ||
  !(isLoopback(server) || (isLocalNetwork(server) && !isLocalNetwork(relayUrl)));

/**
 * A public address a claim may name: `https://host[:port]` with nothing after it.
 * Plain `http` only for a loopback host, which a device on the same machine
 * (a test stack, a developer) reaches; anything else must be encrypted.
 */
export function badPairSlotAddress(server: string): string | null {
  let u: URL;
  try {
    u = new URL(server);
  } catch {
    return 'bad address';
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(server)))
    return 'bad address';
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/') return 'bad address';
  if (server.length > 200 || server.endsWith('/')) return 'bad address';
  return null;
}

export function signPairSlot(
  identity: ServerIdentity,
  slot: string,
  expiresAt: number,
  server?: string,
): PairSlotClaim {
  const channel = channelFor(identity.publicKey);
  return {
    publicKey: toBase64Url(identity.publicKey),
    slot,
    ...(server === undefined ? {} : { server }),
    expiresAt,
    signature: toBase64Url(
      ed25519.sign(pairSlotMessage(slot, channel, expiresAt, server), identity.secretKey),
    ),
  };
}

/** Why a claim is refused, in words for a log; null when it is good. */
export function badPairSlotClaim(claim: unknown, nowMs: number): string | null {
  const c = claim as Partial<PairSlotClaim> | null;
  if (
    !c ||
    typeof c.publicKey !== 'string' ||
    typeof c.slot !== 'string' ||
    typeof c.signature !== 'string' ||
    typeof c.expiresAt !== 'number'
  ) {
    return 'malformed claim';
  }
  if (!PAIR_SLOT_RE.test(c.slot)) return 'bad slot';
  if (c.server !== undefined) {
    if (typeof c.server !== 'string') return 'malformed claim';
    const addr = badPairSlotAddress(c.server);
    if (addr) return addr;
  }
  if (!(c.expiresAt > nowMs) || c.expiresAt > nowMs + PAIR_SLOT_MAX_MS) return 'bad expiry';
  try {
    const pub = fromBase64Url(c.publicKey);
    if (pub.length !== 32) return 'bad key';
    const ok = ed25519.verify(
      fromBase64Url(c.signature),
      pairSlotMessage(c.slot, channelFor(pub), c.expiresAt, c.server),
      pub,
    );
    return ok ? null : 'bad signature';
  } catch {
    return 'bad signature';
  }
}

/** The servers holding slots, in memory: the Node relay's directory. */
export interface HeldSlot {
  serverKey: string;
  expiresAt: number;
  /** Set when the server is reached at a public address instead of through the relay. */
  server?: string;
}

/** The answer to a lookup, from what is held. */
export function slotAnswer(held: Iterable<[string, HeldSlot]>): PairSlotAnswer {
  const answer: PairSlotAnswer = { servers: [], direct: [] };
  for (const [channel, v] of held) {
    if (v.server === undefined) answer.servers.push({ channel, serverKey: v.serverKey });
    else answer.direct.push({ server: v.server, serverKey: v.serverKey });
  }
  return answer;
}

/** What the directory keeps of a claim. */
export function heldFromClaim(c: PairSlotClaim): HeldSlot {
  return {
    serverKey: c.publicKey,
    expiresAt: c.expiresAt,
    ...(c.server === undefined ? {} : { server: c.server }),
  };
}

export class PairSlotDirectory {
  private readonly slots = new Map<string, Map<string, HeldSlot>>();

  /** `false` when the slot is full: a claim already held is never pushed out by a new one. */
  claim(c: PairSlotClaim, nowMs: number): boolean {
    const channel = channelFor(fromBase64Url(c.publicKey));
    const held = this.live(c.slot, nowMs);
    if (!held.has(channel) && held.size >= PAIR_SLOT_MAX_SERVERS) return false;
    held.set(channel, heldFromClaim(c));
    this.slots.set(c.slot, held);
    return true;
  }

  lookup(slot: string, nowMs: number): PairSlotAnswer {
    return slotAnswer(this.live(slot, nowMs));
  }

  private live(slot: string, nowMs: number): Map<string, HeldSlot> {
    const held = this.slots.get(slot) ?? new Map();
    for (const [channel, v] of held) if (v.expiresAt <= nowMs) held.delete(channel);
    if (held.size === 0) this.slots.delete(slot);
    return held;
  }

  /** Drop everything expired, so slots nobody asked about do not pile up. */
  sweep(nowMs: number): void {
    for (const slot of [...this.slots.keys()]) this.live(slot, nowMs);
  }
}

/** The http(s) address of a relay given as ws(s). */
export function relayHttpUrl(relayUrl: string): string {
  return relayUrl.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '');
}

type Fetch = typeof fetch;

/**
 * A server claims a slot at the relay. `server` is its public address when it is
 * reached directly rather than through the relay. Throws, in words, when the
 * relay does not take it.
 */
export async function claimPairSlot(
  relayUrl: string,
  identity: ServerIdentity,
  slot: string,
  expiresAt: number,
  fetchImpl: Fetch = fetch,
  server?: string,
): Promise<void> {
  if (server !== undefined && !mayBeListed(server, relayUrl)) {
    throw new Error(
      `${server} is an address on your own network, which a typed code cannot point to. Scan the QR code instead.`,
    );
  }
  const res = await fetchImpl(`${relayHttpUrl(relayUrl)}/v1/pair-slot`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(signPairSlot(identity, slot, expiresAt, server)),
  });
  if (res.status === 409) throw new PairSlotFullError();
  if (res.status !== 204) {
    throw new Error(`The relay would not hold the pairing code (HTTP ${res.status})`);
  }
}

/**
 * A device asks the relay which servers hold a slot. Anyone can claim one, so an
 * address no public claim may name is dropped (`mayBeListed`).
 */
export async function lookupPairSlot(
  relayUrl: string,
  slot: string,
  fetchImpl: Fetch = fetch,
): Promise<PairSlotAnswer> {
  const res = await fetchImpl(`${relayHttpUrl(relayUrl)}/v1/pair-slot/${encodeURIComponent(slot)}`);
  if (res.status === 429) throw new Error('Too many tries. Wait a minute, then try again.');
  if (res.status !== 200)
    throw new Error(`The relay could not look the code up (HTTP ${res.status})`);
  const body = (await res.json()) as { servers?: PairSlotServer[]; direct?: PairSlotDirect[] };
  if (!Array.isArray(body.servers) || !Array.isArray(body.direct))
    throw new Error('The relay answered a code lookup with nonsense');
  const direct = body.direct.filter((d) => mayBeListed(d.server, relayUrl));
  return { servers: body.servers, direct };
}
