// lib/sideThreadActions.ts — the quote line over a side thread.

import { describe, it, expect } from 'vitest';
import { offQuoteLabel } from '../src/lib/sideThreadActions';

describe('offQuoteLabel', () => {
  it('quotes a short message whole', () => {
    expect(offQuoteLabel('why?')).toBe('Off "why?"');
  });

  it('cuts a long one on a code point, never through half an emoji', () => {
    const label = offQuoteLabel(`${'a'.repeat(89)}😀 and the rest`);
    expect(label).toBe(`Off "${'a'.repeat(89)}😀"`);
  });
});
