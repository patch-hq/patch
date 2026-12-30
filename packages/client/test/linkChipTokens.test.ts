import { describe, it, expect } from 'vitest';
import { filePathOfHref, linkChipTokens } from '../src/lib/chipToken.js';

const known = new Set(['plant', 'deploy']);

describe('linkChipTokens', () => {
  it('links a known skill at the start, middle and end of a message', () => {
    expect(linkChipTokens('/plant now then /deploy', known)).toBe(
      '[/plant](patch-skill:plant) now then [/deploy](patch-skill:deploy)',
    );
  });
  it('leaves unknown names, paths and code alone', () => {
    expect(linkChipTokens('/nope see a/plant `/plant`\n```\n/plant\n```', known)).toBe(
      '/nope see a/plant `/plant`\n```\n/plant\n```',
    );
  });
  it('does nothing without known skills', () => {
    expect(linkChipTokens('/plant', new Set())).toBe('/plant');
  });
});

describe('linkChipTokens — code, links and punctuation', () => {
  const link = (n: string): string => `[/${n}](patch-skill:${n})`;
  it('leaves tilde fences, unclosed fences and indented code alone', () => {
    expect(linkChipTokens('~~~\n/plant\n~~~', known)).toBe('~~~\n/plant\n~~~');
    expect(linkChipTokens('```\n/plant and more', known)).toBe('```\n/plant and more');
    expect(linkChipTokens('text\n\n    /plant\n\n/plant', known)).toBe(
      `text\n\n    /plant\n\n${link('plant')}`,
    );
  });
  it('leaves code spans of any backtick count alone, and links after a fence closes', () => {
    expect(linkChipTokens('``/plant`` and `` a ` /plant ``', known)).toBe(
      '``/plant`` and `` a ` /plant ``',
    );
    expect(linkChipTokens('```\n/plant\n```\n/plant', known)).toBe(
      `\`\`\`\n/plant\n\`\`\`\n${link('plant')}`,
    );
  });
  it('never writes a link inside an existing link', () => {
    expect(linkChipTokens('see [the /plant doc](http://x.test) now', known)).toBe(
      'see [the /plant doc](http://x.test) now',
    );
    expect(linkChipTokens('<http://x.test/plant>', known)).toBe('<http://x.test/plant>');
  });
  it('links a skill in brackets, quotes or emphasis, or before punctuation', () => {
    expect(linkChipTokens('(/plant)', known)).toBe(`(${link('plant')})`);
    expect(linkChipTokens('"/plant"', known)).toBe(`"${link('plant')}"`);
    expect(linkChipTokens("/plant's job", known)).toBe(`${link('plant')}'s job`);
    expect(linkChipTokens('**/plant**', known)).toBe(`**${link('plant')}**`);
    expect(linkChipTokens('/plant…', known)).toBe(`${link('plant')}…`);
    expect(linkChipTokens('/plant. /deploy?', known)).toBe(`${link('plant')}. ${link('deploy')}?`);
  });
  it('does not link part of a path or a longer name', () => {
    expect(linkChipTokens('~/plant x/plant /plant/x /planter /plant-x', known)).toBe(
      '~/plant x/plant /plant/x /planter /plant-x',
    );
  });
  it('keeps a run of indented code lines together', () => {
    expect(linkChipTokens('\n    one\n    /plant\nback /plant', known)).toBe(
      `\n    one\n    /plant\nback ${link('plant')}`,
    );
  });
  it('treats a lone backtick as text, so a skill after it still links', () => {
    expect(linkChipTokens('a ` b /plant', known)).toBe(`a \` b ${link('plant')}`);
  });
});

describe('linkChipTokens — files', () => {
  const paths = (text: string) =>
    [...linkChipTokens(text, new Set()).matchAll(/\]\(([^)]*)\)/g)].map((m) =>
      filePathOfHref(m[1]!),
    );

  it('links a file with no skills known, in brackets and before punctuation', () => {
    expect(paths('fix @"src/a b.ts", (@"docs/")')).toEqual(['src/a b.ts', 'docs/']);
  });
  it('keeps a path markdown would read whole', () => {
    expect(paths('@"app/(tabs)/[id]_*x*.tsx"')).toEqual(['app/(tabs)/[id]_*x*.tsx']);
  });
  it('leaves code and names typed by hand alone', () => {
    const text = '`@"a.ts"` @tom @patch/wire';
    expect(linkChipTokens(text, new Set())).toBe(text);
  });
});
