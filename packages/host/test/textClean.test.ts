import { describe, it, expect } from 'vitest';
import { cutAt } from '../src/textClean.js';

describe('cutAt', () => {
  it('never ends on half of a surrogate pair', () => {
    expect(cutAt('ab😀', 3)).toBe('ab');
    expect(cutAt('ab😀', 4)).toBe('ab😀');
    expect(cutAt('abc', 2)).toBe('ab');
  });
});
