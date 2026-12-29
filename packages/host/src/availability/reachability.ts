// Whether a provider's API can be reached from here, learned from the failures and answers of turns.
//
// No network (the host's link to the server is down too) waits for the link. A provider that errors or
// cannot be reached while the link is up waits out a backoff, 5s doubling to 5min, until the next turn
// finds out. Any answer from the provider ends it for every chat waiting on that origin at once.
// The Patch server is one more origin, the one every credential is asked of: a turn it does not answer waits
// the same way.
// Nothing is persisted: after a restart the first turn learns it again.

import { CredentialUnanswered } from '../credentialBroker.js';
import { TurnFailedError } from '../providers/claude/limits.js';
import type { RunAnswer } from './types.js';

const FIRST_BACKOFF_MS = 5_000;
const BACKOFF_CAP_MS = 5 * 60_000;

const TRANSIENT_ERRNO = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
]);
/** Text match, because nothing structured exists: Claude Code reports a dead connection as an error result whose only fields are words. */
const CONNECTION_WORDS =
  /\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE)\b|connection (refused|reset|error)|fetch failed|socket hang up|network (error|is unreachable)/i;

/** A failure of this machine's own files (a lock, a config, a missing path): the network has no part in it, whatever a probe says. */
const LOCAL_FILE_FAILURE =
  /^E(NOENT|ACCES|PERM|EXIST|ISDIR|NOTDIR|NOTEMPTY|ROFS|MFILE|NFILE|NOSPC)\b/;

export function localFileFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return (
    (typeof code === 'string' && LOCAL_FILE_FAILURE.test(code)) ||
    LOCAL_FILE_FAILURE.test(err.message)
  );
}

/** Does a failure name a cause that passes by itself: the provider's own 5xx/overload, an errno, or an abort nobody asked for? */
export function passingCause(err: unknown): boolean {
  if (err instanceof TurnFailedError && err.passing) return true;
  if (err instanceof CredentialUnanswered) return true;
  if (!(err instanceof Error)) return false;
  const code =
    (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return (
    err.name === 'AbortError' ||
    (typeof code === 'string' && TRANSIENT_ERRNO.has(code)) ||
    CONNECTION_WORDS.test(err.message)
  );
}

interface Down {
  /** `network`: no link. `outage`: the provider, with the link up. */
  cause: 'network' | 'outage';
  /** The provider could not be reached at all, as opposed to answering with errors. */
  unreachable: boolean;
  failures: number;
  retryAt?: number;
  message: string;
}

export interface ReachabilityOptions {
  isLinkOnline: () => boolean;
  /** Where the Patch server answers, which credentials are asked of. */
  serverOrigin: () => string;
  /** Does the provider answer at all (any HTTP status counts)? */
  reachable: (origin: string) => Promise<boolean>;
  now?: () => number;
}

export class ProviderReachability {
  readonly #down = new Map<string, Down>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #listeners = new Set<() => void>();

  constructor(private readonly o: ReachabilityOptions) {}

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #now(): number {
    return this.o.now?.() ?? Date.now();
  }

  get server(): string {
    return this.o.serverOrigin();
  }

  /** Q1 for reachability: a wait, or undefined when nothing here stops the turn. */
  answer(origin: string | undefined): RunAnswer | undefined {
    const down = origin === undefined ? undefined : this.#down.get(origin);
    if (down === undefined) return undefined;
    if (down.cause === 'network') {
      // The link came back since: the wait is over even if nobody has been told yet.
      return this.o.isLinkOnline() ? undefined : { kind: 'wait', reason: { kind: 'network' } };
    }
    if (down.retryAt === undefined || down.retryAt <= this.#now()) return undefined;
    return {
      kind: 'wait',
      reason: {
        kind: 'outage',
        provider: origin!,
        ...(origin === this.server ? { server: true as const } : {}),
        attempt: down.failures,
        retryAt: down.retryAt,
        unreachable: down.unreachable,
        text: down.message,
      },
      until: down.retryAt,
    };
  }

  /**
   * A turn failed on `origin`. Returns whether that is a reachability failure (the turn goes back
   * to Q1) or not (the caller fails it: this owner has no say).
   */
  async noteFailure(origin: string, err: unknown): Promise<boolean> {
    if (localFileFailure(err)) return false;
    const reachable = await this.o.reachable(origin);
    if (reachable && !passingCause(err)) return false;
    const message = err instanceof Error ? err.message : String(err);
    const prior = this.#down.get(origin);
    if (!reachable && !this.o.isLinkOnline()) {
      this.#down.set(origin, { cause: 'network', unreachable: true, failures: 0, message });
    } else {
      const failures = (prior?.cause === 'outage' ? prior.failures : 0) + 1;
      const wait = Math.min(FIRST_BACKOFF_MS * 2 ** (failures - 1), BACKOFF_CAP_MS);
      const retryAt = this.#now() + wait;
      this.#down.set(origin, {
        cause: 'outage',
        unreachable: !reachable,
        failures,
        retryAt,
        message,
      });
      clearTimeout(this.#timers.get(origin));
      const timer = setTimeout(() => this.#fire(), wait);
      timer.unref();
      this.#timers.set(origin, timer);
    }
    return true;
  }

  /** The provider answered: whoever waited on it may go. */
  noteAnswer(origin: string): void {
    if (!this.#down.delete(origin)) return;
    clearTimeout(this.#timers.get(origin));
    this.#timers.delete(origin);
    this.#fire();
  }

  /** The host's link to the server came back. */
  noteLinkUp(): void {
    for (const [origin, d] of this.#down) if (d.cause === 'network') this.#down.delete(origin);
    this.#fire();
  }

  close(): void {
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }

  #fire(): void {
    for (const l of [...this.#listeners]) l();
  }
}
