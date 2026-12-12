import { describe, it, expect } from 'vitest';
import {
  creditPause,
  creditPauseText,
  formatResumeTime,
  goalPausedByStop,
  headerPill,
  queueChip,
  queueRefusedCopy,
  sendLabel,
  stopOffered,
  turnEndLine,
  turnEndOffersContinue,
} from '../src/index.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const since = NOW - 5 * 60_000;

describe('queueChip', () => {
  it('says when a message goes in, by the server delivery', () => {
    expect(queueChip({ position: 1, delivery: { when: 'tool', since } }).text).toBe('Queued');
    expect(queueChip({ position: 2, delivery: { when: 'tool', since } }).text).toBe('Queued');
    expect(queueChip({ position: 1, delivery: { when: 'turn', since } }).text).toBe('Queued');
    expect(queueChip({ position: 3, delivery: { when: 'turn', since } }).text).toBe('Queued');
  });

  it('names what a held message waits on', () => {
    const held = (reason: 'approval' | 'host_away' | 'memory') =>
      queueChip({ position: 1, delivery: { when: 'held', reason, since } });
    expect(held('approval').text).toBe('Waiting for your approval');
    expect(held('host_away').text).toBe('Waiting for the host to come back');
    expect(held('memory').text).toBe('Waiting: host low on memory');
    expect(held('approval').tone).toBe('held');
  });

  it('a stuck message reads like any waiting one: the server re-sends it, nothing is said', () => {
    const c = queueChip({ position: 1, delivery: { when: 'stuck', since }, now: NOW });
    expect(c.text).toBe('Queued');
    expect(c.tone).toBe('normal');
    expect(
      queueChip({ position: 2, delivery: { when: 'stuck', since: NOW - 1000 }, now: NOW }).text,
    ).toBe('Queued');
  });

  it('a hold outranks a pause, a pause outranks the delivery', () => {
    const pause = creditPause({ chatStatus: { state: 'paused', reason: 'session' } });
    expect(
      queueChip({ position: 1, delivery: { when: 'held', reason: 'approval', since }, pause }).text,
    ).toBe('Waiting for your approval');
    expect(
      queueChip({ position: 1, delivery: { when: 'tool', since }, pause, now: NOW }).text,
    ).toBe('Paused · session limit');
  });

  it('reads Queued whatever the place, from a server that states no delivery', () => {
    for (const position of [1, 2, 11, 22, 113]) {
      expect(queueChip({ position }).text).toBe('Queued');
    }
  });
});

describe('creditPause', () => {
  it('reads limits, credit and sign-in from the status', () => {
    expect(creditPause({ chatStatus: { state: 'waiting_for_sign_in' } })?.kind).toBe('signed_out');
    expect(creditPause({ chatStatus: { state: 'failed', reason: 'out_of_credit' } })?.kind).toBe(
      'out',
    );
    expect(creditPause({ chatStatus: { state: 'running' } })).toBeNull();
    const offline = creditPause({ chatStatus: { state: 'paused', reason: 'no_connection' } });
    expect(offline).toEqual({ kind: 'connection', resetsAt: null });
    expect(creditPauseText(offline!)).toBe('no connection');
    expect(creditPause(undefined)).toBeNull();
  });
  it('never promises a reset that has passed, nor one a person must act on', () => {
    expect(creditPauseText({ kind: 'limit', scope: 'week', resetsAt: NOW - 1 }, NOW)).toBe(
      'weekly limit · resuming…',
    );
    expect(
      creditPause({
        chatStatus: { state: 'paused', resetsAt: NOW + 1000, limit: { next: 'ask' } as never },
      })?.resetsAt,
    ).toBeNull();
  });
  it('formats a reset as the time today, else with the date', () => {
    expect(formatResumeTime(NOW + 3_600_000, NOW)).toMatch(/^\d{2}:\d{2}$/);
    expect(formatResumeTime(NOW + 3 * 86_400_000, NOW)).toMatch(/^\d{1,2} \w{3} \d{2}:\d{2}$/);
  });
});

describe('turnEndLine', () => {
  it('speaks for a stop by the user and nothing else', () => {
    expect(turnEndLine({ cause: 'stopped', stoppedBy: 'user' })).toBe('Stopped');
    expect(turnEndLine({ cause: 'stopped', stoppedBy: 'other' })).toBeNull();
    expect(turnEndLine({ cause: 'interrupted' })).toBeNull();
    for (const cause of ['completed', 'failed', 'cut-off'] as const) {
      expect(turnEndLine({ cause })).toBeNull();
    }
    expect(turnEndLine(undefined)).toBeNull();
    expect(turnEndLine({})).toBeNull();
  });
  it('reads a stop with no stoppedBy as the user (an older host)', () => {
    expect(turnEndLine({ cause: 'stopped' })).toBe('Stopped');
    expect(turnEndOffersContinue({ cause: 'stopped' })).toBe(true);
  });
  it('offers Continue only after a stop by the user', () => {
    expect(turnEndOffersContinue({ cause: 'stopped', stoppedBy: 'user' })).toBe(true);
    expect(turnEndOffersContinue({ cause: 'stopped', stoppedBy: 'other' })).toBe(false);
    expect(turnEndOffersContinue({ cause: 'interrupted' })).toBe(false);
    expect(turnEndOffersContinue({ cause: 'cut-off' })).toBe(false);
  });
  it('holds the goal only for the stop of the user', () => {
    const idle = (lastEnd: {
      turnId: string;
      cause: 'stopped' | 'interrupted';
      stoppedBy?: 'user' | 'other';
    }) => goalPausedByStop({ state: 'idle', lastEnd });
    expect(idle({ turnId: 't', cause: 'stopped', stoppedBy: 'user' })).toBe(true);
    expect(idle({ turnId: 't', cause: 'stopped' })).toBe(true);
    expect(idle({ turnId: 't', cause: 'stopped', stoppedBy: 'other' })).toBe(false);
    expect(idle({ turnId: 't', cause: 'interrupted' })).toBe(false);
  });
});

describe('stopOffered', () => {
  it('is offered for a live turn and a blocker a stop releases', () => {
    expect(stopOffered({ state: 'running' })).toBe(true);
    expect(stopOffered({ state: 'waiting_for_user', waitingOn: 'permission' })).toBe(true);
    expect(stopOffered({ state: 'waiting_for_user', waitingOn: 'handoff' })).toBe(true);
  });
  it('is not offered for a question, an idle chat or none', () => {
    expect(stopOffered({ state: 'waiting_for_user', waitingOn: 'question' })).toBe(false);
    expect(stopOffered({ state: 'idle' })).toBe(false);
    expect(stopOffered(undefined)).toBe(false);
  });
  it('reads an older host by its reason', () => {
    expect(stopOffered({ state: 'waiting_for_user', reason: 'question' })).toBe(false);
    expect(stopOffered({ state: 'waiting_for_user', reason: 'permission' })).toBe(true);
  });
});

describe('headerPill', () => {
  it('says what the chat is waiting on', () => {
    expect(headerPill({ state: 'running' })).toBeNull();
    expect(headerPill({ state: 'waiting_for_user', waitingOn: 'permission' })?.text).toBe(
      'Needs your approval',
    );
    expect(headerPill({ state: 'waiting_for_user', waitingOn: 'question' })?.text).toBe(
      'Needs your answer',
    );
    expect(headerPill({ state: 'waiting_for_user', waitingOn: 'handoff' })?.text).toBe('Needs you');
    expect(
      headerPill({ state: 'waiting_for_user', waitingOn: 'handoff', message: 'sign in' })?.text,
    ).toBe('Needs you: sign in');
    expect(headerPill({ state: 'waiting_for_user', reason: 'question' })?.text).toBe(
      'Needs your answer',
    );
  });
});

describe('sendLabel', () => {
  it('says a message ends a hand-off, only with text typed', () => {
    const s = {
      state: 'waiting_for_user',
      waitingOn: 'handoff',
      messageEffect: 'cancels',
    } as const;
    expect(sendLabel(s, true)).toBe('Send and end sign-in');
    expect(sendLabel(s, false)).toBeNull();
    expect(
      sendLabel(
        { state: 'waiting_for_user', waitingOn: 'question', messageEffect: 'answers' },
        true,
      ),
    ).toBeNull();
  });
});

describe('goalPausedByStop', () => {
  it('follows lastEnd while no turn has run since', () => {
    const end = { turnId: 't1', cause: 'stopped' } as const;
    expect(goalPausedByStop({ state: 'idle', lastEnd: end })).toBe(true);
    expect(goalPausedByStop({ state: 'running', lastEnd: end })).toBe(false);
    expect(goalPausedByStop({ state: 'idle', lastEnd: { turnId: 't2', cause: 'completed' } })).toBe(
      false,
    );
  });
  it('lets lastEnd override the goal flag, and uses the flag only for an older host', () => {
    expect(
      goalPausedByStop({ state: 'idle', lastEnd: { turnId: 't', cause: 'completed' } }, true),
    ).toBe(false);
    expect(goalPausedByStop({ state: 'idle' }, true)).toBe(true);
    expect(goalPausedByStop(undefined, false)).toBe(false);
  });
});

describe('queueRefusedCopy', () => {
  it('titles every refusal the same and says why, per control, in the detail', () => {
    expect(queueRefusedCopy('unqueue', 'delivered').title.text).toBe('Not queued');
    expect(queueRefusedCopy('unqueue', 'delivered').detail).toMatch(/can't be removed/);
    expect(queueRefusedCopy('promote', 'delivered').detail).toMatch(/can't be sent now/);
    expect(queueRefusedCopy('edit', 'delivered').detail).toMatch(/composer/);
    expect(queueRefusedCopy('edit', 'unknown').detail).toMatch(/isn't in the queue/);
  });
});
