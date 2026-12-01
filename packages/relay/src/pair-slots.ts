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
/** Servers listed under one slot at once; a device tries each with the secret half. */
export const PAIR_SLOT_MAX_SERVERS = 8;

export interface PairSlotClaim {
  /** The server's Ed25519 public key, base64url. */
  publicKey: string;
  slot: string;
  /** Unix ms the server stops holding the slot. */
  expiresAt: number;
  signature: string;
}

export interface PairSlotServer {
  channel: string;
  /** The server's public key, base64url: what a device pins. */
  serverKey: string;
}

/** What the server signs to claim a slot. */
export function pairSlotMessage(slot: string, channel: string, expiresAt: number): Uint8Array {
  return utf8Encode(`patch-relay-slot-v1|${slot}|${channel}|${expiresAt}`);
}

export function signPairSlot(
  identity: ServerIdentity,
  slot: string,
  expiresAt: number,
): PairSlotClaim {
  const channel = channelFor(identity.publicKey);
  return {
    publicKey: toBase64Url(identity.publicKey),
    slot,
    expiresAt,
    signature: toBase64Url(
      ed25519.sign(pairSlotMessage(slot, channel, expiresAt), identity.secretKey),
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
  if (!(c.expiresAt > nowMs) || c.expiresAt > nowMs + PAIR_SLOT_MAX_MS) return 'bad expiry';
  try {
    const pub = fromBase64Url(c.publicKey);
    if (pub.length !== 32) return 'bad key';
    const ok = ed25519.verify(
      fromBase64Url(c.signature),
      pairSlotMessage(c.slot, channelFor(pub), c.expiresAt),
      pub,
    );
    return ok ? null : 'bad signature';
  } catch {
    return 'bad signature';
  }
}

/** The servers holding slots, in memory: the Node relay's directory. */
export class PairSlotDirectory {
  private readonly slots = new Map<string, Map<string, { serverKey: string; expiresAt: number }>>();

  claim(c: PairSlotClaim, nowMs: number): void {
    const channel = channelFor(fromBase64Url(c.publicKey));
    const held = this.live(c.slot, nowMs);
    held.delete(channel);
    // A full slot drops its oldest claim: codes are short-lived and a newer one is the one being typed.
    while (held.size >= PAIR_SLOT_MAX_SERVERS) held.delete(held.keys().next().value as string);
    held.set(channel, { serverKey: c.publicKey, expiresAt: c.expiresAt });
    this.slots.set(c.slot, held);
  }

  lookup(slot: string, nowMs: number): PairSlotServer[] {
    return [...this.live(slot, nowMs)].map(([channel, v]) => ({ channel, serverKey: v.serverKey }));
  }

  private live(slot: string, nowMs: number): Map<string, { serverKey: string; expiresAt: number }> {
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

/** A server claims a slot at the relay. Throws, in words, when the relay does not take it. */
export async function claimPairSlot(
  relayUrl: string,
  identity: ServerIdentity,
  slot: string,
  expiresAt: number,
  fetchImpl: Fetch = fetch,
): Promise<void> {
  const res = await fetchImpl(`${relayHttpUrl(relayUrl)}/v1/pair-slot`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(signPairSlot(identity, slot, expiresAt)),
  });
  if (res.status !== 204) {
    throw new Error(`The relay would not hold the pairing code (HTTP ${res.status})`);
  }
}

/** A device asks the relay which servers hold a slot. */
export async function lookupPairSlot(
  relayUrl: string,
  slot: string,
  fetchImpl: Fetch = fetch,
): Promise<PairSlotServer[]> {
  const res = await fetchImpl(`${relayHttpUrl(relayUrl)}/v1/pair-slot/${encodeURIComponent(slot)}`);
  if (res.status === 429) throw new Error('Too many tries. Wait a minute, then try again.');
  if (res.status !== 200)
    throw new Error(`The relay could not look the code up (HTTP ${res.status})`);
  const body = (await res.json()) as { servers?: PairSlotServer[] };
  if (!Array.isArray(body.servers))
    throw new Error('The relay answered a code lookup with nonsense');
  return body.servers;
}
