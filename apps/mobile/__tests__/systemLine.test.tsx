// A system line on the phone: one typed `line` drawn by one component, with its action keyed on its type.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import type { SystemLine } from '@patch/wire';
import { renderRN, findHost, queryHost, byTestId, hasText, actSync } from './testUtils/render';
import { useChatStore, type ChatEventEntry } from '../src/stores/chatStore';

let SystemLines: typeof import('../src/components/chat/timeline/SystemLine').SystemLines;

const entry = (seq: number, line: SystemLine): ChatEventEntry =>
  ({ key: `s${seq}`, seq, rank: seq, kind: 'line', line }) as ChatEventEntry;

const draw = (...lines: SystemLine[]) =>
  renderRN(<SystemLines entries={lines.map((l, i) => entry(i + 1, l))} chatId="c1" />);

beforeEach(async () => {
  useChatStore.getState()._reset();
  ({ SystemLines } = await import('../src/components/chat/timeline/SystemLine'));
});

describe('SystemLines', () => {
  it('draws a run as one group, 4 between and 16 around', () => {
    const r = draw({ type: 'notice', text: 'one' }, { type: 'notice', text: 'two' });
    const group = findHost(r.root, byTestId('system-line-group'));
    expect(group.props.style).toMatchObject({ gap: 4, marginVertical: 16 });
    expect(hasText(r.root, 'one')).toBe(true);
    expect(hasText(r.root, 'two')).toBe(true);
  });

  it('words each type from the shared description', () => {
    const r = draw({ type: 'compaction', trigger: 'auto', preTokens: 182_000, postTokens: 31_000 });
    expect(hasText(findHost(r.root, byTestId('line-compaction')), 'Conversation compacted')).toBe(
      true,
    );
  });

  it('a line with a body expands on tap', () => {
    const r = draw({
      type: 'trigger',
      source: 'watch',
      detail: 'build',
      body: 'the whole message',
    });
    expect(queryHost(r.root, byTestId('line-trigger-body'))).toBeNull();
    actSync(() => findHost(r.root, byTestId('line-trigger-toggle')).props.onPress());
    expect(hasText(findHost(r.root, byTestId('line-trigger-body')), 'the whole message')).toBe(
      true,
    );
  });
});

describe('line actions', () => {
  it('a linked-chat line opens that chat', () => {
    const r = draw({ type: 'linked_chat', chatId: 'c2' });
    expect(findHost(r.root, byTestId('linked-chat-open'))).toBeTruthy();
  });

  it('a notice offers no action', () => {
    const r = draw({ type: 'notice', text: 'hello' });
    expect(queryHost(r.root, byTestId('linked-chat-open'))).toBeNull();
  });
});
