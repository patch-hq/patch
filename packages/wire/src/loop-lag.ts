// Event-loop lag measurement (spec/07 § A dropped call comes back). A process
// that cannot run its timers for a while cannot answer a heartbeat, so a stall
// looks like a dropped line from the other end. This only measures: it never
// acts on a stall, it reports one that exceeds a threshold so the cause of real
// stalls can be found.

/** A stall this long is logged by the host and the server. */
export const LOOP_LAG_LOG_MS = 250;

export interface LoopLagOptions {
  /** A tick this much later than scheduled is reported. */
  thresholdMs: number;
  /** How often the loop is sampled. */
  intervalMs?: number;
  onLag: (lagMs: number) => void;
  /** Called on every tick, late or not: the sampler's own pulse, for whoever must know the loop is turning. */
  onTick?: () => void;
  now?: () => number;
}

/** Start sampling; returns a function that stops it. The timer never holds the process open. */
export function watchLoopLag(opts: LoopLagOptions): () => void {
  const now = opts.now ?? Date.now;
  const intervalMs = opts.intervalMs ?? 100;
  let expected = now() + intervalMs;
  const timer = setInterval(() => {
    const t = now();
    const lag = t - expected;
    expected = t + intervalMs;
    opts.onTick?.();
    if (lag > opts.thresholdMs) opts.onLag(lag);
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/** A stall this long is an error, logged as one: calls start late and heartbeats are missed. */
export const LOOP_LAG_ALERT_MS = 1_000;

/** How far back the summary looks. */
export const LOOP_LAG_WINDOW_MS = 15 * 60 * 1000;

export interface LoopLagSummary {
  /** The window the other fields cover. */
  windowMs: number;
  /** Stalls longer than `thresholdMs` in the window. */
  stalls: number;
  thresholdMs: number;
  /** Of those, how many went past `alertMs`. */
  alerts: number;
  alertMs: number;
  /** The longest stall in the window; 0 when there was none. */
  maxMs: number;
  /** The last stall seen at all, however long ago. */
  last: { ms: number; at: number } | null;
}

export class LoopLagStats {
  private recent: { at: number; ms: number }[] = [];
  private last: { ms: number; at: number } | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  record(ms: number): void {
    const at = this.now();
    this.last = { ms, at };
    this.recent.push({ at, ms });
    this.prune(at);
  }

  /**
   * How much of the time since `start` the loop was held up, in ms. A stall is recorded when it ends,
   * so one that began before `start` counts only for the part inside the window. Stalls under the
   * logging threshold are not recorded and so not counted.
   */
  lostSince(start: number): number {
    let lost = 0;
    for (const s of this.recent) {
      if (s.at <= start) continue;
      lost += Math.min(s.ms, s.at - start);
    }
    return lost;
  }

  summary(): LoopLagSummary {
    this.prune(this.now());
    let maxMs = 0;
    let alerts = 0;
    for (const s of this.recent) {
      if (s.ms > maxMs) maxMs = s.ms;
      if (s.ms > LOOP_LAG_ALERT_MS) alerts += 1;
    }
    return {
      windowMs: LOOP_LAG_WINDOW_MS,
      stalls: this.recent.length,
      thresholdMs: LOOP_LAG_LOG_MS,
      alerts,
      alertMs: LOOP_LAG_ALERT_MS,
      maxMs,
      last: this.last,
    };
  }

  private prune(now: number): void {
    const from = now - LOOP_LAG_WINDOW_MS;
    let i = 0;
    while (i < this.recent.length && this.recent[i]!.at < from) i += 1;
    if (i > 0) this.recent = this.recent.slice(i);
  }
}

/** This process's own record: the sampler's `onLag` writes it, the process's healthz reads it. */
export const processLoopLag = new LoopLagStats();
