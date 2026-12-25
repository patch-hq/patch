import { describe, it, expect } from 'vitest';
import { cutAt } from '../src/textClean.js';
import { sanitizeTitle } from '../src/titleGen.js';

describe('cutAt', () => {
  it('never ends on half of a surrogate pair', () => {
    expect(cutAt('ab😀', 3)).toBe('ab');
    expect(cutAt('ab😀', 4)).toBe('ab😀');
    expect(cutAt('abc', 2)).toBe('ab');
  });
});

describe('sanitizeTitle', () => {
  it('keeps a quoted word at the end or start of a title', () => {
    expect(sanitizeTitle('Fix the "login"')).toBe('Fix the "login"');
    expect(sanitizeTitle('"Foo" bar')).toBe('"Foo" bar');
  });
  it('truncates without leaving a lone surrogate before the ellipsis', () => {
    const out = sanitizeTitle('a'.repeat(118) + '😀😀')!;
    expect(out.endsWith('…')).toBe(true);
    expect(/[\ud800-\udbff]…$/.test(out)).toBe(false);
  });
});
