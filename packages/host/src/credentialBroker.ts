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
}

export class CredentialBroker {
  private readonly pending = new Map<string, Pending>();
  private closed = false;

  constructor(
    private readonly o: {
      hostId: string;
      send: (event: WireEvent) => void;
      isOnline: () => boolean;
      logger: Pick<Logger, 'info' | 'warn'>;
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
      const entry: Pending = { request, resolve, reject };
      this.pending.set(requestId, entry);
      if (this.o.isOnline()) this.put(requestId, entry);
      else
        this.o.logger.warn(
          { kind, id, purpose: use.purpose },
          'waiting for the server to hand over a credential',
        );
    });
  }

  private put(requestId: string, entry: Pending): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      // Offline by now: it goes out again on reconnect.
      if (!this.o.isOnline()) return;
      this.pending.delete(requestId);
      entry.reject(new Error('The server did not hand over the credential in time'));
    }, this.o.timeoutMs ?? ANSWER_TIMEOUT_MS);
    entry.timer.unref?.();
    this.o.send(entry.request);
  }

  /** The link is up: everything still waiting is asked (again). */
  connected(): void {
    for (const [requestId, entry] of this.pending) this.put(requestId, entry);
  }

  answer(event: CredentialResponseEvent): void {
    const entry = this.pending.get(event.requestId);
    if (!entry) return;
    this.pending.delete(event.requestId);
    clearTimeout(entry.timer);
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
  }
}
