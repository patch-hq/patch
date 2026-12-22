import { describe, expect, it } from 'vitest';
import type { LiveFire } from '../src/jobs/fire.js';
import { heldByWindow, limitOf, nextState, restoredState, type Facts } from '../src/jobs/rules.js';
import type { Job } from '../src/jobs/types.js';

const base: Facts = {
  limit: 1,
  queued: 0,
  inFlight: 0,
  intoOwnChat: false,
  hostOnline: true,
};
const job = (over: Record<string, unknown> = {}): Job =>
  ({ id: 'j', action: { type: 'spawn' }, ...over }) as unknown as Job;

describe('nextState', () => {
  it.each([
    ['a free slot and an online host send', {}, 'send'],
    ['no limit sends', { limit: undefined, queued: 4, inFlight: 9 }, 'send'],
    ['a full scope queues', { inFlight: 1 }, 'queue'],
    ['work already waiting queues even with a free slot', { queued: 1 }, 'queue'],
    [
      'a fire into a chat the job already runs skips the queue',
      { inFlight: 1, intoOwnChat: true },
      'send',
    ],
    ['an away host waits', { hostOnline: false }, 'waiting_host'],
    ['an away host with a full scope queues first', { hostOnline: false, inFlight: 1 }, 'queue'],
  ] as const)('%s', (_name, over, expected) => {
    expect(nextState({ ...base, ...over })).toBe(expected);
  });
});

describe('restoredState', () => {
  const f = (state: LiveFire['state'], slot: boolean, kind: 'chat' | 'exec'): LiveFire =>
    ({ state, slot, delivery: { kind } }) as LiveFire;
  it.each([
    [f('sent', true, 'chat'), 'running'],
    [f('sent', false, 'chat'), null],
    [f('sent', false, 'exec'), 'unanswered'],
    [f('queued', false, 'chat'), 'queued'],
    [f('waiting_host', false, 'chat'), 'waiting_host'],
    [f('running', true, 'chat'), 'running'],
    [f('unanswered', false, 'exec'), 'unanswered'],
  ])('%#', (fire, expected) => {
    expect(restoredState(fire)).toBe(expected);
  });
});

describe('small rules', () => {
  it('limitOf reads the queue mode before the bare concurrency', () => {
    expect(limitOf(job({ concurrency: 3 }))).toBe(3);
    expect(limitOf(job({ queueing: { mode: 'queue' } }))).toBe(1);
    expect(limitOf(job({ queueing: { mode: 'queue', concurrency: 2 } }))).toBe(2);
    expect(limitOf(job({ queueing: { mode: 'parallel' } }))).toBeUndefined();
  });
  it('a manual run is never held by the window', () => {
    const windowed = job({ window: { start: '09:00', end: '10:00', timezone: 'UTC' } });
    const noon = Date.UTC(2026, 0, 5, 12);
    expect(heldByWindow(windowed, 'cron', noon)).toBe(true);
    expect(heldByWindow(windowed, 'manual', noon)).toBe(false);
    expect(heldByWindow(job(), 'cron', noon)).toBe(false);
  });
});
