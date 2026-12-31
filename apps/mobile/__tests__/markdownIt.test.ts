// lib/markdownIt.ts — run against the REAL markdown-it the markdown library
// ships (the component tests stub the library out, so they cannot see this).

import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { configureMarkdownIt } from '../src/lib/markdownIt';

type MarkdownItCtor = (opts: { typographer: boolean; linkify?: boolean }) => {
  renderInline(src: string): string;
  disable(rules: string | string[]): unknown;
  linkify: unknown;
};

const libRequire = createRequire(
  createRequire(import.meta.url).resolve('react-native-markdown-display/package.json'),
);
const MarkdownIt = libRequire('markdown-it') as MarkdownItCtor;

describe('configureMarkdownIt', () => {
  it('leaves what the agent wrote alone: no © for (c), no dash for --, no ± for +-', () => {
    const md = configureMarkdownIt(MarkdownIt({ typographer: true }));
    expect(md.renderInline('Pick (c) or (r), foo--bar, a +- b, wait...')).toBe(
      'Pick (c) or (r), foo--bar, a +- b, wait...',
    );
  });

  it('keeps the smart quotes the typographer option is there for', () => {
    const md = configureMarkdownIt(MarkdownIt({ typographer: true }));
    expect(md.renderInline('"quoted"')).toBe('“quoted”');
  });

  it('links a bare web or app address, and nothing the phone would refuse to open', () => {
    const md = configureMarkdownIt(MarkdownIt({ typographer: true, linkify: true }));
    const hrefs = (text: string) =>
      [...md.renderInline(text).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs('See https://example.com/a_b_c, or http://localhost:3000/x.')).toEqual([
      'https://example.com/a_b_c',
      'http://localhost:3000/x',
    ]);
    expect(hrefs('In patch://chats/c1 now')).toEqual(['patch://chats/c1']);
    expect(hrefs('README.md, a@b.com and patch://nowhere/x')).toEqual([]);
    expect(hrefs('[here](https://example.com/one)')).toEqual(['https://example.com/one']);
  });
});
