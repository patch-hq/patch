// The short pairing codes a linked device shows to a new one that types them
// (spec/10 § Surface linking). Each stands for one pairing nonce. The slot half
// is public (the relay indexes it); the secret half is what a typed code proves
// possession with, and it is checked here, on this server, after the encrypted
// session from the new device has arrived, never at the relay.
//
// Guessing is bounded two ways: a code allows `MAX_WRONG` wrong tries and then
// is gone (the person makes another), and a code lives as long as its nonce,
// five minutes. The secret half is three characters of a 31-letter alphabet
// (29,791 possibilities), so five tries against one code is about a 1-in-6,000
// chance, and a refused guess burns the code rather than the account.

import { timingSafeEqual } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { shortCodeFromBytes, type ShortCode } from '@patch/wire';

export const MAX_WRONG = 5;

interface Entry {
  secret: string;
  nonce: string;
  expiresAt: number;
  wrong: number;
}

export type Redeemed =
  | { ok: true; nonce: string }
  | { ok: false; reason: 'gone' | 'wrong' | 'locked' };

export class ShortCodeStore {
  private readonly entries = new Map<string, Entry>();

  /** A new code for `nonce`, in a slot no live code on this server holds. */
  issue(nonce: string, expiresAt: number, nowMs: number): ShortCode {
    this.prune(nowMs);
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = shortCodeFromBytes(randomBytes(32));
      if (this.entries.has(code.slot)) continue;
      this.entries.set(code.slot, { secret: code.secret, nonce, expiresAt, wrong: 0 });
      return code;
    }
    throw new Error('Could not find a free pairing-code slot');
  }

  drop(slot: string): void {
    this.entries.delete(slot);
  }

  /** The nonce a typed code unlocks. A wrong secret counts; the last allowed one ends the code. */
  redeem(code: ShortCode, nowMs: number): Redeemed {
    this.prune(nowMs);
    const entry = this.entries.get(code.slot);
    if (!entry) return { ok: false, reason: 'gone' };
    const a = Buffer.from(entry.secret);
    const b = Buffer.from(code.secret);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      return { ok: true, nonce: entry.nonce };
    }
    entry.wrong += 1;
    if (entry.wrong >= MAX_WRONG) {
      this.entries.delete(code.slot);
      return { ok: false, reason: 'locked' };
    }
    return { ok: false, reason: 'wrong' };
  }

  /** The code was used: it is single-use. */
  consume(slot: string): void {
    this.entries.delete(slot);
  }

  private prune(nowMs: number): void {
    for (const [slot, e] of this.entries) if (e.expiresAt <= nowMs) this.entries.delete(slot);
  }
}
