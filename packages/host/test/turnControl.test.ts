import { describe, it, expect, vi } from 'vitest';
import {
  TurnControl,
  loggedStoppedBy,
  outcomeOfEnd,
  statedEndOf,
  type Blocker,
} from '../src/turnControl.js';

const USER_STOP = statedEndOf('user');
const OTHER_STOP = statedEndOf('other');
const INTERRUPT = statedEndOf('message');
const FAIL = { cause: 'failed' } as const;

function blocker(over: Partial<Blocker> & { id: string }, control: TurnControl, chatId = 'c1') {
  const released: string[] = [];
  const b: Blocker = {
    kind: 'permission',
    since: 0,
    release: (cause) => {
      released.push(cause);
      control.unregister(chatId, over.id);
    },
    ...over,
  };
  control.register(chatId, b);
  return released;
}

describe('TurnControl: who ended the turn', () => {
  function endBy(by: 'user' | 'other' | 'message') {
    const tc = new TurnControl();
    const ac = new AbortController();
    tc.begin('c1', ac);
    tc.bindTurn('c1', 't1');
    const held = blocker({ id: 'p' }, tc);
    const end = tc.end('c1', statedEndOf(by));
    return { tc, ac, held, end };
  }

  it('a user stop is cause stopped by the user, holds the goal and is announced so', () => {
    const { tc, ac, held, end } = endBy('user');
    expect(end).toEqual({ turnId: 't1', cause: 'stopped', stoppedBy: 'user' });
    expect(tc.holdsGoal('c1')).toBe(true);
    expect(tc.takeAnnouncement('c1')).toEqual(end);
    expect(ac.signal.aborted).toBe(true);
    expect(held).toEqual(['stopped']);
    expect(tc.settle('c1', 'completed')).toEqual(end);
    expect(tc.lastEnd('c1')).toEqual(end);
    expect(loggedStoppedBy(end!)).toBe('user');
  });

  it('another stop is cause stopped by other: ends the turn and releases blockers, but leaves the goal live', () => {
    const { tc, ac, held, end } = endBy('other');
    expect(end).toEqual({ turnId: 't1', cause: 'stopped', stoppedBy: 'other' });
    expect(tc.holdsGoal('c1')).toBe(false);
    expect(tc.takeAnnouncement('c1')).toEqual(end);
    expect(ac.signal.aborted).toBe(true);
    expect(held).toEqual(['stopped']);
    expect(tc.settle('c1', 'completed')).toEqual(end);
    expect(tc.lastEnd('c1')).toEqual(end);
    expect(loggedStoppedBy(end!)).toBe('other');
  });

  it('a newer message is cause interrupted, with no stoppedBy; the log reads it as a stop by other', () => {
    const { tc, held, end } = endBy('message');
    expect(end).toEqual({ turnId: 't1', cause: 'interrupted' });
    expect(tc.holdsGoal('c1')).toBe(false);
    expect(held).toEqual(['interrupted']);
    expect(tc.lastEnd('c1')).toBeUndefined();
    expect(tc.settle('c1', 'completed')).toEqual(end);
    expect(loggedStoppedBy(end!)).toBe('other');
  });

  it('a failure and a natural end carry no stoppedBy', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    expect(tc.end('c1', FAIL)).toEqual({ turnId: undefined, cause: 'failed' });
    expect(tc.settle('c1', 'completed')).toEqual({ turnId: undefined, cause: 'failed' });
    expect(loggedStoppedBy({ turnId: undefined, cause: 'completed' })).toBeUndefined();
    expect(loggedStoppedBy({ turnId: undefined, cause: 'cut-off' })).toBeUndefined();
  });

  it('the user stop outranks another stop and an interruption; another stop does not displace the user stop', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.end('c1', OTHER_STOP);
    expect(tc.stated('c1')).toEqual(OTHER_STOP);
    tc.end('c1', INTERRUPT);
    expect(tc.stated('c1')).toEqual(OTHER_STOP);
    tc.end('c1', USER_STOP);
    expect(tc.stated('c1')).toEqual(USER_STOP);
    tc.end('c1', OTHER_STOP);
    expect(tc.stated('c1')).toEqual(USER_STOP);
  });

  it('a stop by other with no turn running does not hold the goal; the user stop does', () => {
    const tc = new TurnControl();
    expect(tc.end('c1', OTHER_STOP)).toBeUndefined();
    expect(tc.holdsGoal('c1')).toBe(false);
    expect(tc.end('c1', USER_STOP)).toBeUndefined();
    expect(tc.holdsGoal('c1')).toBe(true);
  });
});

describe('TurnControl', () => {
  it('a stop is the stated cause: it releases every blocker, aborts, and is announced once', () => {
    const tc = new TurnControl();
    const ac = new AbortController();
    tc.begin('c1', ac);
    tc.bindTurn('c1', 't1');
    const perm = blocker({ id: 'p' }, tc);
    const ask = blocker({ id: 'q', kind: 'question', message: 'answers' }, tc);
    const hand = blocker({ id: 'h', kind: 'handoff', message: 'cancels' }, tc);

    expect(tc.end('c1', USER_STOP)).toEqual({ turnId: 't1', cause: 'stopped', stoppedBy: 'user' });

    expect(ac.signal.aborted).toBe(true);
    expect([perm, ask, hand]).toEqual([['stopped'], ['stopped'], ['stopped']]);
    expect(tc.blockers('c1')).toEqual([]);
    expect(tc.holdsGoal('c1')).toBe(true);
    expect(tc.endedBy('c1')).toBe('user');
    expect(tc.takeAnnouncement('c1')).toEqual({
      turnId: 't1',
      cause: 'stopped',
      stoppedBy: 'user',
    });
    expect(tc.takeAnnouncement('c1')).toBeUndefined();
  });

  it('an interruption does not hold the goal; a later stop outranks it', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.end('c1', INTERRUPT);
    expect(tc.holdsGoal('c1')).toBe(false);
    expect(tc.stated('c1')).toEqual(INTERRUPT);
    tc.end('c1', USER_STOP);
    expect(tc.stated('c1')).toEqual(USER_STOP);
    expect(tc.holdsGoal('c1')).toBe(true);
  });

  it('the first cause stated wins over a later failure', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.end('c1', USER_STOP);
    tc.end('c1', FAIL);
    expect(tc.settle('c1', 'completed').cause).toBe('stopped');
  });

  it('settle reports the stated cause, not how the run closed', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.bindTurn('c1', 't1');
    tc.end('c1', INTERRUPT);
    // the real SDK closes cleanly on an abort: the run "completed"
    const end = tc.settle('c1', 'completed');
    expect(end).toEqual({ turnId: 't1', cause: 'interrupted' });
    expect(outcomeOfEnd(end.cause)).toBe('stopped');
    expect(tc.isRunning('c1')).toBe(false);
    expect(tc.lastEnd('c1')).toEqual(end);
  });

  it('with nothing stated, settle reports how the run closed', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    expect(tc.settle('c1', 'cut-off').cause).toBe('cut-off');
    expect(outcomeOfEnd('cut-off')).toBe('interrupted');
    tc.begin('c1', new AbortController());
    expect(tc.settle('c1', 'failed').cause).toBe('failed');
  });

  it('a natural end releases a hand-off and leaves approvals and questions open', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    const perm = blocker({ id: 'p', outlivesTurn: true }, tc);
    const hand = blocker({ id: 'h', kind: 'handoff', message: 'cancels' }, tc);
    const ask = blocker({ id: 'q', kind: 'question', message: 'answers', outlivesTurn: true }, tc);
    tc.settle('c1', 'completed');
    expect(hand).toEqual(['ended']);
    expect(perm).toEqual([]);
    expect(ask).toEqual([]);
    expect(tc.blockers('c1').map((b) => b.id)).toEqual(['p', 'q']);
  });

  it('a stop with no turn running holds the goal and ends nothing', () => {
    const tc = new TurnControl();
    expect(tc.end('c1', USER_STOP)).toBeUndefined();
    expect(tc.holdsGoal('c1')).toBe(true);
    expect(tc.endedBy('c1')).toBeUndefined();
    expect(tc.takeAnnouncement('c1')).toBeUndefined();
    tc.begin('c1', new AbortController());
    expect(tc.holdsGoal('c1')).toBe(false);
  });

  it('a failure stated by the host is not a user end and is not announced as a stop', () => {
    const tc = new TurnControl();
    const ac = new AbortController();
    tc.begin('c1', ac);
    tc.end('c1', FAIL);
    expect(ac.signal.aborted).toBe(true);
    expect(tc.endedBy('c1')).toBeUndefined();
    expect(tc.takeAnnouncement('c1')).toBeUndefined();
    expect(tc.settle('c1', 'completed').cause).toBe('failed');
  });

  it('a message settles what a message answers or cancels, and nothing else', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    const perm = blocker({ id: 'p' }, tc);
    const hand = blocker({ id: 'h', kind: 'handoff', message: 'cancels' }, tc);
    const ask = blocker({ id: 'q', kind: 'question', message: 'answers' }, tc);
    expect(tc.releaseForMessage('c1')).toBe(2);
    expect(perm).toEqual([]);
    expect(hand).toEqual(['message']);
    expect(ask).toEqual(['message']);
    expect(tc.isRunning('c1')).toBe(true);
  });

  it('a message to one branch leaves another branch’s question alone', () => {
    const tc = new TurnControl();
    const mine = blocker({ id: 'a', kind: 'question', message: 'answers' }, tc);
    const other = blocker({ id: 'b', kind: 'question', message: 'answers', branchId: 'b2' }, tc);
    tc.releaseForMessage('c1', (b) => (b.branchId ?? 'b1') === 'b1');
    expect(mine).toEqual(['message']);
    expect(other).toEqual([]);
  });

  it('registering reports a change, and the unregister it returns is idempotent', () => {
    const changed = vi.fn();
    const tc = new TurnControl(changed);
    const off = tc.register('c1', {
      id: 'x',
      kind: 'permission',
      since: 0,
      release: () => undefined,
    });
    expect(changed).toHaveBeenCalledTimes(1);
    off();
    off();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(tc.blockers('c1')).toEqual([]);
  });

  it('chats are independent', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.begin('c2', new AbortController());
    const other = blocker({ id: 'p' }, tc, 'c2');
    tc.end('c1', USER_STOP);
    expect(other).toEqual([]);
    expect(tc.isRunning('c2')).toBe(true);
  });

  describe('side branches', () => {
    it('are keyed by chat and branch: stopping one leaves the main track and other branches running', () => {
      const tc = new TurnControl();
      const main = new AbortController();
      const sideA = new AbortController();
      const sideB = new AbortController();
      tc.begin('c1', main);
      tc.begin('c1', sideA, 'a');
      tc.begin('c1', sideB, 'b');
      tc.bindTurn('c1', 'ta', 'a');

      expect(tc.end('c1', USER_STOP, 'a')).toEqual({
        turnId: 'ta',
        cause: 'stopped',
        stoppedBy: 'user',
      });

      expect(sideA.signal.aborted).toBe(true);
      expect(main.signal.aborted).toBe(false);
      expect(sideB.signal.aborted).toBe(false);
      expect(tc.stated('c1')).toBeUndefined();
      expect(tc.stated('c1', 'a')).toEqual(USER_STOP);
    });

    it("a side stop is not the chat's stop: no goal hold, no announcement, no user-ended mark", () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController());
      tc.begin('c1', new AbortController(), 'a');
      tc.end('c1', USER_STOP, 'a');
      expect(tc.holdsGoal('c1')).toBe(false);
      expect(tc.endedBy('c1')).toBeUndefined();
      expect(tc.takeAnnouncement('c1')).toBeUndefined();
    });

    it("ending a branch releases only that branch's blockers; the main track's release only the main's", () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController());
      tc.begin('c1', new AbortController(), 'a');
      const main = blocker({ id: 'm' }, tc);
      const side = blocker({ id: 's', branchId: 'a' }, tc);
      const other = blocker({ id: 'o', branchId: 'b' }, tc);

      tc.end('c1', USER_STOP, 'a');
      expect([main, side, other]).toEqual([[], ['stopped'], []]);

      tc.end('c1', USER_STOP);
      expect([main, other]).toEqual([['stopped'], []]);
    });

    it('settling a branch reports its stated cause and keeps what outlives the turn', () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController(), 'a');
      const perm = blocker({ id: 'p', branchId: 'a', outlivesTurn: true }, tc);
      const hand = blocker({ id: 'h', branchId: 'a', kind: 'handoff' }, tc);
      expect(tc.settle('c1', 'completed', 'a')).toEqual({ turnId: undefined, cause: 'completed' });
      expect([perm, hand]).toEqual([[], ['ended']]);
      expect(tc.isRunning('c1', 'a')).toBe(false);
      expect(tc.lastEnd('c1')).toBeUndefined();

      tc.begin('c1', new AbortController(), 'a');
      tc.end('c1', USER_STOP, 'a');
      expect(tc.settle('c1', 'failed', 'a').cause).toBe('stopped');
    });

    it('sideTurnRunning sees any branch of the chat, not the main track or another chat', () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController());
      tc.begin('c2', new AbortController(), 'a');
      expect(tc.sideTurnRunning('c1')).toBe(false);
      tc.begin('c1', new AbortController(), 'a');
      expect(tc.sideTurnRunning('c1')).toBe(true);
      tc.abandon('c1', 'a');
      expect(tc.sideTurnRunning('c1')).toBe(false);
      expect(tc.isRunning('c1')).toBe(true);
    });

    it("forget drops the chat's side turns too", () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController(), 'a');
      tc.forget('c1');
      expect(tc.sideTurnRunning('c1')).toBe(false);
    });
  });
});

it('names the turn a chat works for: its main track, or a side branch while that is idle', () => {
  const t = new TurnControl();
  expect(t.turnIdOf('c')).toBeUndefined();
  t.begin('c', new AbortController(), 'side');
  t.bindTurn('c', 'turn-side', 'side');
  expect(t.turnIdOf('c')).toBe('turn-side');
  t.begin('c', new AbortController());
  t.bindTurn('c', 'turn-main');
  expect(t.turnIdOf('c')).toBe('turn-main');
  expect(t.turnIdOf('other')).toBeUndefined();
});
