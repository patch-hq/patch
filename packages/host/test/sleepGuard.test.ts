import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import { createSleepGuard } from '../src/sleepGuard.js';

const logger = pino({ level: 'silent' });

function fake() {
  const kill = vi.fn();
  const spawn = vi.fn((_c: string, _a: string[]) => ({ kill, on: vi.fn() }));
  return { kill, spawn };
}

describe('sleepGuard', () => {
  it('does nothing off macOS', () => {
    const { spawn } = fake();
    createSleepGuard({ logger, platform: 'linux', spawn }).acquire()();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('runs one caffeinate tied to the daemon pid for all concurrent holders', () => {
    const { spawn, kill } = fake();
    const g = createSleepGuard({ logger, platform: 'darwin', pid: 42, spawn });
    const r1 = g.acquire();
    const r2 = g.acquire();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith('/usr/bin/caffeinate', ['-i', '-s', '-w', '42']);
    r1();
    r1();
    expect(kill).not.toHaveBeenCalled();
    r2();
    expect(kill).toHaveBeenCalledTimes(1);
    g.acquire();
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('holds -s for the daemon life once, and not off macOS', () => {
    const { spawn } = fake();
    const g = createSleepGuard({ logger, platform: 'darwin', pid: 7, spawn });
    g.holdWhilePluggedIn();
    g.holdWhilePluggedIn();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith('/usr/bin/caffeinate', ['-s', '-w', '7']);
    const off = fake();
    createSleepGuard({ logger, platform: 'linux', spawn: off.spawn }).holdWhilePluggedIn();
    expect(off.spawn).not.toHaveBeenCalled();
  });

  it('releases the lifetime hold and can take it again', () => {
    const { spawn, kill } = fake();
    const g = createSleepGuard({ logger, platform: 'darwin', pid: 7, spawn });
    g.releasePluggedInHold();
    expect(kill).not.toHaveBeenCalled();
    g.holdWhilePluggedIn();
    g.releasePluggedInHold();
    g.releasePluggedInHold();
    expect(kill).toHaveBeenCalledTimes(1);
    g.holdWhilePluggedIn();
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe('holdAwakeWhile', () => {
  it('holds a caffeinate tied to the given pid on macOS', async () => {
    const { holdAwakeWhile } = await import('../src/sleepGuard.js');
    const calls: string[][] = [];
    holdAwakeWhile(4242, {
      platform: 'darwin',
      spawn: (cmd, args) => {
        calls.push([cmd, ...args]);
        return { on: () => ({}) as never, unref: () => undefined };
      },
    });
    expect(calls).toEqual([['/usr/bin/caffeinate', '-i', '-s', '-w', '4242']]);
  });
  it('does nothing off macOS', async () => {
    const { holdAwakeWhile } = await import('../src/sleepGuard.js');
    let n = 0;
    holdAwakeWhile(1, {
      platform: 'linux',
      spawn: () => {
        n++;
        return { on: () => ({}) as never, unref: () => undefined };
      },
    });
    expect(n).toBe(0);
  });
});
