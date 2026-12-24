import { RESTART_RETRY_MS, RESTART_WINDOW_MS } from '@patch/wire';

export const INITIAL_BACKOFF_MS = 1000;
export const MAX_BACKOFF_MS = 30_000;
/** How often a client the server cannot be used with dials again (an old server, or an update not yet published). */
export const TOO_OLD_RETRY_MS = 60_000;

/** When the next dial happens: capped exponential backoff, the fast cadence of an announced restart, or a fixed delay. */
export class Redial {
  private backoff = INITIAL_BACKOFF_MS;
  private restartingUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** How long the dial that opened the current connection waited, and when that connection was greeted. */
  private waited = INITIAL_BACKOFF_MS;
  private greetedAt: number | null = null;

  constructor(
    private readonly link: {
      dial(): void;
      retryAt(at: number | null): void;
      restartOver(): void;
    },
  ) {}

  /** The server greeted us. Backoff is not forgiven yet: a server that greets and drops must keep being waited on. */
  greeted(): void {
    this.greetedAt = Date.now();
    this.restartingUntil = 0;
  }

  /** Dial at once (retry now, a link found dead, the app back on screen). */
  redialNow(): void {
    this.cancelWait();
    this.backoff = INITIAL_BACKOFF_MS;
    this.waited = INITIAL_BACKOFF_MS;
    this.greetedAt = null;
    this.link.retryAt(null);
  }

  /** The server announced it is going away: dial every `RESTART_RETRY_MS` for `RESTART_WINDOW_MS`. */
  restarting(): void {
    this.restartingUntil = Date.now() + RESTART_WINDOW_MS;
    this.greetedAt = null;
  }

  /** The link was lost: wait, then dial. A connection that outlived the wait before it earned a fresh start. */
  schedule(fixedDelay?: number): void {
    if (this.greetedAt !== null && Date.now() - this.greetedAt > this.waited)
      this.backoff = INITIAL_BACKOFF_MS;
    this.greetedAt = null;
    let delay = this.backoff;
    if (fixedDelay !== undefined) {
      delay = fixedDelay;
    } else if (this.restartingUntil > Date.now()) {
      delay = RESTART_RETRY_MS;
    } else {
      this.restartingUntil = 0;
      this.link.restartOver();
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    }
    this.waited = delay;
    this.link.retryAt(Date.now() + delay);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.link.retryAt(null);
      this.link.dial();
    }, delay);
  }

  cancelWait(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  stop(): void {
    this.cancelWait();
  }
}
