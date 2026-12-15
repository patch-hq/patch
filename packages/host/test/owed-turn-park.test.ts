// A chat's owed turn is one record (spec/12 § Chat status): sending or parked. What a limit adds to it — when it will be released, whether
// credit came back — lives on that record, so the host's facts read it from one place.
import { describe, expect, it, vi } from 'vitest';
import { RecoveryOwner, type PendingTurn } from '../src/chat/recovery.js';

function make() {
  const persisted: string[] = [];
  const owed = new RecoveryOwner({
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    send: () => Promise.resolve(),
    persist: (chatId) => persisted.push(chatId),
    currentSessionId: () => 's1',
    model: () => 'claude-opus-5',
    cannotContinue: vi.fn(),
  });
  return { owed, persisted };
}

const turn = (waitingFor: PendingTurn['waitingFor']): PendingTurn =>
  ({ message: 'go', localId: 'L1', waitingFor }) as PendingTurn;

describe('a turn parked on a limit', () => {
  it('is owed, and waits for credit with no time to promise', () => {
    const { owed, persisted } = make();
    owed.park('c1', turn('credit'));
    expect(owed.isOwed('c1')).toBe(true);
    expect(owed.parkedOnCredit('c1')).toBe(true);
    expect(owed.creditParks()).toEqual(['c1']);
    expect(owed.parkState('c1')).toEqual({});
    expect(persisted).toEqual(['c1']);
  });

  it('carries the time it will be released, and drops it when the timer is cleared', () => {
    const { owed } = make();
    owed.park('c1', turn('credit'), 5_000);
    expect(owed.parkState('c1')).toEqual({ resumeAt: 5_000 });
    owed.setResumeAt('c1', 9_000);
    expect(owed.parkState('c1')).toEqual({ resumeAt: 9_000 });
    owed.setResumeAt('c1', undefined);
    expect(owed.parkState('c1')).toEqual({});
  });

  it('is no longer owed once unparked, and a second unpark is a no-op', () => {
    const { owed } = make();
    owed.park('c1', turn('credit'), 5_000);
    expect(owed.unpark('c1')).toBe(true);
    expect(owed.isOwed('c1')).toBe(false);
    expect(owed.parkState('c1')).toEqual({});
    expect(owed.unpark('c1')).toBe(false);
  });

  it('is put back as it was after a restart, without a time', () => {
    const { owed, persisted } = make();
    owed.restoreParked('c1', turn('credit'));
    expect(owed.parkedOnCredit('c1')).toBe(true);
    expect(owed.parkState('c1')).toEqual({});
    expect(persisted).toEqual([]);
  });
});

describe('a turn whose pause is lifted', () => {
  it('is owed from the lift to the run, and then not', () => {
    const { owed } = make();
    owed.markSending('c1');
    expect(owed.isOwed('c1')).toBe(true);
    owed.turnStarted('c1');
    expect(owed.isOwed('c1')).toBe(false);
  });
});

describe('shutdown', () => {
  it('forgets its parks on shutdown without touching the disk record', () => {
    const { owed, persisted } = make();
    owed.park('c1', turn('credit'));
    persisted.length = 0;
    owed.forgetParks();
    expect(owed.isOwed('c1')).toBe(false);
    expect(persisted).toEqual([]);
  });
});

describe('an owed turn with an empty message', () => {
  it('is reported on the chat, not sent and not thrown', () => {
    const send = vi.fn(() => Promise.resolve());
    const cannotContinue = vi.fn();
    const owed = new RecoveryOwner({
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      send,
      persist: () => undefined,
      currentSessionId: () => 's1',
      model: () => 'claude-opus-5',
      cannotContinue,
    });
    const parked = { message: '', localId: 'L1', waitingFor: 'credit' } as PendingTurn;
    expect(owed.resend('c1', parked, 'rl-resume-c1-1')).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(cannotContinue).toHaveBeenCalledWith('c1', expect.stringContaining('empty'));
  });
});
