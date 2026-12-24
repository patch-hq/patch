// The one way the host waits a limited time for the server or any other peer.
//
// A timer that runs out while the process was frozen fires before the answer already waiting in the
// socket is read, and blames the peer for the host's own stall. So a deadline counts only the time
// the loop could run: when it fires it lets the loop read its sockets (`setImmediate` runs after the
// poll phase), then gives the peer the time the loop lost during the wait. The loss is
// `processLoopLag`'s, the one place that measures it; a timer that itself fired late counts too, for
// a stall too short to be recorded or a process with no sampler running.

import { processLoopLag } from '@patch/wire/loop-lag';

export interface LostTime {
  /** Milliseconds of the time since `start` that the loop was held up. */
  lostSince(start: number): number;
}

export interface DeadlineOptions {
  clock?: LostTime;
  now?: () => number;
}

/** Calls `onExpire` once `ms` of loop time has passed; returns a function that cancels it. */
export function deadline(
  ms: number,
  onExpire: () => void,
  { clock = processLoopLag, now = Date.now }: DeadlineOptions = {},
): () => void {
  const start = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let immediate: ReturnType<typeof setImmediate> | undefined;
  let cancelled = false;
  /** When the timer was due; how late it ran is time the host, not the peer, took. */
  let due = start + ms;
  let late = 0;

  const judge = (): void => {
    immediate = undefined;
    if (cancelled) return;
    const lost = Math.max(clock.lostSince(start), late);
    const left = start + ms + lost - now();
    if (left <= 0) {
      onExpire();
      return;
    }
    arm(left);
  };
  const arm = (wait: number): void => {
    due = now() + wait;
    timer = setTimeout(() => {
      timer = undefined;
      late += Math.max(0, now() - due);
      immediate = setImmediate(judge);
    }, wait);
    timer.unref?.();
  };
  arm(ms);

  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (immediate !== undefined) clearImmediate(immediate);
  };
}
