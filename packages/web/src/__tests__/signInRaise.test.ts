import { describe, expect, it } from 'vitest';
import { noteSignInStarted, takeSignInRaise } from '../lib/signInRaise.js';

describe('signInRaise', () => {
  it('raises once for a sign-in started here', () => {
    noteSignInStarted(1_000);
    expect(takeSignInRaise(2_000)).toBe(true);
    expect(takeSignInRaise(3_000)).toBe(false);
  });

  it('does not raise with no sign-in started', () => {
    expect(takeSignInRaise(5_000)).toBe(false);
  });

  it('does not raise for a sign-in started long ago', () => {
    noteSignInStarted(0);
    expect(takeSignInRaise(16 * 60 * 1000)).toBe(false);
  });
});
