import { describe, it, expect } from 'vitest';
import { chipMarkdownStyle, makeChipParser } from '../src/components/composer/chipParser';
import { lightColors, skillChipColors } from '../src/lib/theme';

describe('makeChipParser', () => {
  const parse = makeChipParser(new Set(['plant', 'compact']), new Set(['compact']));

  it('returns one range per completed known token, wherever it falls', () => {
    expect(parse('/plant now\nthen /plant ')).toEqual([
      { type: 'mention-user', start: 0, length: 6 },
      { type: 'mention-user', start: 16, length: 6 },
    ]);
  });

  it('draws a provider command as its own range type', () => {
    expect(parse('try /compact ')).toEqual([{ type: 'mention-report', start: 4, length: 8 }]);
  });

  it('leaves unknown names, unfinished tokens and paths alone', () => {
    expect(parse('/nope x /plant')).toEqual([]);
    expect(parse('a/plant b')).toEqual([]);
  });

  it('draws a file as a pill with its quotes hidden', () => {
    expect(parse('see @"a.ts" now')).toEqual([
      { type: 'mention-user', start: 4, length: 7 },
      { type: 'syntax', start: 5, length: 1 },
      { type: 'syntax', start: 10, length: 1 },
    ]);
  });

  it('copes with a long draft and a long skill list', () => {
    const names = new Set(Array.from({ length: 5000 }, (_, i) => `skill${i}`));
    const text = Array.from({ length: 20000 }, (_, i) => `word /skill${i % 5000} `).join('');
    expect(makeChipParser(names, new Set())(text)).toHaveLength(20000);
  });
});

describe('chipMarkdownStyle', () => {
  it('takes both pills from the shared skill chip colours', () => {
    const chip = skillChipColors(lightColors);
    const style = chipMarkdownStyle(lightColors);
    expect(style.mentionUser).toMatchObject({ backgroundColor: chip.fill, color: chip.text });
    expect(style.syntax).toEqual({ color: chip.fill });
    expect(style.mentionReport).toMatchObject({
      backgroundColor: chip.fill,
      color: chip.providerText,
    });
  });
});
