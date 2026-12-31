import { describe, expect, it } from 'vitest';
import { splitLinks } from '../src/links.js';

const hrefs = (text: string, opens = (_: string) => true) =>
  splitLinks(text, opens).flatMap(({ href }) => (href === null ? [] : [href]));

describe('splitLinks', () => {
  it('cuts a text at its addresses and loses none of it', () => {
    const text = 'Open https://example.com/a, then patch://chats/c1.';
    expect(splitLinks(text, () => true)).toEqual([
      { text: 'Open ', href: null },
      { text: 'https://example.com/a', href: 'https://example.com/a' },
      { text: ', then ', href: null },
      { text: 'patch://chats/c1', href: 'patch://chats/c1' },
      { text: '.', href: null },
    ]);
  });

  it.each([
    ['(see https://example.com/a)', 'https://example.com/a'],
    [
      'https://en.wikipedia.org/wiki/Bath_(disambiguation)',
      'https://en.wikipedia.org/wiki/Bath_(disambiguation)',
    ],
    ['(https://en.wikipedia.org/wiki/Bath_(city)).', 'https://en.wikipedia.org/wiki/Bath_(city)'],
    ['**https://example.com/a**', 'https://example.com/a'],
    ['{"url":"https://example.com/a?b=1&c=2"}', 'https://example.com/a?b=1&c=2'],
    ['"line one https://example.com/a\\nline two"', 'https://example.com/a'],
    ['http://localhost:3000/x', 'http://localhost:3000/x'],
    ['www.example.com/a', 'http://www.example.com/a'],
  ])('in %s finds %s', (text, href) => {
    expect(hrefs(text)).toEqual([href]);
  });

  it.each([
    '',
    'plain words',
    'README.md',
    'a@example.com',
    'https://',
    'www.',
    'file:///etc/hosts',
  ])('finds none in %j', (text) => {
    expect(hrefs(text)).toEqual([]);
    expect(
      splitLinks(text, () => true)
        .map((s) => s.text)
        .join(''),
    ).toBe(text);
  });

  it('leaves an address nothing would open as text', () => {
    expect(hrefs('patch://nowhere', () => false)).toEqual([]);
  });

  it('reads a very long run of brackets in one pass', () => {
    const text = 'https://example.com/a' + ')'.repeat(200_000);
    expect(hrefs(text)).toEqual(['https://example.com/a']);
  });
});
