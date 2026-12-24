/** A surface emits `surface.heartbeat` this often while it is in front of the user. */
export const HEARTBEAT_INTERVAL_MS = 10_000;
/** How long the server has to answer a heartbeat or a greeting: a round trip of 8s still passes. */
export const ANSWER_LIMIT_MS = 12_000;
/** The same for a dial, and for a debt that begins while pages of history are still to arrive: a frame on a thin link takes time. */
export const PATIENT_LIMIT_MS = 30_000;
/** A frame sent into a link that was asked less than this long ago adds no heartbeat of its own. */
export const PROBE_GAP_MS = 2_000;

/**
 * Whether the socket is answering, as one fact: a frame the server must answer is owed, and the socket is dead
 * when it is not answered in time. Anything heard clears the debt. The heartbeat's interval keeps a debt
 * arriving while the surface is in front of the user; every other send proves the link by the same means.
 */
export class Liveness {
  private beat: ReturnType<typeof setInterval> | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private lastOwedAt = 0;
  private limit = ANSWER_LIMIT_MS;
  private queued = Infinity;

  constructor(
    private readonly link: {
      beat(): void;
      /** Bytes this surface has sent that the OS has not yet taken. */
      queued(): number;
      /** Pages the surface asked for, or the feed owes it, have not all arrived. */
      waiting(): boolean;
      dead(): void;
      /** Something owed was answered. */
      alive(): void;
    },
  ) {}

  /**
   * An answer is now owed; one already owed keeps its own deadline. The answer to a heartbeat queues behind a page
   * still on its way, and a frame cannot be seen arriving, so a debt that begins while pages are owed has the longer
   * limit. Pages asked for after it began do not lengthen it: a link that has died is asked for pages too.
   */
  owe(limit?: number): void {
    this.lastOwedAt = Date.now();
    if (this.deadline !== null) return;
    this.limit = limit ?? (this.link.waiting() ? PATIENT_LIMIT_MS : ANSWER_LIMIT_MS);
    this.queued = Infinity;
    this.deadline = setTimeout(() => this.expired(), this.limit);
  }

  /** Nothing is owed and the link was last asked long enough ago to ask again. */
  probeDue(): boolean {
    return this.deadline === null && Date.now() - this.lastOwedAt >= PROBE_GAP_MS;
  }

  /** A frame, or the socket opening: the other end is there. */
  heard(): void {
    if (this.deadline === null) return;
    clearTimeout(this.deadline);
    this.deadline = null;
    this.link.alive();
  }

  start(): void {
    this.beat ??= setInterval(() => this.link.beat(), HEARTBEAT_INTERVAL_MS);
  }

  stop(): void {
    if (this.deadline !== null) clearTimeout(this.deadline);
    this.deadline = null;
    if (this.beat !== null) clearInterval(this.beat);
    this.beat = null;
  }

  /** Late is not dead while this surface's own send queue is draining. */
  private expired(): void {
    const queued = this.link.queued();
    const draining = queued > 0 && queued < this.queued;
    this.queued = queued;
    if (draining) {
      this.deadline = setTimeout(() => this.expired(), this.limit);
      return;
    }
    this.deadline = null;
    this.link.dead();
  }
}
