import { describe, expect, it } from 'vitest';
import { wordDiff } from '../src/prompts/diff.js';

const side = (parts: ReturnType<typeof wordDiff>, drop: 'added' | 'removed'): string =>
  parts
    .filter((p) => p.kind !== drop)
    .map((p) => p.text)
    .join('');

describe('wordDiff', () => {
  it('is all same for equal text', () => {
    expect(wordDiff('a b c', 'a b c')).toEqual([{ kind: 'same', text: 'a b c' }]);
  });

  it('marks the words an edit removes and adds, keeping whitespace', () => {
    expect(wordDiff('keep going now', 'keep going later')).toEqual([
      { kind: 'same', text: 'keep going ' },
      { kind: 'removed', text: 'now' },
      { kind: 'added', text: 'later' },
    ]);
  });

  it('shows a rewritten passage as the old words then the new, not word by word', () => {
    expect(wordDiff('You are the Manager here.', 'You can see my assistant here.')).toEqual([
      { kind: 'same', text: 'You ' },
      { kind: 'removed', text: 'are the Manager ' },
      { kind: 'added', text: 'can see my assistant ' },
      { kind: 'same', text: 'here.' },
    ]);
  });

  it('handles an emptied text and a text from nothing', () => {
    expect(wordDiff('a b', '')).toEqual([{ kind: 'removed', text: 'a b' }]);
    expect(wordDiff('', 'a b')).toEqual([{ kind: 'added', text: 'a b' }]);
  });

  it('rebuilds both texts from its parts', () => {
    const pairs: [string, string][] = [
      [
        'You are judging whether a goal\nhas been met.',
        'You are judging whether the goal\nhas not been met yet.',
      ],
      ['one two three four five', 'six seven three eight'],
      ['  leading and trailing  ', 'leading, trailing'],
    ];
    for (const [from, to] of pairs) {
      const parts = wordDiff(from, to);
      expect(side(parts, 'added')).toBe(from);
      expect(side(parts, 'removed')).toBe(to);
    }
  });
});
