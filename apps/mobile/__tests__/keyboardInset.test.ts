import { describe, it, expect } from 'vitest';
import { rootBottomInset } from '../src/lib/keyboardInset';

describe('rootBottomInset', () => {
  it('is the navigation bar inset while the keyboard is down', () => {
    expect(rootBottomInset(24, 0)).toBe(24);
  });
  it('adds the keyboard (measured above the nav bar) while it is up, so the bottom row sits above it', () => {
    expect(rootBottomInset(24, 310)).toBe(334);
  });
});
