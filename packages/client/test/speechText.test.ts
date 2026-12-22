import { describe, expect, it } from 'vitest';
import { insertDictation, plainSpeech, splitLiveWords } from '../src/index.js';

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
  it('spaces the words from text that follows them', () => {
    expect(insertDictation('abcd', 2, 'XX')).toEqual({ text: 'ab XX cd', caret: 5 });
  });
  it('is a no-op for no words', () => {
    expect(insertDictation('abc', 1, '')).toEqual({ text: 'abc', caret: 1 });
  });
});

describe('plainSpeech', () => {
  it('drops markdown furniture', () => {
    expect(plainSpeech('# Title\n\nSome **bold** and [a link](http://x.y) `code`.')).toBe(
      'Title. Some bold and a link code.',
    );
  });
  it('skips fenced code silently', () => {
    expect(plainSpeech('a\n```js\nlet x=1\n```\nb')).toBe('a. b');
  });
});

describe('splitLiveWords', () => {
  it('keeps the newest three words apart from the settled ones', () => {
    expect(splitLiveWords('one two three four five')).toEqual({
      settled: 'one two',
      fresh: 'three four five',
    });
  });
  it('is all fresh for a short transcript', () => {
    expect(splitLiveWords('  hi there ')).toEqual({ settled: '', fresh: 'hi there' });
  });
});
