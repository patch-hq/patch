// spec/04 § Goals — goal rows are `goal` lines drawn through the shared line row:
// one quiet row per ruling, and nudge turns that say nothing the ruling does not.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi } from 'vitest';
import { isQuietLine, type DescribableLine } from '@patch/wire/rows';
import { renderRN, findHost, queryHost, byTestId, hasText } from './testUtils/render';
import { routerMock } from './stubs/expo-router';
import { type ChatEventEntry } from '@patch/client';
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

  it('impossible names the goal', () => {
    expect(hasText(show(goalLine({ kind: 'impossible' })).root, 'Goal impossible')).toBe(true);
    expect(hasText(show(goalLine({ kind: 'impossible' })).root, 'Ship it')).toBe(true);
  });

  it('a start is a line with its place in the goal', () => {
    const r = show(goalLine({ kind: 'started', index: 1, goals: 3 }));
    expect(hasText(findHost(r.root, byTestId('goal-start')), 'Step 2 of 3')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-start')), 'Ship it')).toBe(true);
  });

  it('a review that wants changes says which, and opens the review', () => {
    const r = show(goalLine({ verdict: 'not_complete', message: 'Tests fail', judgeChatId: 'j1' }));
    const line = findHost(r.root, byTestId('goal-check'));
    expect(hasText(line, 'Changes needed')).toBe(true);
    expect(hasText(line, 'Tests fail')).toBe(true);
    act(() => findHost(r.root, byTestId('goal-judge-open')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/chats/j1');
  });

  it('a step done is a card; the last one is the whole goal’s', () => {
    const met = { kind: 'met', index: 1, goals: 2, items: ['Built'] };
    expect(
      hasText(findHost(show(goalLine(met)).root, byTestId('goal-complete')), 'Step 2 of 2 done'),
    ).toBe(true);
    const r = show(goalLine({ ...met, last: { goals: 2, elapsedMs: 3_720_000 } }));
    expect(queryHost(r.root, byTestId('goal-complete'))).toBeNull();
    const card = findHost(r.root, byTestId('goal-all-complete'));
    expect(hasText(card, 'Goal complete')).toBe(true);
    expect(hasText(card, '2 steps, 1 h 2 m')).toBe(true);
  });

  it('a nudge or a question turn is a quiet line; a started one is too', () => {
    for (const step of ['continue', 'question', 'started']) {
      expect(isQuietLine({ type: 'trigger', source: 'goal', step, reason: 'x' } as never)).toBe(
        true,
      );
    }
  });
});
