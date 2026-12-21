import { describe, it, expect } from 'vitest';
import { linkSkillTokens } from '../src/lib/skillToken.js';

const known = new Set(['plant', 'deploy']);

describe('linkSkillTokens', () => {
  it('links a known skill at the start, middle and end of a message', () => {
    expect(linkSkillTokens('/plant now then /deploy', known)).toBe(
      '[/plant](patch-skill:plant) now then [/deploy](patch-skill:deploy)',
    );
  });
  it('leaves unknown names, paths and code alone', () => {
    expect(linkSkillTokens('/nope see a/plant `/plant`\n```\n/plant\n```', known)).toBe(
      '/nope see a/plant `/plant`\n```\n/plant\n```',
    );
  });
  it('does nothing without known skills', () => {
    expect(linkSkillTokens('/plant', new Set())).toBe('/plant');
  });
});

describe('linkSkillTokens — code, links and punctuation', () => {
  const link = (n: string): string => `[/${n}](patch-skill:${n})`;
  it('leaves tilde fences, unclosed fences and indented code alone', () => {
    expect(linkSkillTokens('~~~\n/plant\n~~~', known)).toBe('~~~\n/plant\n~~~');
    expect(linkSkillTokens('```\n/plant and more', known)).toBe('```\n/plant and more');
    expect(linkSkillTokens('text\n\n    /plant\n\n/plant', known)).toBe(
      `text\n\n    /plant\n\n${link('plant')}`,
    );
  });
  it('leaves code spans of any backtick count alone, and links after a fence closes', () => {
    expect(linkSkillTokens('``/plant`` and `` a ` /plant ``', known)).toBe(
      '``/plant`` and `` a ` /plant ``',
    );
    expect(linkSkillTokens('```\n/plant\n```\n/plant', known)).toBe(
      `\`\`\`\n/plant\n\`\`\`\n${link('plant')}`,
    );
  });
  it('never writes a link inside an existing link', () => {
    expect(linkSkillTokens('see [the /plant doc](http://x.test) now', known)).toBe(
      'see [the /plant doc](http://x.test) now',
    );
    expect(linkSkillTokens('<http://x.test/plant>', known)).toBe('<http://x.test/plant>');
  });
  it('links a skill in brackets, quotes or emphasis, or before punctuation', () => {
    expect(linkSkillTokens('(/plant)', known)).toBe(`(${link('plant')})`);
    expect(linkSkillTokens('"/plant"', known)).toBe(`"${link('plant')}"`);
    expect(linkSkillTokens("/plant's job", known)).toBe(`${link('plant')}'s job`);
    expect(linkSkillTokens('**/plant**', known)).toBe(`**${link('plant')}**`);
    expect(linkSkillTokens('/plant…', known)).toBe(`${link('plant')}…`);
    expect(linkSkillTokens('/plant. /deploy?', known)).toBe(`${link('plant')}. ${link('deploy')}?`);
  });
  it('does not link part of a path or a longer name', () => {
    expect(linkSkillTokens('~/plant x/plant /plant/x /planter /plant-x', known)).toBe(
      '~/plant x/plant /plant/x /planter /plant-x',
    );
  });
  it('keeps a run of indented code lines together', () => {
    expect(linkSkillTokens('\n    one\n    /plant\nback /plant', known)).toBe(
      `\n    one\n    /plant\nback ${link('plant')}`,
    );
  });
  it('treats a lone backtick as text, so a skill after it still links', () => {
    expect(linkSkillTokens('a ` b /plant', known)).toBe(`a \` b ${link('plant')}`);
  });
});
