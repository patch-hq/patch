import { randomUUID } from 'node:crypto';
import type { WireEvent } from '@patch/wire';
import type { LinkPort } from './linkPort.js';

export interface PendingRequestsOptions extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  /** How long an answer may take. */
  timeoutMs: number;
  /** Test hook: deterministic request ids. */
  idGen?: (() => string) | undefined;
}

/** What a caller sees when the link is down or the server does not answer in time. */
export interface RequestFailures {
  offline: () => Error;
  timeout: (timeoutMs: number) => Error;
}

interface Waiter {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** The host half of a request/response pair over the server link: send a frame, wait for the answer that carries its id. */
export class PendingRequests {
  private readonly waiters = new Map<string, Waiter>();
  private readonly idGen: () => string;

  constructor(private readonly o: PendingRequestsOptions) {
    this.idGen = o.idGen ?? ((): string => randomUUID());
  }

  /** Emits `frame(requestId)` and resolves with whatever `settle` is given for that id. */
  send<T>(frame: (requestId: string) => WireEvent, failures: RequestFailures): Promise<T> {
    if (!this.o.isLinkOnline()) return Promise.reject(failures.offline());
    const requestId = this.idGen();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(requestId);
        reject(failures.timeout(this.o.timeoutMs));
      }, this.o.timeoutMs);
      timer.unref?.();
      this.waiters.set(requestId, { resolve: (v) => resolve(v as T), reject, timer });
      this.o.emit(frame(requestId));
    });
  }

  /** Answers the waiting request with what `outcome` returns, or rejects it with what it throws. False when nothing waits on the id. */
  settle(requestId: string, outcome: () => unknown): boolean {
    const waiter = this.waiters.get(requestId);
    if (!waiter) return false;
    clearTimeout(waiter.timer);
    this.waiters.delete(requestId);
    try {
      waiter.resolve(outcome());
    } catch (err) {
      waiter.reject(err as Error);
    }
    return true;
  }
}
