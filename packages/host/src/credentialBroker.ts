// The one way this host gets a credential: it asks the server for the one about
// to be used (spec/10 § Credentials on a host). Nothing is kept here — the
// answer goes to the caller, who holds it in memory only as long as the work
// that asked for it.
//
// While the server cannot be reached an ask waits and goes out on reconnect, so
// a turn that starts in an outage runs late rather than on a stored credential.

import { randomUUID } from 'node:crypto';
import type { CredentialKind, CredentialResponseEvent, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';

/** How long a connected server has to answer. */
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
  request: WireEvent;
  resolve: (credential: Credential) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  /** Out to the server, so it holds one of the places. */
  sent: boolean;
}

export class CredentialBroker {
  private readonly pending = new Map<string, Pending>();
  /** Standing reads the server left unanswered, until it is next heard from. */
  private unanswered: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private closed = false;
  private inFlight = 0;

  constructor(
    private readonly o: {
      hostId: string;
      send: (event: WireEvent) => void;
      isOnline: () => boolean;
      logger: Pick<Logger, 'info' | 'warn'>;
      /** The server answered an ask, with a credential or a refusal. */
      answered?: () => void;
      timeoutMs?: number;
    },
  ) {}

  get(kind: CredentialKind, id: string, use: CredentialUse): Promise<Credential> {
    if (this.closed) return Promise.reject(new Error('The host is shutting down'));
    const requestId = randomUUID();
    const request: WireEvent = {
      type: 'credential.request',
      requestId,
      hostId: this.o.hostId,
      kind,
      id,
      purpose: use.purpose,
      ...(use.chatId !== undefined ? { chatId: use.chatId } : {}),
      ...(use.renew ? { renew: true } : {}),
    };
    return new Promise((resolve, reject) => {
      const entry: Pending = { request, resolve, reject, sent: false };
      this.pending.set(requestId, entry);
      if (this.o.isOnline()) {
        this.arm(requestId, entry);
        this.drain();
      } else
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

  /** The server has this long, from the ask, to answer; a place in the queue is part of the wait. */
  private arm(requestId: string, entry: Pending): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      // Offline by now: it goes out again on reconnect.
      if (!this.o.isOnline()) return;
      this.release(requestId, entry);
      entry.reject(new CredentialUnanswered());
    }, this.o.timeoutMs ?? ANSWER_TIMEOUT_MS);
    entry.timer.unref?.();
  }

  private release(requestId: string, entry: Pending): void {
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    if (entry.sent) this.inFlight--;
    this.drain();
  }

  private drain(): void {
    if (!this.o.isOnline()) return;
    for (const entry of this.pending.values()) {
      if (this.inFlight >= MAX_IN_FLIGHT) return;
      if (entry.sent) continue;
      entry.sent = true;
      this.inFlight++;
      this.o.send(entry.request);
    }
  }

  /** The link is up: everything still waiting is asked (again). */
  connected(): void {
    this.inFlight = 0;
    for (const [requestId, entry] of this.pending) {
      entry.sent = false;
      this.arm(requestId, entry);
    }
    this.drain();
    this.heard();
  }

  answer(event: CredentialResponseEvent): void {
    // An answer too late for its ask still says the server is answering.
    this.o.answered?.();
    this.heard();
    const entry = this.pending.get(event.requestId);
    if (!entry) return;
    this.release(event.requestId, entry);
    if (event.value === undefined) {
      entry.reject(new Error(event.error ?? 'The server gave no credential'));
      return;
    }
    entry.resolve({
      value: event.value,
      ...(event.chatgptAccountId ? { chatgptAccountId: event.chatgptAccountId } : {}),
    });
  }

  close(): void {
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('The host is shutting down'));
    }
    this.pending.clear();
    for (const waiting of this.unanswered.splice(0)) {
      waiting.reject(new Error('The host is shutting down'));
    }
  }
}
