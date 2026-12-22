import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Deadlines } from '../src/jobs/deadlines.js';

describe('Deadlines', () => {
  const due: string[] = [];
  let d: Deadlines;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    due.length = 0;
    d = new Deadlines(
      () => Date.now(),
      (k) => due.push(k),
    );
  });
  afterEach(() => {
    d.close();
    vi.useRealTimers();
  });

  it('fires keys in due order from one timer', async () => {
    d.set('b', 200);
    d.set('a', 100);
    d.set('c', 300);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(due).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(100);
    expect(due).toEqual(['a', 'b', 'c']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('moves a key that is set again and drops one that is cleared', async () => {
    d.set('a', 100);
    d.set('b', 100);
    d.set('a', 500);
    d.clear('b');
    await vi.advanceTimersByTimeAsync(200);
    expect(due).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(due).toEqual(['a']);
  });

  it('a deadline set from inside a deadline is still honoured', async () => {
    const again = new Deadlines(
      () => Date.now(),
      (k) => {
        due.push(k);
        if (k === 'first') again.set('second', Date.now() + 50);
      },
    );
    again.set('first', 10);
    await vi.advanceTimersByTimeAsync(100);
    expect(due).toEqual(['first', 'second']);
    again.close();
  });

  it('waits in hops for a deadline further off than a timer can hold', async () => {
    const day = 24 * 60 * 60 * 1000;
    d.set('far', 30 * day);
    await vi.advanceTimersByTimeAsync(29 * day);
    expect(due).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * day);
    expect(due).toEqual(['far']);
  });

  it('keeps one entry per key however often it is moved', () => {
    for (let i = 1; i <= 1000; i++) d.set('k', i * 10);
    expect((d as unknown as { entries: unknown[] }).entries).toHaveLength(1);
  });

  it('a key cleared by one that fell due with it does not fire', async () => {
    const both = new Deadlines(
      () => Date.now(),
      (k) => {
        due.push(k);
        both.clear('b');
      },
    );
    both.set('a', 10);
    both.set('b', 10);
    await vi.advanceTimersByTimeAsync(20);
    expect(due).toEqual(['a']);
    both.close();
  });
});
