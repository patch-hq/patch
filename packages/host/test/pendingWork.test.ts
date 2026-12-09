import { describe, expect, it } from 'vitest';
import { PendingWork, type PendingWorkHost } from '../src/chat/pendingWork.js';
import type { WakeRecord } from '../src/wake.js';

function make(
  over: Partial<{
    watches: number;
    wake: Partial<WakeRecord> | null;
    delegates: boolean;
    activity: 'idle' | 'running';
    goal: boolean;
    owed: boolean;
  }> = {},
) {
  const o = {
    watches: 0,
    wake: null,
    delegates: false,
    activity: 'idle',
    goal: false,
    owed: false,
    ...over,
  };
  const host = {
    watch: { count: () => o.watches },
    wake: { peek: () => o.wake as WakeRecord | null },
    delegates: { running: () => (o.delegates ? [{}] : []) },
    recovery: { isOwed: () => o.owed, isInterrupted: () => false, retrying: () => false },
    turnControl: { isRunning: () => false },
    stateEvent: { aggregateActivity: () => o.activity as 'idle' | 'running' },
    chatState: { get: () => (o.goal ? { goal: 'g' } : { goal: null }) },
    pump: { pumping: new Set<string>() },
    goals: { workArmed: () => false },
  } as unknown as PendingWorkHost;
  return new PendingWork(host);
}

describe('PendingWork', () => {
  it('counts a watch, a delegate and a one-shot wake as waiting on something outside, but not a looping wake', () => {
    expect(make({ watches: 1 }).awaitingOutside('c')).toBe(true);
    expect(make({ delegates: true }).awaitingOutside('c')).toBe(true);
    expect(make({ wake: { fireAt: 1 } }).awaitingOutside('c')).toBe(true);
    expect(make({ wake: { fireAt: 1, every: 60_000 } }).awaitingOutside('c')).toBe(false);
  });

  it('a snooze until complete waits for an agent or a one-shot wake, not for a watch', () => {
    expect(make({ delegates: true }).hasWorkToComplete('c')).toBe(true);
    expect(make({ wake: { fireAt: 1 } }).hasWorkToComplete('c')).toBe(true);
    expect(make({ watches: 1 }).hasWorkToComplete('c')).toBe(false);
  });

  it('a looping wake still counts as scheduled work that keeps a chat loaded', () => {
    expect(make({ wake: { fireAt: 1, every: 60_000 } }).hasScheduledWork('c')).toBe(true);
    expect(make().hasScheduledWork('c')).toBe(false);
  });

  it('work to complete is a pending turn, an open goal or something outside', () => {
    expect(make({ owed: true }).hasWorkToComplete('c')).toBe(true);
    expect(make({ goal: true }).hasWorkToComplete('c')).toBe(true);
    expect(make().hasWorkToComplete('c')).toBe(false);
  });

  it('a goal chat is stranded only when nothing, including a looping wake, could bring it back', () => {
    expect(make({ goal: true }).isStranded('c')).toBe(true);
    expect(make({ goal: true, wake: { fireAt: 1, every: 60_000 } }).isStranded('c')).toBe(false);
    expect(make({ goal: true, watches: 1 }).isStranded('c')).toBe(false);
    expect(make({ goal: false }).isStranded('c')).toBe(false);
  });
});
