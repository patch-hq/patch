import { describe, it, expect } from 'vitest';
import { coveredBottom } from '../src/lib/keyboardInset';

describe('coveredBottom', () => {
  it('is the navigation bar while the keyboard is down', () => {
    expect(coveredBottom('android', 24, 0)).toBe(24);
    expect(coveredBottom('ios', 34, 0)).toBe(34);
  });
  it('adds an Android keyboard, which is measured from the top of the navigation bar', () => {
    expect(coveredBottom('android', 24, 310)).toBe(334);
  });
  it('takes an iOS keyboard as it is, since it is measured from the edge of the screen', () => {
    expect(coveredBottom('ios', 34, 336)).toBe(336);
  });
});
