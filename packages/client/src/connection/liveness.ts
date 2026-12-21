import type { WireEvent } from '@patch/wire';

/** A surface emits `surface.heartbeat` this often while it is in front of the user. */
export const HEARTBEAT_INTERVAL_MS = 10_000;
/** No inbound frame for this long, once the server has acked a heartbeat, is a dead link: three missed cycles. */
export const HEARTBEAT_LIVENESS_TIMEOUT_MS = 30_000;

/**
 * The heartbeat and the half-open-socket watchdog. The server acks every heartbeat; once one has been seen
 * on a socket, silence wider than the timeout means the link died without a close frame.
 */
export class Liveness {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastInboundAt = 0;
  private pongSupported = false;

  constructor(
    private readonly link: {
      send(event: WireEvent): void;
      isOpen(): boolean;
      dead(): void;
    },
  ) {}

  /** A new socket: nothing heard, and the server has not yet proved it acks. */
  reset(): void {
    this.pongSupported = false;
    this.lastInboundAt = Date.now();
  }

  inbound(): void {
    this.lastInboundAt = Date.now();
  }

  acked(): void {
    this.pongSupported = true;
  }

  start(): void {
    this.timer ??= setInterval(() => {
      this.link.send({ type: 'surface.heartbeat' });
      if (
        this.pongSupported &&
        this.link.isOpen() &&
        Date.now() - this.lastInboundAt > HEARTBEAT_LIVENESS_TIMEOUT_MS
      )
        this.link.dead();
    }, HEARTBEAT_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
