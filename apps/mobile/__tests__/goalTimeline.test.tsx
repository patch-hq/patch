// spec/04 § Goals — goal rows are `goal` lines drawn through the shared line row:
// one quiet row per ruling, and nudge turns that say nothing the ruling does not.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi } from 'vitest';
import { isQuietLine, type DescribableLine } from '@patch/wire/rows';
import { renderRN, findHost, byTestId, hasText } from './testUtils/render';
import type { ChatEventEntry } from '../src/stores/chatStore';
import { LineRow } from '../src/components/chat/timeline/LineRow';

vi.mock('../src/api/rest', () => ({ api: {} }));

const entryOf = (line: DescribableLine): ChatEventEntry =>
  ({ key: 'g1', seq: 1, kind: 'line', line }) as unknown as ChatEventEntry;

const goalLine = (over: Record<string, unknown>): DescribableLine =>
  ({
    type: 'goal',
    kind: 'checked',
    index: 0,
    title: 'Ship it',
    done: 1,
    total: 3,
    ...over,
  }) as unknown as DescribableLine;

const show = (line: DescribableLine) =>
  renderRN(<LineRow entry={entryOf(line)} line={line} chatId="c1" />);

describe('goal lines', () => {
  it('a ruling reads as one line', () => {
    const r = show(goalLine({}));
    expect(hasText(findHost(r.root, byTestId('line-goal')), 'Goal checked')).toBe(true);
    expect(hasText(r.root, '1 of 3 done')).toBe(true);
  });

  it('a ruling that put a question opens to the question and its answer', () => {
    const r = show(goalLine({ ask: { question: 'Did CI pass?', answer: null } }));
    act(() => findHost(r.root, byTestId('line-goal-toggle')).props.onPress());
    expect(hasText(r.root, 'Did CI pass?')).toBe(true);
    expect(hasText(r.root, 'not yet')).toBe(true);
  });

  it('met and impossible name the goal', () => {
    expect(hasText(show(goalLine({ kind: 'met' })).root, 'Goal met')).toBe(true);
    expect(hasText(show(goalLine({ kind: 'met' })).root, 'Ship it')).toBe(true);
    expect(hasText(show(goalLine({ kind: 'impossible' })).root, 'Goal impossible')).toBe(true);
  });

  it('the started line opens to what the agent was told', () => {
    const r = show(goalLine({ kind: 'started', told: 'Goal: ship it' }));
    act(() => findHost(r.root, byTestId('line-goal-toggle')).props.onPress());
    expect(hasText(r.root, 'Goal: ship it')).toBe(true);
  });

  it('a nudge or a question turn is a quiet line; a started one is too', () => {
    for (const step of ['continue', 'question', 'started']) {
      expect(isQuietLine({ type: 'trigger', source: 'goal', step, reason: 'x' } as never)).toBe(
        true,
      );
    }
  });
});
