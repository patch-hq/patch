import { describe, it, expect } from 'vitest';
import { draftGoalFor, sanitizeGoal } from '../src/goalDraft.js';

describe('sanitizeGoal', () => {
  it('takes the first non-empty line, drops quotes and a Goal: prefix', () => {
    expect(sanitizeGoal('\n"Goal: Get the quote  and decide."\nextra')).toBe(
      'Get the quote and decide.',
    );
  });
  it('is null for an empty reply', () => {
    expect(sanitizeGoal('  \n ')).toBeNull();
  });
  it('rejects a refusal instead of using it as the goal', () => {
    expect(
      sanitizeGoal('I cannot provide a goal because there is no conversation to work from.'),
    ).toBeNull();
    expect(sanitizeGoal("I'm sorry, but I can't write a goal.")).toBeNull();
    expect(sanitizeGoal('Install the fix and tell the user it works')).not.toBeNull();
  });
  it('caps a runaway reply', () => {
    expect(sanitizeGoal('x'.repeat(1000))!.length).toBeLessThanOrEqual(400);
  });
});

describe('draftGoalFor', () => {
  const talk = {
    lastMessages: [{ role: 'user', content: 'refactor it', seq: 1, ts: 0 }],
    folder: '/w',
  };

  it('offers the drafted goal and sets nothing', async () => {
    const draft = async () => 'Finish the refactor';
    await expect(draftGoalFor(draft, 'c1', talk as never)).resolves.toBe('Finish the refactor');
  });

  it('says so when there is no conversation to draft from', async () => {
    const draft = async () => 'x';
    await expect(draftGoalFor(draft, 'c1', { ...talk, lastMessages: [] } as never)).rejects.toThrow(
      /no conversation/,
    );
  });

  it('says so when the draft fails', async () => {
    await expect(draftGoalFor(async () => null, 'c1', talk as never)).rejects.toThrow(
      /could not draft/,
    );
  });
});
