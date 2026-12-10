import { describe, expect, it } from 'vitest';
import { PendingWork, type PendingWorkHost } from '../src/chat/pendingWork.js';
import type { WakeRecord } from '../src/wake.js';

const emitted: string[] = [];

function make(
  over: Partial<{
    watches: number;
    wake: Partial<WakeRecord> | null;
    delegates: boolean;
    activity: 'idle' | 'running';
    goal: boolean;
    owed: boolean;
    interrupted: boolean;
    retrying: boolean;
    turnRunning: boolean;
  }> = {},
) {
  const o = {
    watches: 0,
    wake: null,
    delegates: false,
    activity: 'idle',
    goal: false,
    owed: false,
    interrupted: false,
    retrying: false,
    turnRunning: false,
    ...over,
  };
  const host = {
    watch: { count: () => o.watches },
    wake: { peek: () => o.wake as WakeRecord | null },
    delegates: { running: () => (o.delegates ? [{}] : []) },
    recovery: {
      isOwed: () => o.owed,
      isInterrupted: () => o.interrupted,
      retrying: () => o.retrying,
    },
    turnControl: { isRunning: () => o.turnRunning },
    stateEvent: { aggregateActivity: () => o.activity as 'idle' | 'running' },
    chatState: { get: () => (o.goal ? { goal: 'g' } : { goal: null }), has: () => true },
    emitState: (chatId: string) => emitted.push(chatId),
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

  it('a looping wake still counts as scheduled work that keeps a chat loaded', () => {
    expect(make({ wake: { fireAt: 1, every: 60_000 } }).hasScheduledWork('c')).toBe(true);
    expect(make().hasScheduledWork('c')).toBe(false);
  });

  it('a snooze until done is held by a turn, an owed or retrying turn, a goal, an agent or a one-shot wake', () => {
    for (const over of [
      { activity: 'running' as const },
      { turnRunning: true },
      { owed: true },
      { interrupted: true },
      { retrying: true },
      { goal: true },
      { delegates: true },
      { wake: { fireAt: 1 } },
    ]) {
      expect(make(over).holds('c'), JSON.stringify(over)).toBe(true);
    }
  });

  it('nothing holds it, nor a watch alone, nor a looping wake alone', () => {
    expect(make().holds('c')).toBe(false);
    expect(make({ watches: 1 }).holds('c')).toBe(false);
    expect(make({ wake: { fireAt: 1, every: 60_000 } }).holds('c')).toBe(false);
  });

  it('work the server queue holds, or a message sent back and not yet answered, holds it until the server says otherwise', () => {
    const work = make();
    emitted.length = 0;
    work.holdQueue('c');
    expect(work.holds('c')).toBe(true);
    work.setQueueHeld([{ chatId: 'c', held: true }], false);
    expect(work.holds('c')).toBe(true);
    work.setQueueHeld([{ chatId: 'c', held: false }], false);
    expect(work.holds('c')).toBe(false);
    expect(emitted).toEqual(['c']);
  });

  it('a complete list releases every chat it leaves out', () => {
    const work = make();
    emitted.length = 0;
    work.setQueueHeld(
      [
        { chatId: 'a', held: true },
        { chatId: 'b', held: true },
      ],
      false,
    );
    work.setQueueHeld([{ chatId: 'b', held: true }], true);
    expect(emitted).toEqual(['a']);
  });
});
