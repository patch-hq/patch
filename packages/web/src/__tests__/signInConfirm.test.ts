import { describe, expect, it } from 'vitest';
import { noteSignInStarted, takeSignInConfirm } from '../lib/signInConfirm.js';

describe('signInConfirm', () => {
  it('raises once for a sign-in started here', () => {
    noteSignInStarted(1_000);
    expect(takeSignInConfirm(2_000)).toBe(true);
    expect(takeSignInConfirm(3_000)).toBe(false);
  });

  it('does not raise with no sign-in started', () => {
    expect(takeSignInConfirm(5_000)).toBe(false);
  });

  it('does not raise for a sign-in started long ago', () => {
    noteSignInStarted(0);
    expect(takeSignInConfirm(16 * 60 * 1000)).toBe(false);
  });
});
