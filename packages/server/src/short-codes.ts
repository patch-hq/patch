// The short pairing codes a linked device shows to a new one that types them
// (spec/10 § Surface linking). Each stands for one pairing nonce. The slot part
// is public (the relay indexes it); the rest is never sent: the new device
// proves it has the code with a key exchange (`@patch/auth/typed-code`), and
// this server holds the other end.
//
// Guessing is bounded two ways. A device learns from the server's first answer
// whether its guess was right, so every exchange STARTED is a guess: a code
// answers a few from each caller and so many in all (`edge/limits.ts`), and then
// no more (the person makes another). And a code lives as long as its nonce, five minutes. The secret part is five
// characters of a 31-letter alphabet (28.6 million possibilities).

import { randomBytes } from 'node:crypto';
import {
  answerTypedCode,
  checkTypedCode,
  registerTypedCode,
  type TypedCodeRecord,
  type TypedCodeServer,
} from '@patch/auth/typed-code';
import { shortCodeFromBytes, type ShortCode } from '@patch/wire';
import { PAIR_CODE_GUESSES, PAIR_CODE_GUESSES_PER_CALLER } from './edge/limits.js';

interface Entry {
  nonce: string;
  expiresAt: number;
  guesses: number;
  /** Guesses taken by each caller; no more of them than `guesses`. */
  callers: Map<string, number>;
  server: TypedCodeServer;
  record: Promise<TypedCodeRecord>;
}

export class ShortCodeStore {
  private readonly entries = new Map<string, Entry>();
  /** Exchanges started and not yet finished. */
  private readonly attempts = new Map<string, { slot: string; state: string }>();

  /** A new code for `nonce`, in a slot no live code on this server holds. */
  async issue(
    nonce: string,
    expiresAt: number,
    server: TypedCodeServer,
    nowMs: number,
  ): Promise<ShortCode> {
    this.prune(nowMs);
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = shortCodeFromBytes(randomBytes(32));
      if (this.entries.has(code.slot)) continue;
      const record = registerTypedCode(`${code.slot}${code.secret}`, { slot: code.slot, server });
      this.entries.set(code.slot, {
        nonce,
        expiresAt,
        guesses: 0,
        callers: new Map(),
        server,
        record,
      });
      await record;
      return code;
    }
    throw new Error('Could not find a free pairing-code slot');
  }

  /** The code is over: used, or never handed out. */
  drop(slot: string): void {
    this.entries.delete(slot);
    for (const [id, a] of this.attempts) if (a.slot === slot) this.attempts.delete(id);
  }

  /** Answer a device's first message; null when the slot holds no code that will take another guess. */
  async start(
    slot: string,
    request: string,
    caller: string,
    nowMs: number,
  ): Promise<{ attempt: string; response: string } | null> {
    this.prune(nowMs);
    const entry = this.entries.get(slot);
    if (!entry || entry.guesses >= PAIR_CODE_GUESSES) return null;
    const mine = entry.callers.get(caller) ?? 0;
    if (mine >= PAIR_CODE_GUESSES_PER_CALLER) return null;
    // Counted before anything is awaited, so starts sent together cannot exceed the limit.
    entry.guesses += 1;
    entry.callers.set(caller, mine + 1);
    const { state, response } = await answerTypedCode(
      await entry.record,
      { slot, server: entry.server },
      request,
    );
    const attempt = randomBytes(16).toString('base64url');
    this.attempts.set(attempt, { slot, state });
    return { attempt, response };
  }

  /** A device's proof. Each attempt is checked once. */
  async finish(
    attempt: string,
    proof: string,
    nowMs: number,
  ): Promise<
    | { ok: true; nonce: string; slot: string; sessionKey: string }
    | { ok: false; reason: 'gone' | 'wrong' }
  > {
    this.prune(nowMs);
    const begun = this.attempts.get(attempt);
    this.attempts.delete(attempt);
    const entry = begun && this.entries.get(begun.slot);
    if (!begun || !entry) return { ok: false, reason: 'gone' };
    const sessionKey = await checkTypedCode(
      begun.state,
      { slot: begun.slot, server: entry.server },
      proof,
    );
    return sessionKey === null
      ? { ok: false, reason: 'wrong' }
      : { ok: true, nonce: entry.nonce, slot: begun.slot, sessionKey };
  }

  private prune(nowMs: number): void {
    for (const [slot, e] of this.entries) if (e.expiresAt <= nowMs) this.drop(slot);
  }
}
