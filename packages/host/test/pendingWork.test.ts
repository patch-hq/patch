import { describe, expect, it } from 'vitest';
import { PendingWork, type PendingWorkHost } from '../src/chat/pendingWork.js';
import type { StoredGoalSet } from '../src/chat/goalSet.js';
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
    sessionOwes: boolean;
    turnRunning: boolean;
    permission: boolean;
  }> = {},
) {
  const o = {
    watches: 0,
    wake: null,
    delegates: false,
    activity: 'idle',
    goal: false,
    owed: false,
    sessionOwes: false,
    turnRunning: false,
    permission: false,
    ...over,
  };
  const open = { endedAt: undefined } as unknown as StoredGoalSet;
  const host = {
    watch: { count: () => o.watches },
    wake: { peek: () => o.wake as WakeRecord | null },
    delegates: { running: () => (o.delegates ? [{}] : []) },
    recovery: {
      isOwed: () => o.owed,
    },
    sessionTurns: { owes: () => o.sessionOwes },
    turnControl: { isRunning: () => o.turnRunning },
    permissions: { hasPending: () => o.permission },
    stateEvent: { aggregateActivity: () => o.activity as 'idle' | 'running' },
    chatState: { get: () => ({ goalSet: o.goal ? open : null }), has: () => true },
    emitState: (chatId: string) => emitted.push(chatId),
  } as unknown as PendingWorkHost;
  return new PendingWork(host);
}

describe('PendingWork', () => {
  it('a looping wake still counts as scheduled work that keeps a chat loaded', () => {
    expect(make({ wake: { fireAt: 1, every: 60_000 } }).hasScheduledWork('c')).toBe(true);
    expect(make().hasScheduledWork('c')).toBe(false);
  });

  describe('atRest', () => {
    it('is true when nothing at all is going on', () => {
      expect(make().atRest('c')).toBe(true);
    });

    it.each([
      ['a turn running', { turnRunning: true }],
      ['the chat running', { activity: 'running' as const }],
      ['a turn owed', { owed: true }],
      ['a message the agent still owes', { sessionOwes: true }],
      ['a permission waiting', { permission: true }],
      ['a delegate running', { delegates: true }],
    ])('is false for %s, on its own', (_what, over) => {
      expect(make(over).atRest('c')).toBe(false);
    });

    it('is true with a watch or a wake waiting: a goal is checked while they wait', () => {
      expect(make({ watches: 1 }).atRest('c')).toBe(true);
      expect(make({ wake: { fireAt: 1 } }).atRest('c')).toBe(true);
    });

    it('is false while the server queue holds work, until it says otherwise', () => {
      const work = make();
      work.setQueueHeld([{ chatId: 'c', held: true }], false);
      expect(work.atRest('c')).toBe(false);
      work.setQueueHeld([{ chatId: 'c', held: false }], false);
      expect(work.atRest('c')).toBe(true);
    });
  });

  it('a snooze until done is held by anything that stops the chat being at rest, a goal, or a one-shot wake', () => {
    for (const over of [
      { activity: 'running' as const },
      { turnRunning: true },
      { owed: true },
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
