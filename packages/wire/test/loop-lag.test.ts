import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOP_LAG_WINDOW_MS, LoopLagStats, watchLoopLag } from '../src/loop-lag.js';

describe('watchLoopLag', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports a tick that ran late by more than the threshold, and only that', () => {
    const lags: number[] = [];
    const stop = watchLoopLag({
      thresholdMs: 200,
      intervalMs: 100,
      onLag: (l) => lags.push(l),
      now: () => Date.now(),
    });
    vi.advanceTimersByTime(1000);
    expect(lags).toEqual([]);
    // A stall: the clock jumps 500 ms without the timer running.
    vi.setSystemTime(Date.now() + 500);
    vi.advanceTimersByTime(100);
    expect(lags).toHaveLength(1);
    expect(lags[0]).toBeGreaterThanOrEqual(500);
    stop();
  });
});

describe('LoopLagStats', () => {
  it('sums up the stalls in its window, counting those past a second as alerts', () => {
    let t = 1_000_000;
    const stats = new LoopLagStats(() => t);
    expect(stats.summary()).toMatchObject({ stalls: 0, alerts: 0, maxMs: 0, last: null });
    stats.record(300);
    t += 1_000;
    stats.record(2_500);
    t += 1_000;
    stats.record(400);
    expect(stats.summary()).toMatchObject({
      stalls: 3,
      alerts: 1,
      maxMs: 2_500,
      last: { ms: 400, at: t },
    });
  });

  it('forgets stalls older than the window but still says when the last one was', () => {
    let t = 0;
    const stats = new LoopLagStats(() => t);
    stats.record(5_000);
    t += LOOP_LAG_WINDOW_MS + 1;
    expect(stats.summary()).toMatchObject({
      stalls: 0,
      alerts: 0,
      maxMs: 0,
      last: { ms: 5_000, at: 0 },
    });
  });
});
