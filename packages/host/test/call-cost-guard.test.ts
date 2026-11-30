import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  costLimitMessage,
  headsUpText,
  startCostGuard,
  type CostLimits,
} from '../src/audio/call-cost-guard.js';

/** A call spending `perMinute` dollars a minute, checked every second on a fake clock. */
function setup(limits: CostLimits, perMinute: number) {
  let usd = 0;
  const warn = vi.fn();
  const say = vi.fn();
  const stop = vi.fn();
  const guard = startCostGuard({
    cost: () => ({ usd, estimate: false }),
    limits: () => limits,
    warn,
    say,
    stop,
  });
  const run = (seconds: number): void => {
    for (let i = 0; i < seconds; i += 1) {
      usd += perMinute / 60;
      vi.advanceTimersByTime(1000);
    }
  };
  return { warn, say, stop, guard, run, setCost: (v: number) => (usd = v) };
}

describe('call cost guard', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('warns when the cost passes the amount, and again at each multiple, never twice for one', () => {
    const t = setup({ warnUsd: 1 }, 6); // $0.10 a second
    t.run(9);
    expect(t.warn).not.toHaveBeenCalled();
    t.run(2);
    expect(t.warn).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls[0]![0]).toMatchObject({ passedUsd: 1 });
    t.run(10);
    expect(t.warn).toHaveBeenCalledTimes(2);
    expect(t.warn.mock.calls[1]![0]).toMatchObject({ passedUsd: 2 });
    expect(t.stop).not.toHaveBeenCalled();
    t.guard.stop();
  });

  test('a jump over several multiples warns once, at the highest', () => {
    const t = setup({ warnUsd: 1 }, 0);
    t.setCost(3.5);
    vi.advanceTimersByTime(1000);
    expect(t.warn).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls[0]![0]).toMatchObject({ passedUsd: 3 });
    t.guard.stop();
  });

  test('with no shut-off set, the call is never ended, however much it costs', () => {
    const t = setup({ warnUsd: 1 }, 600);
    t.run(120);
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.say).not.toHaveBeenCalled();
    t.guard.stop();
  });

  test('says a heads-up about a minute before the shut-off, once, then ends the call at the cost', () => {
    const t = setup({ warnUsd: 5, autoStopUsd: 2 }, 1); // $1 a minute
    t.run(59);
    expect(t.say).not.toHaveBeenCalled();
    t.run(2); // about $1 from the $2 limit at $1 a minute: inside the final minute
    expect(t.say).toHaveBeenCalledTimes(1);
    expect(t.say).toHaveBeenCalledWith(headsUpText(2));
    expect(t.warn).toHaveBeenCalledWith(expect.objectContaining({ endsAtUsd: 2 }));
    t.run(20);
    expect(t.say).toHaveBeenCalledTimes(1);
    expect(t.stop).not.toHaveBeenCalled();
    t.run(40);
    expect(t.stop).toHaveBeenCalledTimes(1);
    expect(t.stop.mock.calls[0]![1]).toBe(2);
    t.run(30);
    expect(t.stop).toHaveBeenCalledTimes(1);
  });

  test('a call that jumps past the shut-off ends at once', () => {
    const t = setup({ warnUsd: 5, autoStopUsd: 2 }, 0);
    t.setCost(2.5);
    vi.advanceTimersByTime(1000);
    expect(t.stop).toHaveBeenCalledWith(2.5, 2);
  });

  test('a limit changed mid-call applies to the next check', () => {
    const limits: CostLimits = { warnUsd: 1 };
    const stop = vi.fn();
    let usd = 0.5;
    const guard = startCostGuard({
      cost: () => ({ usd, estimate: false }),
      limits: () => limits,
      warn: vi.fn(),
      say: vi.fn(),
      stop,
    });
    vi.advanceTimersByTime(1000);
    expect(stop).not.toHaveBeenCalled();
    limits.autoStopUsd = 0.4;
    usd = 0.5;
    vi.advanceTimersByTime(1000);
    expect(stop).toHaveBeenCalledTimes(1);
    guard.stop();
  });

  test('an unknown price is not guarded and does not throw', () => {
    const stop = vi.fn();
    const guard = startCostGuard({
      cost: () => ({ usd: null, estimate: false }),
      limits: () => ({ warnUsd: 1, autoStopUsd: 1 }),
      warn: vi.fn(),
      say: vi.fn(),
      stop,
    });
    vi.advanceTimersByTime(5000);
    expect(stop).not.toHaveBeenCalled();
    guard.stop();
  });

  test('stopped, it checks nothing more', () => {
    const t = setup({ warnUsd: 1 }, 600);
    t.guard.stop();
    t.run(60);
    expect(t.warn).not.toHaveBeenCalled();
  });

  test('the shut-off message names the amount and where to change it', () => {
    expect(costLimitMessage(2)).toBe(
      'The call ended at its cost limit of $2.00. Change it in Settings → Voice calls.',
    );
  });
});
