import { describe, it, expect } from 'vitest';
import { sanitizeGoal } from '../src/goalDraft.js';

describe('sanitizeGoal', () => {
  it('takes the first non-empty line, drops quotes and a Goal: prefix', () => {
    expect(sanitizeGoal('\n"Goal: Get the quote  and decide."\nextra')).toBe(
      'Get the quote and decide.',
    );
  });
  it('is null for an empty reply', () => {
    expect(sanitizeGoal('  \n ')).toBeNull();
  });
  it('caps a runaway reply', () => {
    expect(sanitizeGoal('x'.repeat(1000))!.length).toBeLessThanOrEqual(400);
  });
});
