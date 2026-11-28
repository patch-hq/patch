// spec/02 § Self-update holds for calls: installing an update restarts the
// host, which would cut a live call, so the update waits for the last call to
// end, however long that takes. It says so while it waits (the host's update
// status) and logs an error at intervals; it never installs under a call.

import { describe, it, expect } from 'vitest';
import { waitForCallsToEnd, CALL_HOLD_ALERT_EVERY_MS } from '../src/selfUpdate.js';

function recorder() {
  const errors: unknown[] = [];
  const logger = { info() {}, warn() {}, error: (o: unknown) => errors.push(o) } as never;
  return { logger, errors };
}

function clock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
}

describe('waitForCallsToEnd', () => {
  it('goes straight through when no call is open', async () => {
    const c = clock();
    const waiting: boolean[] = [];
    const { logger } = recorder();
    await waitForCallsToEnd({
      activeCount: () => 0,
      logger,
      onWaiting: (w) => waiting.push(w),
      ...c,
    });
    expect(c.now()).toBe(0);
    expect(waiting).toEqual([]);
  });

  it('holds while a call is open, says so, and installs once it ends', async () => {
    const c = clock();
    const waiting: boolean[] = [];
    const { logger } = recorder();
    await waitForCallsToEnd({
      activeCount: () => (c.now() >= 30_000 ? 0 : 1),
      logger,
      pollMs: 10_000,
      onWaiting: (w) => waiting.push(w),
      ...c,
    });
    expect(c.now()).toBe(30_000);
    expect(waiting).toEqual([true, false]);
  });

  it('never installs under a call, however long it lasts, and logs an error at intervals', async () => {
    const c = clock();
    const { logger, errors } = recorder();
    const day = 24 * 60 * 60_000;
    await waitForCallsToEnd({
      activeCount: () => (c.now() >= day ? 0 : 1),
      logger,
      pollMs: 60_000,
      ...c,
    });
    expect(c.now()).toBeGreaterThanOrEqual(day);
    expect(errors.length).toBeGreaterThanOrEqual(Math.floor(day / CALL_HOLD_ALERT_EVERY_MS) - 1);
  });
});
