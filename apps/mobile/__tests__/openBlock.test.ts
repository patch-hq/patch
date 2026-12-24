// Run against the real markdown-it: whatever is appended, what was called closed must draw the same.

import { describe, it, expect } from 'vitest';
import { blocksOnly, configureMarkdownIt } from '../src/lib/markdownIt';
import { openBlockStart } from '../src/lib/openBlock';
import { MarkdownIt } from './stubs/markdown-display';

const md = configureMarkdownIt(MarkdownIt({ typographer: true })) as ReturnType<
  typeof MarkdownIt
> & { render(source: string): string };
const blocks = blocksOnly(MarkdownIt());
const parse = (source: string) => blocks.parse(source, {});

const DOCUMENTS = {
  'headings, paragraphs and code':
    '# One\n\nSome **bold** text\nover two lines.\n\n```ts\nconst a = 1;\n\n# not a heading\n```\n\nAfter.\n',
  'a list whose items hold blank lines':
    'Before\n\n- one\n\n  still one\n- two\n    - nested\n\n\n1. first\n2. second\n\nAfter\n',
  'a table straight after a paragraph': 'Text\n\na | b\n--|--\n1 | 2\n3 | 4\n\nAfter\n',
  'underlined headings and rules': 'Title\n===\n\ntext\n\n---\n\n* * *\n\nmore\n---\nend\n',
  'a quote carried on by a line that starts like a heading':
    '> quoted\n#5 is the ticket\n\nAfter\n',
  'indented code and a fence never closed':
    'A\n\n    code\n\n    more\n\nB\n\n~~~\nopen\n\nstill\n',
};

describe('openBlockStart', () => {
  it.each(Object.entries(DOCUMENTS))('%s: draws the same at every length', (_name, text) => {
    let closed = '';
    let drawn = '';
    for (let end = 1; end <= text.length; end++) {
      const rest = text.slice(closed.length, end);
      const at = openBlockStart(rest, parse);
      drawn += md.render(rest.slice(0, at));
      closed += rest.slice(0, at);
      expect(drawn + md.render(rest.slice(at))).toBe(md.render(text.slice(0, end)));
    }
    expect(closed).not.toBe('');
  });

  it('is the start while the first block is open', () => {
    expect(openBlockStart('', parse)).toBe(0);
    expect(openBlockStart('one line', parse)).toBe(0);
    expect(openBlockStart('one\ntwo\n', parse)).toBe(0);
  });
});
