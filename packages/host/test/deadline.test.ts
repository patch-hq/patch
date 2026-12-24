// A deadline counts the time the loop could run, not the time the process was frozen (src/deadline.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deadline } from '../src/deadline.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const noLoss = { lostSince: () => 0 };

describe('deadline', () => {
  it('expires once its time has passed, not before', async () => {
    const expired = vi.fn();
    deadline(1000, expired, { clock: noLoss });
    await vi.advanceTimersByTimeAsync(999);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('does not expire once cancelled', async () => {
    const expired = vi.fn();
    const cancel = deadline(1000, expired, { clock: noLoss });
    cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(expired).not.toHaveBeenCalled();
  });

  it('gives the peer the time the loop lost while it waited', async () => {
    const expired = vi.fn();
    const start = Date.now();
    // A 400 ms stall, recorded as the sampler records one: when it ends, at 900.
    const stall = { at: start + 900, ms: 400 };
    deadline(1000, expired, {
      clock: {
        lostSince: (from) => (Date.now() >= stall.at ? Math.min(stall.ms, stall.at - from) : 0),
      },
    });
    await vi.advanceTimersByTimeAsync(1100);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('counts a timer that itself ran late, with no sampler to say so', async () => {
    const expired = vi.fn();
    let skew = 0;
    deadline(1000, expired, { clock: noLoss, now: () => Date.now() + skew });
    // The loop was held for 600 ms past the due time: the timer runs when the process gets back to it.
    skew = 600;
    await vi.advanceTimersByTimeAsync(1000);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(700);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('is judged after the loop has read its sockets', async () => {
    const order: string[] = [];
    deadline(10, () => order.push('expired'), { clock: noLoss });
    setImmediate(() => order.push('poll phase done'));
    await vi.advanceTimersByTimeAsync(20);
    // Whatever the poll phase delivered runs before the verdict.
    expect(order).toEqual(['poll phase done', 'expired']);
  });
});
