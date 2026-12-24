// A reply being written must cost what was added, not the whole reply again (the phone froze while agents talked).

import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderRN, findAllHost, byType, textOf, update } from './testUtils/render';
import { ChatMarkdown } from '../src/components/ChatMarkdown';
import { renderMarkdown } from '../src/components/markdown/render';
import { __lastNodes, __parseCallCount, __resetParseCallCount } from './stubs/markdown-display';

const reply = (content: string, over: { color?: string; streaming?: boolean } = {}) => (
  <ChatMarkdown content={content} color="#111" streaming {...over} />
);
const texts = (r: ReturnType<typeof renderRN>): string[] =>
  findAllHost(r.root, byType('Text')).map((t) => textOf(t));

beforeEach(__resetParseCallCount);

describe('ChatMarkdown while streaming', () => {
  it('draws each finished block once and only the open one again', () => {
    const r = renderRN(reply('First.\n\nSec'));
    expect(texts(r)).toEqual(['First.\n\nSec']);
    update(r, reply('First.\n\nSecond.\n\nThi'));
    expect(texts(r)).toEqual(['First.\n\n', 'Second.\n\nThi']);
    __resetParseCallCount();
    for (const more of ['Third', 'Third is', 'Third is longer'])
      update(r, reply(`First.\n\nSecond.\n\n${more}`));
    expect(texts(r).join('')).toBe('First.\n\nSecond.\n\nThird is longer');
    expect(__parseCallCount()).toBe(3);
  });

  it('gives a text drawn again the same keys, so its views are updated and not made again', () => {
    const variant = { key: 'v', style: {}, selectable: false };
    const first = renderMarkdown('Some', variant);
    const keys = __lastNodes().map((n) => n.key);
    const second = renderMarkdown('Some more', variant);
    expect(second.key).toBe(first.key);
    expect(__lastNodes().map((n) => n.key)).toEqual(keys);
  });

  it('keeps no copy of a text that is about to grow', () => {
    renderRN(reply('partial'));
    __resetParseCallCount();
    renderRN(reply('partial', { streaming: false }));
    expect(__parseCallCount()).toBe(1);
  });

  it('starts again when the reply is rewritten rather than added to', () => {
    const r = renderRN(reply('One.\n\nTwo.\n'));
    update(r, reply('Other.\n\nText'));
    expect(texts(r).join('')).toBe('Other.\n\nText');
  });

  it('redraws finished blocks when the colours change', () => {
    const r = renderRN(reply('One.\n\nTwo.\n'));
    __resetParseCallCount();
    update(r, reply('One.\n\nTwo.\n', { color: '#eee' }));
    expect(__parseCallCount()).toBe(2);
  });

  it('draws the finished message whole', () => {
    const r = renderRN(reply('One.\n\nTwo.\n'));
    update(r, reply('One.\n\nTwo.\n', { streaming: false }));
    expect(texts(r)).toEqual(['One.\n\nTwo.\n']);
  });
});
