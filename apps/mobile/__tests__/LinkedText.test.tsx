import React from 'react';
import { describe, expect, it } from 'vitest';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { renderRN } from './testUtils/render';
import { LinkedText } from '../src/components/markdown/LinkedText';
import { leafRules } from '../src/components/markdown/rules';
import { ToolCodeText } from '../src/components/chat/timeline/toolParts';
import { __lastCopied } from './stubs/expo-clipboard';

type Root = ReturnType<typeof renderRN>['root'];
const links = (root: Root) =>
  root.findAll((n) => (n.type as unknown) === 'Text' && n.props.accessibilityRole === 'link');
const words = (root: Root) => links(root).map((n) => n.props.children[0]);

const codeInline = (content: string, parents: unknown[] = []) =>
  renderRN(
    <Text>
      {leafRules(false)['code_inline']!(
        { key: 'c', type: 'code_inline', content } as never,
        [],
        parents as never,
        { link: { color: '#0a0' }, code_inline: {} } as never,
      )}
    </Text>,
  ).root;

describe('addresses in plain text on the phone', () => {
  it('makes each address a link that a long press copies', async () => {
    const { root } = renderRN(<LinkedText text="at https://example.com/a, or patch://nowhere/b" />);
    expect(words(root)).toEqual(['https://example.com/a']);
    await act(async () => links(root)[0]!.props.onLongPress());
    expect(__lastCopied()).toBe('https://example.com/a');
  });

  it('links an address in a tool call', () => {
    const { root } = renderRN(<ToolCodeText value={{ url: 'https://example.com/a' }} />);
    expect(words(root)).toEqual(['https://example.com/a']);
  });

  it('links an address in inline code, unless the code is already inside a link', () => {
    expect(words(codeInline('GET https://example.com/a'))).toEqual(['https://example.com/a']);
    expect(words(codeInline('https://example.com/a', [{ type: 'link' }]))).toEqual([]);
  });
});
