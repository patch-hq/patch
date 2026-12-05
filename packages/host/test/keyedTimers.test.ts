import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyedTimers } from '../src/chat/keyedTimers.js';

describe('KeyedTimers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires once, forgets the key before it runs, and replaces a timer set twice', () => {
    const timers = new KeyedTimers();
    const fired: string[] = [];
    timers.set('a', 100, () => fired.push('first'));
    timers.set('a', 200, () => {
      expect(timers.has('a')).toBe(false);
      fired.push('second');
    });
    vi.advanceTimersByTime(250);
    expect(fired).toEqual(['second']);
  });

  it('clear stops a timer and keys lists the pending ones', () => {
    const timers = new KeyedTimers();
    const fn = vi.fn();
    timers.set('a', 100, fn);
    timers.set('b', 100, fn);
    timers.clear('a');
    expect(timers.keys()).toEqual(['b']);
    vi.advanceTimersByTime(150);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('waits out a 30-day delay in chunks and fires only when the deadline arrives', () => {
    const timers = new KeyedTimers();
    const fn = vi.fn();
    const day = 24 * 3600_000;
    timers.set('a', 30 * day, fn);
    vi.advanceTimersByTime(25 * day);
    expect(fn).not.toHaveBeenCalled();
    expect(timers.has('a')).toBe(true);
    vi.advanceTimersByTime(5 * day - 1);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(timers.has('a')).toBe(false);
  });

  it('dispose clears everything and refuses new timers', () => {
    const timers = new KeyedTimers();
    const fn = vi.fn();
    timers.set('a', 100, fn);
    timers.dispose();
    timers.set('b', 100, fn);
    vi.advanceTimersByTime(500);
    expect(fn).not.toHaveBeenCalled();
    expect(timers.keys()).toEqual([]);
  });
});
