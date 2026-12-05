import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateStuckTracker, installErrorText } from '../src/updateStuck.js';

const MIN = 60_000;

describe('UpdateStuckTracker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (): { t: UpdateStuckTracker; changes: () => number } => {
    let n = 0;
    return {
      t: new UpdateStuckTracker({ onChange: () => (n += 1), now: () => Date.now() }),
      changes: () => n,
    };
  };

  it('is not stuck while the hold is young, and says so once it is old enough', () => {
    const { t, changes } = make();
    t.begin('call');
    vi.advanceTimersByTime(29 * MIN);
    expect(t.current('2.0.0')).toBeUndefined();
    expect(changes()).toBe(0);
    vi.advanceTimersByTime(MIN);
    expect(t.current('2.0.0')).toMatchObject({ reason: 'call', latestVersion: '2.0.0' });
    expect(changes()).toBe(1);
  });

  it('clears and reports the change when the call ends', () => {
    const { t, changes } = make();
    t.begin('call');
    vi.advanceTimersByTime(31 * MIN);
    t.end('call');
    expect(t.current('2.0.0')).toBeUndefined();
    expect(changes()).toBe(2);
  });

  it('ending a hold that was never stuck reports nothing and cancels the clock', () => {
    const { t, changes } = make();
    t.begin('call');
    t.end('call');
    vi.advanceTimersByTime(60 * MIN);
    expect(changes()).toBe(0);
    expect(t.current(undefined)).toBeUndefined();
  });

  it('repeating a failure keeps its original clock and carries the error', () => {
    const { t } = make();
    t.begin('install', 'disk full');
    vi.advanceTimersByTime(20 * MIN);
    t.begin('install', 'disk full');
    vi.advanceTimersByTime(11 * MIN);
    expect(t.current('3')).toMatchObject({ reason: 'install', error: 'disk full' });
  });

  it('reports the longest-standing cause', () => {
    const { t } = make();
    t.begin('install', 'x');
    vi.advanceTimersByTime(10 * MIN);
    t.begin('call');
    vi.advanceTimersByTime(40 * MIN);
    expect(t.current(undefined)?.reason).toBe('install');
  });
});

describe('installErrorText', () => {
  it('words a full disk', () => {
    expect(installErrorText('write failed: ENOSPC')).toBe('this computer is out of disk space');
  });
  it('flattens and caps long installer output', () => {
    const out = installErrorText(`a\n${'b'.repeat(400)}`);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out).not.toContain('\n');
  });
});
