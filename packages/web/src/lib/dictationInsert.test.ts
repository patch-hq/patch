import { describe, expect, it } from 'vitest';
import { editAroundDictation, insertDictation } from './dictationInsert.js';

describe('insertDictation', () => {
  it('appends with a space when the caret is at the end', () => {
    expect(insertDictation('hello', 5, 'world')).toEqual({ text: 'hello world', caret: 11 });
  });
  it('inserts mid-draft and leaves the caret after the words', () => {
    expect(insertDictation('ab cd', 2, 'XX')).toEqual({ text: 'ab XX cd', caret: 5 });
  });
  it('does not double spaces that are already there', () => {
    expect(insertDictation('ab  cd', 3, 'XX')).toEqual({ text: 'ab XX cd', caret: 5 });
  });
  it('lands at the start of an empty draft with no padding', () => {
    expect(insertDictation('', 0, 'hi')).toEqual({ text: 'hi', caret: 2 });
  });
  it('clamps an out-of-range caret', () => {
    expect(insertDictation('a', 99, 'b').text).toBe('a b');
  });
  it('is a no-op for no words', () => {
    expect(insertDictation('abc', 1, '')).toEqual({ text: 'abc', caret: 1 });
  });
});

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
