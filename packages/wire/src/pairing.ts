// The pairing-QR payload (spec/05 § Canonical QR payload): the one string every
// generator encodes and every scanner reads.
//
//   patch-pair://<host>?nonce=<nonce>[&s=http]         a server reached directly
//   patch-pair://?nonce=<nonce>&relay=<wss url>&ch=<channel>&pk=<server key>
//                                                      a server reached through a relay
//
// The nonce is the only secret the code carries; the relay's address, the
// channel and the server's PUBLIC key are what a scanner needs to dial in and to
// know it is talking to that server and nobody in between (spec/10 § Relay).
//
// NO FALLBACK: anything that is not exactly this throws, and the scanner shows
// the error rather than guessing.

const SCHEME = 'patch-pair://';

const ADDRESS = /^(https?|wss?):\/\/([a-z0-9._-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?(\/[^\s?#\\]*)?$/i;
const DEFAULT_PORT: Record<string, string> = { http: '80', ws: '80', https: '443', wss: '443' };

/**
 * The origin (`scheme://host[:port]`) of an http(s) or ws(s) address, or null when it is anything
 * more than a host, a port and a path. A name before an `@`, a backslash or a query can make one
 * server read as another, so an address with any of them is no address. What a person is shown
 * before pairing is this, never the text a link or code carried.
 */
export function addressOrigin(raw: string): string | null {
  const m = ADDRESS.exec(raw);
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  const port = m[3] === undefined || m[3] === DEFAULT_PORT[scheme] ? '' : `:${m[3]}`;
  return `${scheme}://${m[2]!.toLowerCase()}${port}`;
}

/** The origin of a Patch server's address, or null when `raw` is not one: http(s), and no path. */
export function serverOrigin(raw: string): string | null {
  const m = ADDRESS.exec(raw);
  if (!m || !/^https?$/i.test(m[1]!) || (m[4] ?? '/') !== '/') return null;
  return addressOrigin(raw);
}

export interface PairingRelay {
  /** The relay's `wss://` address. */
  url: string;
  /** Which of the relay's channels the server is on. */
  channel: string;
  /** The server's X25519 public key, base64url — pins who the scanner is talking to. */
  serverKey: string;
}

export interface PairingPayload {
  nonce: string;
  /** Origin of a server reached directly (`https://host[:port]`), else null. */
  server: string | null;
  /** The relay to reach the server through, else null. */
  relay: PairingRelay | null;
  /** The release tag (`dev-<version>` or `v<version>`) a joining machine fetches its host build from, when named. */
  release?: string;
}

export function encodePairingUri(p: {
  nonce: string;
  server?: string;
  relay?: PairingRelay;
  /** Only meaningful to a machine joining as a host (`02-host.md` § Installation). */
  release?: string;
}): string {
  if (p.server !== undefined && p.relay !== undefined) {
    throw new Error('A pairing code names both a server and a relay; it must name one');
  }
  const q = new URLSearchParams({ nonce: p.nonce });
  if (p.server !== undefined) {
    const url = new URL(p.server);
    if (url.protocol === 'http:') q.set('s', 'http');
    if (p.release !== undefined) q.set('rel', p.release);
    return `${SCHEME}${url.host}?${q.toString()}`;
  }
  if (p.relay !== undefined) {
    q.set('relay', p.relay.url);
    q.set('ch', p.relay.channel);
    q.set('pk', p.relay.serverKey);
    if (p.release !== undefined) q.set('rel', p.release);
    return `${SCHEME}?${q.toString()}`;
  }
  throw new Error('A pairing code names neither a server nor a relay');
}

export function parsePairingUri(raw: string): PairingPayload {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(SCHEME)) {
    throw new Error('Not a patch pairing QR (expected a patch-pair:// code)');
  }
  const rest = trimmed.slice(SCHEME.length);
  const qIdx = rest.indexOf('?');
  const host = qIdx === -1 ? '' : rest.slice(0, qIdx);
  const q = new URLSearchParams(qIdx === -1 ? '' : rest.slice(qIdx + 1));
  const nonce = q.get('nonce');
  if (!nonce) throw new Error('Pairing QR missing nonce');

  const release = q.get('rel');
  const relayUrl = q.get('relay');
  if (host.length > 0 && relayUrl !== null) {
    throw new Error('Pairing QR names both a server and a relay');
  }
  if (relayUrl !== null) {
    if (!relayUrl.startsWith('wss://') && !relayUrl.startsWith('ws://')) {
      throw new Error('Pairing QR relay must be a wss:// address');
    }
    if (addressOrigin(relayUrl) === null) {
      throw new Error('Pairing QR relay is not a plain address');
    }
    const channel = q.get('ch');
    if (!channel) throw new Error('Pairing QR missing relay channel');
    const serverKey = q.get('pk');
    if (!serverKey) throw new Error('Pairing QR missing server key');
    return {
      nonce,
      server: null,
      relay: { url: relayUrl, channel, serverKey },
      ...(release ? { release } : {}),
    };
  }
  if (host.length === 0) throw new Error('Pairing QR names neither a server nor a relay');
  const scheme = q.get('s') === 'http' ? 'http' : 'https';
  const server = serverOrigin(`${scheme}://${host}`);
  if (server === null) throw new Error('Pairing QR server is not a plain address');
  return { nonce, server, relay: null, ...(release ? { release } : {}) };
}

/**
 * The relay a short pairing code resolves through when none is configured
 * (`PATCH_RELAY_URL`): the desktop looks codes up here, and a server with a
 * public address and no relay of its own claims its codes here.
 */
export const DEFAULT_RELAY_URL = 'wss://relay.patchhq.dev';

// ---- The short pairing code (spec/10 § Surface linking) ----
//
// A person types it on the new device, so it is eight characters from an
// alphabet with no look-alikes, shown `XXX–XXXXX`. The first three (the SLOT)
// are public: the server tells the relay which slot it is holding, and a device
// asks the relay which servers hold that slot. The other five (the SECRET) are
// never sent to anyone: the device proves it has the code with a key exchange
// (`@patch/auth/typed-code`), so neither the relay nor a server that only claims
// the slot learns it.

/** No 0/O, 1/I/L: what a person reads off one screen and types on another. */
export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const SHORT_CODE_SLOT = 3;
export const SHORT_CODE_SECRET = 5;

export interface ShortCode {
  /** The public half, which the relay indexes. */
  slot: string;
  /** The part that proves possession; never sent. */
  secret: string;
}

/** A short code from random bytes (at least eight), uniformly over the alphabet. */
export function shortCodeFromBytes(bytes: Uint8Array): ShortCode {
  const n = SHORT_CODE_SLOT + SHORT_CODE_SECRET;
  if (bytes.length < n) throw new Error(`A short code needs ${n} random bytes`);
  // Bytes of 248 and over are skipped: 248 is the largest multiple of 31 under 256, so the rest are uniform.
  let out = '';
  for (let i = 0; i < bytes.length && out.length < n; i++) {
    const b = bytes[i] as number;
    if (b < 248) out += SHORT_CODE_ALPHABET[b % SHORT_CODE_ALPHABET.length];
  }
  if (out.length < n) throw new Error('Not enough usable random bytes for a short code');
  return { slot: out.slice(0, SHORT_CODE_SLOT), secret: out.slice(SHORT_CODE_SLOT) };
}

/** How a person is shown a short code: `7KQ–M4X2P`. */
export function formatShortCode(code: ShortCode): string {
  return `${code.slot}–${code.secret}`;
}

/** What a person typed, as a code: case, spaces and dashes of any kind ignored. Throws in words when it cannot be one. */
export function parseShortCode(raw: string): ShortCode {
  const clean = raw.toUpperCase().replace(/[\s\-–—]/g, '');
  const n = SHORT_CODE_SLOT + SHORT_CODE_SECRET;
  if (clean.length === 6) {
    throw new Error(
      'That code is from an older Patch. Update Patch on your other device, then make a new code.',
    );
  }
  if (clean.length !== n) throw new Error('A code is eight characters, like 7KQ–M4X2P.');
  for (const ch of clean) {
    if (!SHORT_CODE_ALPHABET.includes(ch)) {
      throw new Error('That code has a character Patch never uses (no 0, O, 1, I or L).');
    }
  }
  return { slot: clean.slice(0, SHORT_CODE_SLOT), secret: clean.slice(SHORT_CODE_SLOT) };
}

/** True when `raw` is shaped like a short code rather than a full pairing code. */
export function looksLikeShortCode(raw: string): boolean {
  return !raw.trim().startsWith('patch-pair://');
}
