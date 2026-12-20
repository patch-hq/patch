import { RESTART_RETRY_MS, RESTART_WINDOW_MS } from '@patch/wire';

export const INITIAL_BACKOFF_MS = 1000;
export const MAX_BACKOFF_MS = 30_000;
/** A dial neither open nor failed by now is abandoned: a restarting proxy can accept TCP and never finish the upgrade. */
export const CONNECT_TIMEOUT_MS = 15_000;
/** How often a client the server cannot be used with dials again (an old server, or an update not yet published). */
export const TOO_OLD_RETRY_MS = 60_000;

/** When the next dial happens: capped exponential backoff, the fast cadence of an announced restart, or a fixed delay. */
export class Redial {
  private backoff = INITIAL_BACKOFF_MS;
  private restartingUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dialTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly link: {
      dial(): void;
      retryAt(at: number | null): void;
      restartOver(): void;
      dialTimedOut(): void;
    },
  ) {}

  /** The server greeted us: an accepted upgrade proves nothing, a server that takes the socket and drops it must keep backing off. */
  greeted(): void {
    this.backoff = INITIAL_BACKOFF_MS;
    this.restartingUntil = 0;
  }

  /** Dial at once (retry now, a link found dead, the app back on screen). */
  redialNow(): void {
    this.cancelWait();
    this.backoff = INITIAL_BACKOFF_MS;
    this.link.retryAt(null);
  }

  /** The server announced it is going away: dial every `RESTART_RETRY_MS` for `RESTART_WINDOW_MS`. */
  restarting(): void {
    this.restartingUntil = Date.now() + RESTART_WINDOW_MS;
  }

  schedule(fixedDelay?: number): void {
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
    this.link.retryAt(Date.now() + delay);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.link.retryAt(null);
      this.link.dial();
    }, delay);
  }

  watchDial(): void {
    this.clearDialWatch();
    this.dialTimer = setTimeout(() => {
      this.dialTimer = null;
      this.link.dialTimedOut();
    }, CONNECT_TIMEOUT_MS);
  }

  clearDialWatch(): void {
    if (this.dialTimer === null) return;
    clearTimeout(this.dialTimer);
    this.dialTimer = null;
  }

  cancelWait(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  stop(): void {
    this.cancelWait();
    this.clearDialWatch();
  }
}
