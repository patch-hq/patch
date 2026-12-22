// ChatMarkdown.tsx — real output caching, not a component-memo wrapper.
//
// `<Markdown>` is React.memo'd, which only skips re-render for an ALREADY-
// MOUNTED instance with unchanged props; it does nothing for a fresh mount,
// which is what "leave a chat, come back" always produces (react-navigation
// unmounts a popped screen). So ChatMarkdown calls the library's own
// pipeline (parser + AstRenderer) directly and keeps the finished element,
// rather than rendering <Markdown> and hoping something downstream is free.
// These tests count how many times the STUB's `parser`
// (__tests__/stubs/markdown-display.ts) actually runs, to prove that
// pipeline fires at most once per distinct (content, style) combination,
// however many times ChatMarkdown itself is mounted.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { Text } from 'react-native';
import { renderRN, actAsync, hasText, findAllHost } from './testUtils/render';
import { ChatMarkdown } from '../src/components/ChatMarkdown';
import { ChatHostContext } from '../src/lib/fileLink';
import { __lastCopied } from './stubs/expo-clipboard';
import { routerMock } from './stubs/expo-router';
import { __parseCallCount, __resetParseCallCount, __lastRenderer } from './stubs/markdown-display';

beforeEach(() => {
  __resetParseCallCount();
});

describe('ChatMarkdown — real output caching', () => {
  it('renders the message content', () => {
    const r = renderRN(<ChatMarkdown content="hello there" color="#111" />);
    expect(hasText(r.root, 'hello there')).toBe(true);
  });

  it('parses once for a fresh mount, and NOT again for a second, unrelated mount of the same content', () => {
    const first = renderRN(<ChatMarkdown content="repeat me" color="#111" />);
    expect(hasText(first.root, 'repeat me')).toBe(true);
    expect(__parseCallCount()).toBe(1);

    // A SEPARATE renderer instance, standing in for "the chat screen that
    // rendered this message was unmounted and a fresh one mounted later" —
    // the exact case a `React.memo` on the library's own component cannot
    // help with.
    const second = renderRN(<ChatMarkdown content="repeat me" color="#111" />);
    expect(hasText(second.root, 'repeat me')).toBe(true);
    expect(__parseCallCount()).toBe(1);
  });

  it('parses again for genuinely different content', () => {
    renderRN(<ChatMarkdown content="message A" color="#111" />);
    renderRN(<ChatMarkdown content="message B" color="#111" />);
    expect(__parseCallCount()).toBe(2);
  });

  it('parses again when the same content is styled differently (a theme or bubble-colour change), never serving the wrong variant', () => {
    const onInk = renderRN(<ChatMarkdown content="same text" color="#111" onGreen={false} />);
    expect(hasText(onInk.root, 'same text')).toBe(true);
    const onGreen = renderRN(<ChatMarkdown content="same text" color="#fff" onGreen={true} />);
    expect(hasText(onGreen.root, 'same text')).toBe(true);
    expect(__parseCallCount()).toBe(2);

    // Re-rendering either variant again hits its own cache entry, not the
    // other one's.
    const onInkAgain = renderRN(<ChatMarkdown content="same text" color="#111" onGreen={false} />);
    expect(hasText(onInkAgain.root, 'same text')).toBe(true);
    expect(__parseCallCount()).toBe(2);
  });

  it('an empty message still renders without throwing', () => {
    expect(() => renderRN(<ChatMarkdown content="" color="#111" />)).not.toThrow();
  });

  // A long-running session must not accumulate one cache entry per message
  // ever seen — capped, FIFO eviction (not an LRU trying to guess what's
  // worth keeping; see the constant's own comment).
  it('caps the cache and evicts the oldest entries once the limit is exceeded', () => {
    // Comfortably past RENDER_CACHE_LIMIT (2000), whatever this file's
    // earlier tests already left cached.
    for (let i = 0; i < 2500; i++) {
      renderRN(<ChatMarkdown content={`filler ${i}`} color="#111" />);
    }
    __resetParseCallCount();
    renderRN(<ChatMarkdown content="filler 0" color="#111" />);
    expect(__parseCallCount()).toBe(1); // evicted — had to reparse
    __resetParseCallCount();
    renderRN(<ChatMarkdown content="filler 2499" color="#111" />);
    expect(__parseCallCount()).toBe(0); // most recent — still warm
  });
});

describe('ChatMarkdown — external links', () => {
  it('an http link renders its text plus the open-in-browser icon; a mailto link has no icon', async () => {
    renderRN(<ChatMarkdown content="x" color="#111" />);
    const { rules, style } = __lastRenderer();
    const link = (href: string) =>
      renderRN(
        rules['link']!(
          { key: 'l', type: 'link', attributes: { href } } as never,
          [<Text key="t">label</Text>],
          [],
          style as never,
        ) as React.ReactElement,
      );
    const icon = (r: ReturnType<typeof link>) =>
      r.root.findAll((n) => n.props.testID === 'link-external').length > 0;
    const web = link('https://example.com');
    expect(hasText(web.root, 'label')).toBe(true);
    expect(icon(web)).toBe(true);
    const mail = link('mailto:a@b.c');
    expect(hasText(mail.root, 'label')).toBe(true);
    expect(icon(mail)).toBe(false);
  });
});

describe('ChatMarkdown — long-press a link copies it', () => {
  it('long-pressing an http link puts its URL on the clipboard', async () => {
    renderRN(<ChatMarkdown content="x" color="#111" />);
    const { rules, style } = __lastRenderer();
    const r = renderRN(
      rules['link']!(
        { key: 'l', type: 'link', attributes: { href: 'https://example.com/a?b=1' } } as never,
        [<Text key="t">label</Text>],
        [],
        style as never,
      ) as React.ReactElement,
    );
    const label = findAllHost(r.root, (n) => typeof n.props.onLongPress === 'function')[0]!;
    await actAsync(() => label.props.onLongPress());
    expect(__lastCopied()).toBe('https://example.com/a?b=1');
  });
});

describe('ChatMarkdown — links to other chats', () => {
  it.each([
    ['/chats/abc-123', '/chats/abc-123'],
    ['patch://chats/abc-123', '/chats/abc-123'],
  ])('%s opens that chat in the app, with no preview toggle', (href, route) => {
    routerMock.push.mockClear();
    renderRN(<ChatMarkdown content="x" color="#111" />);
    const { rules, style } = __lastRenderer();
    const r = renderRN(
      rules['link']!(
        { key: 'l', type: 'link', attributes: { href } } as never,
        [<Text key="t">label</Text>],
        [],
        style as never,
      ) as React.ReactElement,
    );
    const label = findAllHost(r.root, (n) => typeof n.props['onPress'] === 'function')[0]!;
    (label.props['onPress'] as () => void)();
    expect(routerMock.push).toHaveBeenCalledWith(route);
  });
});

describe('ChatMarkdown — links to files', () => {
  const linkTo = (href: string, host: string | null) => {
    renderRN(<ChatMarkdown content="x" color="#111" />);
    const { rules, style } = __lastRenderer();
    return renderRN(
      <ChatHostContext.Provider value={host}>
        {
          rules['link']!(
            { key: 'l', type: 'link', attributes: { href } } as never,
            [<Text key="t">label</Text>],
            [],
            style as never,
          ) as React.ReactElement
        }
      </ChatHostContext.Provider>,
    );
  };

  it('opens a path on the chat’s host in Files, at the line it names', () => {
    routerMock.push.mockClear();
    const r = linkTo('/home/tom/a.ts:12', 'h1');
    const label = findAllHost(r.root, (n) => typeof n.props['onPress'] === 'function')[0]!;
    (label.props['onPress'] as () => void)();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/files/file',
      params: { hostId: 'h1', path: '/home/tom/a.ts', line: '12' },
    });
  });

  it('does nothing without a host to open it on', () => {
    const r = linkTo('/home/tom/a.ts', null);
    expect(findAllHost(r.root, (n) => typeof n.props['onPress'] === 'function')).toHaveLength(0);
  });
});
