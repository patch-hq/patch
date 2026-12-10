import { afterEach, describe, expect, it, vi } from 'vitest';
import { SnoozeClock } from '../src/chat/snoozeClock.js';

afterEach(() => vi.useRealTimers());

function clockAt(start: number) {
  vi.useFakeTimers();
  let now = start;
  const woke: string[] = [];
  const clock = new SnoozeClock(
    () => now,
    (chatId) => woke.push(chatId),
  );
  return {
    clock,
    woke,
    advance: async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

describe('SnoozeClock', () => {
  it('wakes each chat at its own time from one timer', async () => {
    const { clock, woke, advance } = clockAt(1_000);
    clock.set('late', 1_000 + 20_000);
    clock.set('soon', 1_000 + 5_000);
    expect(vi.getTimerCount()).toBe(1);
    await advance(5_000);
    expect(woke).toEqual(['soon']);
    await advance(15_000);
    expect(woke).toEqual(['soon', 'late']);
    expect(vi.getTimerCount()).toBe(0);
    clock.dispose();
  });

  it('keeps one timer however many chats are snoozed', () => {
    const { clock } = clockAt(0);
    for (let i = 0; i < 5_000; i++) clock.set(`c${i}`, 60_000 + i);
    expect(vi.getTimerCount()).toBe(1);
    clock.dispose();
  });

  it('does not wake a cleared chat', async () => {
    const { clock, woke, advance } = clockAt(0);
    clock.set('a', 5_000);
    clock.clear('a');
    await advance(10_000);
    expect(woke).toEqual([]);
    clock.dispose();
  });

  it('reads the wall clock at least every 30 seconds, since a sleeping host pauses its timers', async () => {
    vi.useFakeTimers();
    let now = 0;
    const woke: string[] = [];
    const clock = new SnoozeClock(
      () => now,
      (chatId) => woke.push(chatId),
    );
    clock.set('a', 10 * 60_000);
    // The host sleeps for ten minutes of wall time while its timers run for none of it.
    now = 10 * 60_000;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(woke).toEqual(['a']);
    clock.dispose();
  });

  it('wakes a chat whose time already passed on the next tick', async () => {
    const { clock, woke, advance } = clockAt(10_000);
    clock.set('a', 5_000);
    await advance(0);
    expect(woke).toEqual(['a']);
    clock.dispose();
  });

  it('a wake that throws does not stop the rest or the next timer', async () => {
    vi.useFakeTimers();
    let now = 0;
    const woke: string[] = [];
    const clock = new SnoozeClock(
      () => now,
      (id) => {
        woke.push(id);
        if (id === 'bad') throw new Error('boom');
      },
    );
    clock.set('bad', 1_000);
    clock.set('good', 50_000);
    now = 1_000;
    await expect(vi.advanceTimersByTimeAsync(1_000)).rejects.toThrow('boom');
    now = 50_000;
    await vi.advanceTimersByTimeAsync(50_000);
    expect(woke).toEqual(['bad', 'good']);
    clock.dispose();
  });
});
