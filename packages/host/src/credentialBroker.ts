// The one way this host gets a credential: it asks the server for the one about
// to be used (spec/10 § Credentials on a host). Nothing is kept here — the
// answer goes to the caller, who holds it in memory only as long as the work
// that asked for it.
//
// While the server cannot be reached an ask waits and goes out on reconnect, so
// a turn that starts in an outage runs late rather than on a stored credential.

import type { CredentialKind, CredentialResponseEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ServerAsks } from './server-asks.js';

/** How long a connected server has to answer, from the ask going out. */
const ANSWER_TIMEOUT_MS = 30_000;

/** Asks out to the server at once; the rest wait their turn, so a crowd of turns waking together does not arrive together. */
const MAX_IN_FLIGHT = 8;

/** The server did not answer: nothing is known about the credential, which is neither refused nor missing. */
export class CredentialUnanswered extends Error {
  constructor(message = 'The server did not hand over the credential in time') {
    super(message);
    this.name = 'CredentialUnanswered';
  }
}

export interface CredentialUse {
  /** What it is for, for the server's log. */
  purpose: string;
  chatId?: string;
  renew?: boolean;
}

export interface Credential {
  value: string;
  chatgptAccountId?: string;
}

interface Pending {
  kind: CredentialKind;
  id: string;
  use: CredentialUse;
  resolve: (credential: Credential) => void;
  reject: (err: Error) => void;
  /** Out to the server, so it holds one of the places. */
  sent: boolean;
  /** For the log when it fails: when it joined the queue and when it last went out. */
  queuedAt: number;
  sentAt?: number;
}

/** The link dropped under an ask: it is asked again when the link is back. */
class LinkDropped extends Error {}

export class CredentialBroker {
  private readonly pending = new Set<Pending>();
  /** Standing reads the server left unanswered, until it is next heard from. */
  private unanswered: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private readonly shutdown = new AbortController();
  private closed = false;
  private inFlight = 0;

  constructor(
    private readonly o: {
      hostId: string;
      asks: ServerAsks;
      logger: Pick<Logger, 'info' | 'warn'>;
      /** The server answered an ask, with a credential or a refusal. */
      answered?: () => void;
      timeoutMs?: number;
    },
  ) {}

  get(kind: CredentialKind, id: string, use: CredentialUse): Promise<Credential> {
    if (this.closed) return Promise.reject(new Error('The host is shutting down'));
    return new Promise((resolve, reject) => {
      this.pending.add({ kind, id, use, resolve, reject, sent: false, queuedAt: Date.now() });
      if (this.o.asks.isOnline()) this.drain();
      else
        this.o.logger.warn(
          { kind, id, purpose: use.purpose },
          'waiting for the server to hand over a credential',
        );
    });
  }

  /**
   * A read whose result stands until something changes (a list, a balance), so a silent server must
   * not become its result: it is made again each time the server is next heard from.
   */
  async untilAnswered<T>(read: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await read();
      } catch (err) {
        if (!(err instanceof CredentialUnanswered)) throw err;
        await new Promise<void>((resolve, reject) => this.unanswered.push({ resolve, reject }));
      }
    }
  }

  private heard(): void {
    for (const waiting of this.unanswered.splice(0)) waiting.resolve();
  }

  /**
   * The server has this long, from the ask going out, to answer. A place in the queue is not part of
   * it: every ask ahead holds a place only until its own deadline, so a queued ask is always reached.
   */
  private async send(entry: Pending): Promise<void> {
    entry.sent = true;
    entry.sentAt = Date.now();
    this.inFlight++;
    const timeoutMs = this.o.timeoutMs ?? ANSWER_TIMEOUT_MS;
    try {
      const answer = await this.o.asks.ask({
        frame: (requestId) => ({
          type: 'credential.request',
          requestId,
          hostId: this.o.hostId,
          kind: entry.kind,
          id: entry.id,
          purpose: entry.use.purpose,
          ...(entry.use.chatId !== undefined ? { chatId: entry.use.chatId } : {}),
          ...(entry.use.renew ? { renew: true } : {}),
        }),
        timeoutMs,
        drop: 'fail',
        signal: this.shutdown.signal,
        failures: {
          offline: () => new LinkDropped(),
          lost: () => new LinkDropped(),
          timeout: () => new CredentialUnanswered(),
        },
      });
      this.release(entry);
      if (answer.value === undefined) {
        entry.reject(new Error(answer.error ?? 'The server gave no credential'));
        return;
      }
      entry.resolve({
        value: answer.value,
        ...(answer.chatgptAccountId ? { chatgptAccountId: answer.chatgptAccountId } : {}),
      });
    } catch (err) {
      if (this.closed) return;
      if (err instanceof LinkDropped) {
        // It goes out again once the link is up.
        this.inFlight--;
        entry.sent = false;
        this.drain();
        return;
      }
      this.release(entry);
      if (err instanceof CredentialUnanswered) this.logUnanswered(entry);
      entry.reject(err as Error);
    }
  }

  private logUnanswered(entry: Pending): void {
    const now = Date.now();
    // Whether the server was slow, the queue was long, or the host was held up: the three look the same to the caller.
    this.o.logger.warn(
      {
        kind: entry.kind,
        purpose: entry.use.purpose,
        queuedMs: (entry.sentAt ?? now) - entry.queuedAt,
        sentMs: now - (entry.sentAt ?? now),
        inFlight: this.inFlight,
        queued: [...this.pending].filter((p) => !p.sent).length,
      },
      'credential ask unanswered',
    );
  }

  private release(entry: Pending): void {
    this.pending.delete(entry);
    this.inFlight--;
    this.drain();
  }

  private drain(): void {
    if (!this.o.asks.isOnline()) return;
    for (const entry of this.pending) {
      if (this.inFlight >= MAX_IN_FLIGHT) return;
      if (!entry.sent) void this.send(entry);
    }
  }

  /** The link is up: everything still waiting is asked (again). */
  connected(): void {
    this.drain();
    this.heard();
  }

  /** The server answered an ask: say so, and hand the answer to the ask that waits for it. */
  answer(event: CredentialResponseEvent): void {
    // An answer too late for its ask still says the server is answering.
    this.o.answered?.();
    this.heard();
    this.o.asks.hear(event);
  }

  close(): void {
    this.closed = true;
    this.shutdown.abort();
    for (const entry of this.pending) entry.reject(new Error('The host is shutting down'));
    this.pending.clear();
    for (const waiting of this.unanswered.splice(0)) {
      waiting.reject(new Error('The host is shutting down'));
    }
  }
}
