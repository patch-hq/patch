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

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { SignInContext } from '@patch/wire';
import { writeAtomic } from './shared-settings/index.js';

export const SIGNIN_REQUEST_TTL_MS = 5 * 60 * 1000;
/** Wrong codes allowed before the request is burned. */
export const SIGNIN_MAX_CODE_ATTEMPTS = 3;
/** Requests waiting at once; a flood of unauthenticated asks must not grow memory. */
export const SIGNIN_MAX_PENDING = 5;
/** How long a settled request is remembered, so the asking device hears "denied" not "unknown". */
const KEEP_AFTER_EXPIRY_MS = 60 * 1000;

export type SignInState = 'pending' | 'approved' | 'denied' | 'expired';

export interface SignInRequest {
  id: string;
  /** Held only by the asking device. */
  secret: string;
  code: string;
  label: string;
  /** The asking device's fixed identity, so signing in again on it lands on its own row. */
  deviceId: string;
  createdAt: number;
  expiresAt: number;
  state: 'pending' | 'approved' | 'denied';
  attempts: number;
  /** What the server saw of the asking device, shown to whoever approves. */
  context: SignInContext;
}

export type RedeemResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'unknown' | 'expired' | 'not_approved' | 'denied' | 'wrong_code' | 'locked';
    };

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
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
        // A request saved by a release with a different context shape cannot be shown.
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
   * Open a request. A device has one request at a time: asking again cancels
   * the device's earlier pending ones (their ids are returned so every screen
   * can drop them). Throws when too many are already waiting.
   */
  create(
    label: string,
    deviceId: string,
    context: SignInContext,
    nowMs: number,
  ): { request: SignInRequest; superseded: string[] } {
    this.sweep(nowMs);
    const superseded: string[] = [];
    for (const r of this.pending(nowMs)) {
      if (r.deviceId === deviceId) {
        r.state = 'denied';
        superseded.push(r.id);
      }
    }
    if (this.pending(nowMs).length >= SIGNIN_MAX_PENDING) {
      this.persist();
      throw new TooManySignInRequestsError();
    }
    const req: SignInRequest = {
      id: randomBytes(12).toString('base64url'),
      secret: randomBytes(24).toString('base64url'),
      code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
      label,
      deviceId,
      createdAt: nowMs,
      expiresAt: nowMs + SIGNIN_REQUEST_TTL_MS,
      state: 'pending',
      attempts: 0,
      context,
    };
    this.entries.set(req.id, req);
    this.persist();
    return { request: req, superseded };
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
    if (!r || !safeEqual(r.secret, secret)) return undefined;
    if (r.expiresAt <= nowMs) return 'expired';
    return r.state;
  }

  approve(id: string, nowMs: number): SignInRequest | undefined {
    const r = this.get(id, nowMs);
    if (!r || r.expiresAt <= nowMs || r.state !== 'pending') return undefined;
    r.state = 'approved';
    this.persist();
    return r;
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
    if (!r || !safeEqual(r.secret, secret)) return false;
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
    if (!r || !safeEqual(r.secret, secret)) return { ok: false, reason: 'unknown' };
    if (r.expiresAt <= nowMs) return { ok: false, reason: 'expired' };
    if (r.state === 'denied') return { ok: false, reason: 'denied' };
    if (r.state !== 'approved') return { ok: false, reason: 'not_approved' };
    if (r.attempts >= SIGNIN_MAX_CODE_ATTEMPTS) return { ok: false, reason: 'locked' };
    if (!safeEqual(r.code, code.trim())) {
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
    return { ok: true };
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
