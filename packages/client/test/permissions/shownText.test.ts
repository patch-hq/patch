import { MAX_QUOTE_CHARS } from '@patch/wire';
import { describe, expect, it } from 'vitest';
import { partEnd } from '../../src/index.js';

describe('a long text, a part at a time', () => {
  it('counts lines only of a diff: the longest quote a sensitive card allows is whole', () => {
    const text = '\n'.repeat(MAX_QUOTE_CHARS);
    expect(partEnd(text, 0, false)).toBe(text.length);
    expect(partEnd(text, 0, true)).toBe(500);
  });

  it.each([true, false])('reaches the end, whatever the text (diff: %s)', (isDiff) => {
    for (const text of ['', 'x'.repeat(50_001), 'line\n'.repeat(1800), '😀'.repeat(15_000)]) {
      const parts: string[] = [];
      for (let at = 0; at < text.length; at += parts.at(-1)!.length) {
        parts.push(text.slice(at, partEnd(text, at, isDiff)));
        expect(parts.at(-1)!).not.toMatch(/[\ud800-\udbff]$/);
      }
      expect(parts.join('')).toBe(text);
    }
  });
});
