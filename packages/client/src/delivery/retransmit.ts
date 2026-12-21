// Sends that are held until the other end says it has them, and sent again on one fixed tick and whenever
// the link is back. Every held send is safe to deliver twice: the receiver dedups.

import { NOT_CONNECTED_MESSAGE } from '../connection/connection.js';

/** How often what is still unanswered is sent again. */
export const RETRANSMIT_MS = 5_000;

export interface RetransmitterOptions<T> {
  /** Sends one item; throws the not-connected error while there is no link, and the item stays held. */
  send: (item: T) => void;
  /** Whether a tick may send now; false waits for the next one. */
  ready?: () => boolean;
  /** Runs for each held item on every tick, whether or not it is sent. */
  tick?: (id: string, item: T) => void;
  retryMs?: number;
}

export class Retransmitter<T> {
  private readonly held = new Map<string, T>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: RetransmitterOptions<T>) {}

  /** Send now, then hold until `ack`. A second hold under the same id replaces the first. */
  hold(id: string, item: T): void {
    this.held.set(id, item);
    this.arm();
    this.attempt(item);
  }

  /** Holds an item without sending it: what a previous run left unanswered. */
  restore(id: string, item: T): void {
    this.held.set(id, item);
    this.arm();
  }

  ack(id: string): T | undefined {
    const item = this.held.get(id);
    if (item === undefined) return undefined;
    this.held.delete(id);
    if (this.held.size === 0) this.stopTimer();
    return item;
  }

  /** The link is back: send what is held, in the order it was asked, or only the items `only` accepts. */
  redeliver(only?: (item: T) => boolean): void {
    this.attemptAll([...this.held.values()].filter((item) => !only || only(item)));
  }

  get(id: string): T | undefined {
    return this.held.get(id);
  }

  items(): IterableIterator<[string, T]> {
    return this.held.entries();
  }

  size(): number {
    return this.held.size;
  }

  reset(): void {
    this.held.clear();
    this.stopTimer();
  }

  private attempt(item: T): void {
    try {
      this.opts.send(item);
    } catch (err) {
      // No link: the item stays held, and the next tick or redelivery sends it. Any other failure is real.
      if ((err as Error).message !== NOT_CONNECTED_MESSAGE) throw err;
    }
  }

  /** Sends each item, whatever happens to the others, then throws the first real failure. */
  private attemptAll(items: T[]): void {
    const failures: unknown[] = [];
    for (const item of items) {
      try {
        this.attempt(item);
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  private arm(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const ready = this.opts.ready?.() ?? true;
      const due: T[] = [];
      for (const [id, item] of [...this.held]) {
        this.opts.tick?.(id, item);
        if (ready && this.held.has(id)) due.push(item);
      }
      if (this.held.size > 0) this.arm();
      this.attemptAll(due);
    }, this.opts.retryMs ?? RETRANSMIT_MS);
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
