import { describe, expect, it } from 'vitest';
import { editAroundDictation } from './dictationInsert.js';

describe('editAroundDictation', () => {
  // draft 'ab cd', caret 2, words 'XX' shows 'ab XX cd' (live words at 2..6).
  it('applies typing before the caret', () => {
    expect(editAroundDictation('ab cd', 2, 'XX', 'abZ XX cd', 3)).toEqual({
      text: 'abZ cd',
      caret: 3,
    });
  });
  it('applies a backspace before the caret', () => {
    expect(editAroundDictation('ab cd', 2, 'XX', 'a XX cd', 1)).toEqual({ text: 'a cd', caret: 1 });
  });
  it('applies typing after the live words in draft coordinates', () => {
    expect(editAroundDictation('ab cd', 2, 'XX', 'ab XX cdZ', 9)).toEqual({
      text: 'ab cdZ',
      caret: 6,
    });
  });
  it('refuses an edit inside the live words', () => {
    expect(editAroundDictation('ab cd', 2, 'XX', 'ab X cd', 4)).toBeNull();
  });
});
