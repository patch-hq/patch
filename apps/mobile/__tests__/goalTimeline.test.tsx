// spec/04 § Goals — goal rows are `goal` lines drawn through the shared line row:
// one quiet row per ruling, and nudge turns that say nothing the ruling does not.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi } from 'vitest';
import { isQuietLine, type DescribableLine } from '@patch/wire/rows';
import { renderRN, findHost, byTestId, hasText } from './testUtils/render';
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

  it('a start is a line with its place in the set', () => {
    const r = show(goalLine({ kind: 'started', index: 1, goals: 3 }));
    expect(hasText(findHost(r.root, byTestId('goal-start')), 'Goal 2 of 3')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-start')), 'Ship it')).toBe(true);
  });

  it('a verdict is a labelled line with its message, and a failed one says it will run again', () => {
    const r = show(goalLine({ verdict: 'not_complete', message: 'Tests fail', judgeChatId: 'j1' }));
    expect(hasText(findHost(r.root, byTestId('goal-check')), 'Not complete')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-check')), 'Tests fail')).toBe(true);
    const f = show(goalLine({ verdict: 'failed' }));
    expect(
      hasText(f.root, 'The judge stopped before deciding. It runs again at the next stop.'),
    ).toBe(true);
  });

  it('a completion is a card with its ticked items; the last adds the all-complete card', () => {
    const r = show(
      goalLine({
        kind: 'met',
        index: 1,
        goals: 2,
        items: ['Built', 'Deployed'],
        last: { goals: 2, elapsedMs: 3_720_000 },
      }),
    );
    expect(hasText(findHost(r.root, byTestId('goal-complete')), 'Goal 2 of 2 complete')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-complete')), '✓  Deployed')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-all-complete')), '2 goals · 1 h 2 m')).toBe(
      true,
    );
  });

  it('a nudge or a question turn is a quiet line; a started one is too', () => {
    for (const step of ['continue', 'question', 'started']) {
      expect(isQuietLine({ type: 'trigger', source: 'goal', step, reason: 'x' } as never)).toBe(
        true,
      );
    }
  });
});
