// Sign-in requests — approving a new device from one that is already signed in.
//
// The new device asks (`POST /api/auth/signin/request`) and is handed an `id`
// plus a private `secret` it keeps. Every signed-in surface is told. Whoever
// approves is shown a six-digit `code`; the person types it into the new
// device, which redeems it for a credential. The code only ever leaves the
// server on an authenticated approve, so being able to name the request is not
// enough — you must also be looking at the approving device.
//
// A request lives five minutes and is kept in a 0600 file in the data folder, so
// a restart (every release) does not lose one a person is part-way through
// approving. The file is derived state: unreadable, it is logged and ignored.
// It holds neither the secret nor the code, only what checks them, so reading
// it signs nobody in.

import { createHash, randomBytes, randomInt, scryptSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import type { Logger } from 'pino';
import { SURFACE_KINDS, type SurfaceKind } from '@patch/auth';
import { SignInContext } from '@patch/wire';
import { sameSecret } from './same-secret.js';
import { writeAtomic } from './shared-settings/index.js';

export const SIGNIN_REQUEST_TTL_MS = 5 * 60 * 1000;
/** Wrong codes allowed before the request is burned. */
export const SIGNIN_MAX_CODE_ATTEMPTS = 3;
/** Requests one caller may have waiting. Nobody's count stands in another's way. */
export const SIGNIN_MAX_PENDING_PER_CALLER = 5;
/** Requests kept at all, so a flood of unauthenticated asks cannot grow memory without end. */
export const SIGNIN_MAX_STORED = 200;
/** How long a settled request is remembered, so the asking device hears "denied" not "unknown". */
const KEEP_AFTER_EXPIRY_MS = 60 * 1000;

export type SignInState = 'pending' | 'approved' | 'denied' | 'expired';

export interface SignInRequest {
  id: string;
  /** Checks the secret, which only the asking device holds. */
  secretHash: string;
  /** Checks the code, once an approval has made one. */
  codeHash?: string;
  label: string;
  /** The asking device's fixed identity, so signing in again on it lands on its own row. */
  deviceId: string;
  /** What the asking device is, and so what its credential lets it do. */
  surfaceKind: SurfaceKind;
  /** Who asked, as limits count them (`signInCaller`). */
  caller: string;
  createdAt: number;
  expiresAt: number;
  state: 'pending' | 'approved' | 'denied';
  attempts: number;
  /** What the server saw of the asking device, shown to whoever approves. */
  context: SignInContext;
}

export type RedeemResult =
  | { ok: true; request: SignInRequest }
  | {
      ok: false;
      reason: 'unknown' | 'expired' | 'not_approved' | 'denied' | 'wrong_code' | 'locked';
    };

const KIND_NAMES: Record<SurfaceKind, string> = {
  terminal: 'Terminal',
  web: 'Web app',
  desktop: 'Desktop app',
  mobile: 'Phone app',
  'voice-app': 'Voice app',
  'voice-device': 'Voice device',
  screen: 'Screen',
  tv: 'TV',
};

/** What a person is asked to let in: the kind its credential will be, then the name it gives itself. */
export const askerName = (r: Pick<SignInRequest, 'surfaceKind' | 'label'>): string =>
  `${KIND_NAMES[r.surfaceKind]}: ${r.label}`;

const hashOf = (secret: string): string => createHash('sha256').update(secret).digest('base64url');
/** Slow, so that trying every code outlasts the request; salted with the request's id. */
const hashOfCode = (id: string, code: string): string =>
  scryptSync(code, id, 32).toString('base64url');

/**
 * Who a sign-in request counts against: the peer's caller key, with an IPv6
 * address cut to its /64, which one machine has the whole of.
 */
export function signInCaller(peerKey: string): string {
  const [kind, address = ''] = peerKey.split('|');
  if (isIP(address) !== 6 || address.includes('.')) return peerKey;
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0');
  return `${kind}|${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`;
}

export class SignInRequestStore {
  private readonly entries = new Map<string, SignInRequest>();

  /** `file` absent keeps requests in memory only (tests). */
  constructor(
    private readonly opts: { file?: string; logger?: Logger; nowMs?: () => number } = {},
  ) {
    const { file, logger } = opts;
    if (!file || !existsSync(file)) return;
    try {
      const rows = JSON.parse(readFileSync(file, 'utf8')) as SignInRequest[];
      const now = (opts.nowMs ?? Date.now)();
      for (const r of rows) {
        if (r.expiresAt + KEEP_AFTER_EXPIRY_MS <= now) continue;
        // One saved by a release with another shape cannot be shown or checked, or does not say what is asking.
        if (!r.secretHash || !SURFACE_KINDS.includes(r.surfaceKind)) continue;
        if (SignInContext.safeParse(r.context).success) this.entries.set(r.id, r);
      }
    } catch (err) {
      this.entries.clear();
      logger?.error(
        { err: (err as Error).message, file },
        'sign-in requests file unreadable; starting with none waiting',
      );
    }
  }

  /**
   * Open a request. A device has one request at a time: asking again from the
   * same place cancels its earlier pending ones (a `deviceId` alone is only the
   * caller's word). A caller with too many waiting is refused. `secret` is for
   * the asking device; `superseded` is every request that ended, for screens to drop.
   */
  create(
    label: string,
    deviceId: string,
    surfaceKind: SurfaceKind,
    context: SignInContext,
    caller: string,
    nowMs: number,
  ): { request: SignInRequest; secret: string; superseded: string[] } {
    this.sweep(nowMs);
    const superseded: string[] = [];
    for (const r of this.pending(nowMs)) {
      if (r.deviceId === deviceId && r.caller === caller) {
        r.state = 'denied';
        superseded.push(r.id);
      }
    }
    const theirs = this.pending(nowMs).filter((r) => r.caller === caller);
    if (theirs.length >= SIGNIN_MAX_PENDING_PER_CALLER) {
      this.persist();
      throw new TooManySignInRequestsError();
    }
    while (this.entries.size >= SIGNIN_MAX_STORED) {
      const id = this.evictable(nowMs);
      this.entries.delete(id);
      superseded.push(id);
    }
    const secret = randomBytes(24).toString('base64url');
    const req: SignInRequest = {
      id: randomBytes(12).toString('base64url'),
      secretHash: hashOf(secret),
      label,
      deviceId,
      surfaceKind,
      caller,
      createdAt: nowMs,
      expiresAt: nowMs + SIGNIN_REQUEST_TTL_MS,
      state: 'pending',
      attempts: 0,
      context,
    };
    this.entries.set(req.id, req);
    this.persist();
    return { request: req, secret, superseded };
  }

  /**
   * What goes when the store is full: a settled request, else the oldest of
   * whoever has the most waiting, so a flood crowds out its own first.
   */
  private evictable(nowMs: number): string {
    const all = [...this.entries.values()];
    const settled = all.find((r) => r.state === 'denied');
    if (settled) return settled.id;
    const waiting = this.pending(nowMs);
    const held = new Map<string, number>();
    for (const r of waiting) held.set(r.caller, (held.get(r.caller) ?? 0) + 1);
    const most = Math.max(...held.values());
    return (waiting.find((r) => held.get(r.caller) === most) ?? all[0]!).id;
  }

  /** Requests still waiting for an answer, oldest first. */
  pending(nowMs: number): SignInRequest[] {
    this.sweep(nowMs);
    return [...this.entries.values()]
      .filter((r) => r.state === 'pending' && r.expiresAt > nowMs)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Look a request up by id alone (the approving side). */
  get(id: string, nowMs: number): SignInRequest | undefined {
    this.sweep(nowMs);
    return this.entries.get(id);
  }

  /** The asking device's view: needs the secret, reveals only the state. */
  stateFor(id: string, secret: string, nowMs: number): SignInState | undefined {
    const r = this.get(id, nowMs);
    if (!r || !sameSecret(r.secretHash, hashOf(secret))) return undefined;
    if (r.expiresAt <= nowMs) return 'expired';
    return r.state;
  }

  /** Allow a request. The code is made here and told once, to whoever approved. */
  approve(id: string, nowMs: number): { code: string; label: string } | undefined {
    const r = this.get(id, nowMs);
    if (!r || r.expiresAt <= nowMs || r.state !== 'pending') return undefined;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    r.codeHash = hashOfCode(id, code);
    r.state = 'approved';
    this.persist();
    return { code, label: r.label };
  }

  /** Turn a request away; one already approved is withdrawn, so its code stops working. */
  deny(id: string, nowMs: number): SignInRequest | undefined {
    const r = this.get(id, nowMs);
    if (!r || r.expiresAt <= nowMs || r.state === 'denied') return undefined;
    r.state = 'denied';
    this.persist();
    return r;
  }

  /** The asking device gives up (needs its secret): the request goes, whatever its state. */
  withdraw(id: string, secret: string, nowMs: number): boolean {
    const r = this.get(id, nowMs);
    if (!r || !sameSecret(r.secretHash, hashOf(secret))) return false;
    this.entries.delete(id);
    this.persist();
    return true;
  }

  /**
   * Check the typed code. Success consumes the request, so a code works once.
   * A wrong code counts against the request; the last allowed miss burns it.
   */
  redeem(id: string, secret: string, code: string, nowMs: number): RedeemResult {
    const r = this.get(id, nowMs);
    if (!r || !sameSecret(r.secretHash, hashOf(secret))) return { ok: false, reason: 'unknown' };
    if (r.expiresAt <= nowMs) return { ok: false, reason: 'expired' };
    if (r.state === 'denied') return { ok: false, reason: 'denied' };
    if (r.state !== 'approved') return { ok: false, reason: 'not_approved' };
    if (r.attempts >= SIGNIN_MAX_CODE_ATTEMPTS) return { ok: false, reason: 'locked' };
    if (!r.codeHash || !sameSecret(r.codeHash, hashOfCode(id, code.trim()))) {
      r.attempts += 1;
      if (r.attempts >= SIGNIN_MAX_CODE_ATTEMPTS) r.state = 'denied';
      this.persist();
      if (r.state === 'denied') {
        return { ok: false, reason: 'locked' };
      }
      return { ok: false, reason: 'wrong_code' };
    }
    this.entries.delete(id);
    this.persist();
    return { ok: true, request: r };
  }

  /** Forget every request, an approved one included: its code then signs nobody in. */
  clear(): void {
    this.entries.clear();
    this.persist();
  }

  private sweep(nowMs: number): void {
    for (const [id, r] of this.entries) {
      if (r.expiresAt + KEEP_AFTER_EXPIRY_MS <= nowMs) this.entries.delete(id);
    }
  }

  /** Write failures are logged, not thrown: the live request still works until a restart. */
  private persist(): void {
    const { file, logger } = this.opts;
    if (!file) return;
    try {
      writeAtomic(file, JSON.stringify([...this.entries.values()]), 0o600);
    } catch (err) {
      logger?.error({ err: (err as Error).message, file }, 'could not save sign-in requests');
    }
  }
}

export class TooManySignInRequestsError extends Error {
  constructor() {
    super('too many sign-in requests are waiting');
  }
}
