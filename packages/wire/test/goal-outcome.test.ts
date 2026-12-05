import { describe, it, expect } from 'vitest';
import { parseGoalAppeal, parseGoalOutcome } from '../src/goal-outcome.js';

describe('parseGoalOutcome', () => {
  it('parses a met outcome', () => {
    expect(parseGoalOutcome('[goal: met]\nAll tests pass and the release is tagged')).toEqual({
      outcome: 'met',
      reason: 'All tests pass and the release is tagged',
    });
  });

  it('parses an impossible outcome', () => {
    expect(parseGoalOutcome('[goal: impossible]\nThe target repo no longer exists')).toEqual({
      outcome: 'impossible',
      reason: 'The target repo no longer exists',
    });
  });

  it('trims the reason', () => {
    expect(parseGoalOutcome('[goal: met]\n  done  \n')).toEqual({ outcome: 'met', reason: 'done' });
  });

  it('returns null for an ordinary system message', () => {
    expect(parseGoalOutcome('Session rotated · the last 2 messages carried over')).toBeNull();
    expect(parseGoalOutcome('')).toBeNull();
  });

  it('returns null for a goal-shaped line with an unrecognised outcome', () => {
    expect(parseGoalOutcome('[goal: not_met]\nkeep going')).toBeNull();
  });
});

describe('parseGoalAppeal', () => {
  it('parses the three kinds of appeal row', () => {
    expect(parseGoalAppeal('[goal appeal: appealed]\nStep 3 says confirm')).toEqual({
      result: 'appealed',
      reason: 'Step 3 says confirm',
    });
    expect(parseGoalAppeal('[goal appeal: accepted]\nChecked it')?.result).toBe('accepted');
    expect(parseGoalAppeal('[goal appeal: rejected]\nNo such step')?.result).toBe('rejected');
  });

  it('returns null for anything else', () => {
    expect(parseGoalAppeal('[goal: met]\nx')).toBeNull();
    expect(parseGoalAppeal('[goal appeal: maybe]\nx')).toBeNull();
  });
});
