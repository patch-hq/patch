import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyedTimers, MAX_TIMEOUT_MS } from '../src/chat/keyedTimers.js';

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

  it('clamps a delay past the 32-bit ceiling instead of firing at once', () => {
    const timers = new KeyedTimers();
    const fn = vi.fn();
    timers.set('a', MAX_TIMEOUT_MS * 3, fn);
    vi.advanceTimersByTime(1_000);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MAX_TIMEOUT_MS);
    expect(fn).toHaveBeenCalledTimes(1);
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
