// A chat's owed turn is one record (spec/12 § Chat status): sending, parked, or
// interrupted. What a limit or a retry adds to it — when it will be released,
// whether credit came back, whether it is a retry going round again — lives on
// that record, so the host's facts read it from one place.
import { describe, expect, it, vi } from 'vitest';
import { RecoveryOwner, type PendingTurn } from '../src/chat/recovery.js';

function make() {
  const persisted: string[] = [];
  const owed = new RecoveryOwner({
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    send: () => Promise.resolve(),
    persist: (chatId) => persisted.push(chatId),
    emitState: () => undefined,
    announce: () => undefined,
    drawnSeqOf: () => undefined,
    restartPending: () => false,
    isDelegate: () => false,
    setInterruptedFact: () => undefined,
    currentSessionId: () => 's1',
    model: () => 'claude-opus-5',
    cannotContinue: vi.fn(),
    isUnattendedChild: () => false,
  });
  return { owed, persisted };
}

const turn = (waitingFor: PendingTurn['waitingFor']): PendingTurn =>
  ({ message: 'go', localId: 'L1', waitingFor }) as PendingTurn;

describe('a turn parked on a limit', () => {
  it('is owed, and waits for credit with no time to promise', () => {
    const { owed, persisted } = make();
    owed.park('c1', 'credit', turn('credit'));
    expect(owed.isOwed('c1')).toBe(true);
    expect(owed.parkedOnCredit('c1')).toBe(true);
    expect(owed.creditParks()).toEqual(['c1']);
    expect(owed.parkState('c1')).toEqual({});
    expect(persisted).toEqual(['c1']);
  });

  it('carries the time it will be released, and drops it when the timer is cleared', () => {
    const { owed } = make();
    owed.park('c1', 'credit', turn('credit'), 5_000);
    expect(owed.parkState('c1')).toEqual({ resumeAt: 5_000 });
    owed.setResumeAt('c1', 9_000);
    expect(owed.parkState('c1')).toEqual({ resumeAt: 9_000 });
    owed.setResumeAt('c1', undefined);
    expect(owed.parkState('c1')).toEqual({});
  });

  it('is told once that credit came back, and only while parked on credit', () => {
    const { owed } = make();
    expect(owed.offerCredit('c1')).toBe(false);
    owed.park('c1', 'credit', turn('credit'));
    expect(owed.offerCredit('c1')).toBe(true);
    expect(owed.parkState('c1')).toEqual({ creditReturned: true });
    expect(owed.offerCredit('c1')).toBe(false);
    owed.park('c2', 'retry', turn('retry'));
    expect(owed.offerCredit('c2')).toBe(false);
  });

  it('is no longer owed once unparked, and a second unpark is a no-op', () => {
    const { owed } = make();
    owed.park('c1', 'credit', turn('credit'), 5_000);
    expect(owed.unpark('c1')).toBe(true);
    expect(owed.isOwed('c1')).toBe(false);
    expect(owed.parkState('c1')).toEqual({});
    expect(owed.unpark('c1')).toBe(false);
  });

  it('is put back as it was after a restart, without a time', () => {
    const { owed, persisted } = make();
    owed.restoreParked('c1', 'credit', turn('credit'));
    expect(owed.parkedOnCredit('c1')).toBe(true);
    expect(owed.parkState('c1')).toEqual({});
    expect(persisted).toEqual([]);
  });
});

describe('a turn that is a retry', () => {
  it('reads retrying while parked for one, and not for a credit wait', () => {
    const { owed } = make();
    owed.park('c1', 'retry', turn('retry'));
    owed.park('c2', 'credit', turn('credit'));
    expect(owed.retrying('c1')).toBe(true);
    expect(owed.parkedOnCredit('c1')).toBe(false);
    expect(owed.retrying('c2')).toBe(false);
  });

  it('reads retrying from the lift to the run, and then stops', () => {
    const { owed } = make();
    owed.markRetrying('c1');
    expect(owed.isOwed('c1')).toBe(true);
    expect(owed.retrying('c1')).toBe(true);
    owed.turnStarted('c1');
    expect(owed.retrying('c1')).toBe(false);
    expect(owed.isOwed('c1')).toBe(false);
  });

  it('is not a retry for a chat that holds nothing', () => {
    expect(make().owed.retrying('c1')).toBe(false);
  });
});

describe('a turn cut off', () => {
  it('is interrupted until Continue, and is not a park', () => {
    const { owed } = make();
    owed.markInterrupted('c1');
    expect(owed.isInterrupted('c1')).toBe(true);
    expect(owed.isOwed('c1')).toBe(false);
    expect(owed.retrying('c1')).toBe(false);
    expect(owed.parkState('c1')).toEqual({});
    owed.clearInterrupted('c1');
    expect(owed.isInterrupted('c1')).toBe(false);
  });

  it('forgets its parks on shutdown without touching the disk record', () => {
    const { owed, persisted } = make();
    owed.park('c1', 'credit', turn('credit'));
    persisted.length = 0;
    owed.forgetParks();
    expect(owed.isOwed('c1')).toBe(false);
    expect(persisted).toEqual([]);
  });
});
