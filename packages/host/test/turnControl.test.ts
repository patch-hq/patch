import { describe, it, expect, vi } from 'vitest';
import { TurnControl, outcomeOfEnd, type Blocker } from '../src/turnControl.js';

function blocker(over: Partial<Blocker> & { id: string }, control: TurnControl, chatId = 'c1') {
  const released: string[] = [];
  const b: Blocker = {
    kind: 'permission',
    release: (cause) => {
      released.push(cause);
      control.unregister(chatId, over.id);
    },
    ...over,
  };
  control.register(chatId, b);
  return released;
}

describe('TurnControl', () => {
  it('a stop is the stated cause: it releases every blocker, aborts, and is announced once', () => {
    const tc = new TurnControl();
    const ac = new AbortController();
    tc.begin('c1', ac);
    tc.bindTurn('c1', 't1');
    const perm = blocker({ id: 'p' }, tc);
    const ask = blocker({ id: 'q', kind: 'question', message: 'answers' }, tc);
    const hand = blocker({ id: 'h', kind: 'handoff', message: 'cancels' }, tc);

    expect(tc.end('c1', 'stopped')).toEqual({ turnId: 't1', cause: 'stopped' });

    expect(ac.signal.aborted).toBe(true);
    expect([perm, ask, hand]).toEqual([['stopped'], ['stopped'], ['stopped']]);
    expect(tc.blockers('c1')).toEqual([]);
    expect(tc.holdsGoal('c1')).toBe(true);
    expect(tc.wasUserEnded('c1')).toBe(true);
    expect(tc.takeAnnouncement('c1')).toEqual({ turnId: 't1', cause: 'stopped' });
    expect(tc.takeAnnouncement('c1')).toBeUndefined();
  });

  it('an interruption does not hold the goal; a later stop outranks it', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.end('c1', 'interrupted');
    expect(tc.holdsGoal('c1')).toBe(false);
    expect(tc.stated('c1')).toBe('interrupted');
    tc.end('c1', 'stopped');
    expect(tc.stated('c1')).toBe('stopped');
    expect(tc.holdsGoal('c1')).toBe(true);
  });

  it('the first cause stated wins over a later failure', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.end('c1', 'stopped');
    tc.end('c1', 'failed');
    expect(tc.settle('c1', 'completed').cause).toBe('stopped');
  });

  it('settle reports the stated cause, not how the run closed', () => {
    const tc = new TurnControl();
    tc.begin('c1', new AbortController());
    tc.bindTurn('c1', 't1');
    tc.end('c1', 'interrupted');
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
    expect(tc.end('c1', 'stopped')).toBeUndefined();
    expect(tc.holdsGoal('c1')).toBe(true);
    expect(tc.wasUserEnded('c1')).toBe(false);
    expect(tc.takeAnnouncement('c1')).toBeUndefined();
    tc.begin('c1', new AbortController());
    expect(tc.holdsGoal('c1')).toBe(false);
  });

  it('a failure stated by the host is not a user end and is not announced as a stop', () => {
    const tc = new TurnControl();
    const ac = new AbortController();
    tc.begin('c1', ac);
    tc.end('c1', 'failed');
    expect(ac.signal.aborted).toBe(true);
    expect(tc.wasUserEnded('c1')).toBe(false);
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
    const off = tc.register('c1', { id: 'x', kind: 'permission', release: () => undefined });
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
    tc.end('c1', 'stopped');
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

      expect(tc.end('c1', 'stopped', 'a')).toEqual({ turnId: 'ta', cause: 'stopped' });

      expect(sideA.signal.aborted).toBe(true);
      expect(main.signal.aborted).toBe(false);
      expect(sideB.signal.aborted).toBe(false);
      expect(tc.stated('c1')).toBeUndefined();
      expect(tc.stated('c1', 'a')).toBe('stopped');
    });

    it("a side stop is not the chat's stop: no goal hold, no announcement, no user-ended mark", () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController());
      tc.begin('c1', new AbortController(), 'a');
      tc.end('c1', 'stopped', 'a');
      expect(tc.holdsGoal('c1')).toBe(false);
      expect(tc.wasUserEnded('c1')).toBe(false);
      expect(tc.takeAnnouncement('c1')).toBeUndefined();
    });

    it("ending a branch releases only that branch's blockers; the main track's release only the main's", () => {
      const tc = new TurnControl();
      tc.begin('c1', new AbortController());
      tc.begin('c1', new AbortController(), 'a');
      const main = blocker({ id: 'm' }, tc);
      const side = blocker({ id: 's', branchId: 'a' }, tc);
      const other = blocker({ id: 'o', branchId: 'b' }, tc);

      tc.end('c1', 'stopped', 'a');
      expect([main, side, other]).toEqual([[], ['stopped'], []]);

      tc.end('c1', 'stopped');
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
      tc.end('c1', 'stopped', 'a');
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
