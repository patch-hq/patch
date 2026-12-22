import type { WireEvent } from '@patch/wire';

/** A surface emits `surface.heartbeat` this often while it is in front of the user. */
export const HEARTBEAT_INTERVAL_MS = 10_000;
/** No inbound frame for this long is a dead link: three missed cycles. */
export const HEARTBEAT_LIVENESS_TIMEOUT_MS = 30_000;
/** How long a probe waits for any frame before the link is judged dead. */
export const PROBE_TIMEOUT_MS = HEARTBEAT_INTERVAL_MS;

/**
 * The heartbeat and the half-open-socket watchdog. The server acks every heartbeat, so silence wider than
 * the timeout means the link died without a close frame. A probe asks the
 * same question at once, for a link something else has cast doubt on.
 */
export class Liveness {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastInboundAt = 0;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly link: {
      send(event: WireEvent): void;
      isOpen(): boolean;
      dead(): void;
      /** A probe was answered. */
      alive(): void;
    },
  ) {}

  /** A new socket: nothing heard yet. */
  reset(): void {
    this.endProbe();
    this.lastInboundAt = Date.now();
  }

  inbound(): void {
    this.lastInboundAt = Date.now();
    if (this.endProbe()) this.link.alive();
  }

  /** Send a heartbeat now; the link is dead if nothing at all comes back in time. One probe at a time: doubts arriving while it waits add nothing. */
  probe(): void {
    if (this.probeTimer !== null || !this.link.isOpen()) return;
    this.link.send({ type: 'surface.heartbeat' });
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (this.link.isOpen()) this.link.dead();
    }, PROBE_TIMEOUT_MS);
  }

  start(): void {
    this.timer ??= setInterval(() => {
      this.link.send({ type: 'surface.heartbeat' });
      if (this.link.isOpen() && Date.now() - this.lastInboundAt > HEARTBEAT_LIVENESS_TIMEOUT_MS)
        this.link.dead();
    }, HEARTBEAT_INTERVAL_MS);
  }

  stop(): void {
    this.endProbe();
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** True when a probe was waiting. */
  private endProbe(): boolean {
    if (this.probeTimer === null) return false;
    clearTimeout(this.probeTimer);
    this.probeTimer = null;
    return true;
  }
}
