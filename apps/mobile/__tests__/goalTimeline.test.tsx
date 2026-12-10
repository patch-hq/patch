// spec/04 § Goals — the timeline's goal rows: one quiet row per ruling, the turn that
// starts a goal as its row, and nudges that say nothing the ruling does not.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi } from 'vitest';
import type { ChatGoalEvent } from '@patch/wire';
import { renderRN, findHost, queryHost, byTestId, hasText } from './testUtils/render';
import type { ChatEventEntry } from '../src/stores/chatStore';
import { TimelineItem } from '../src/components/chat/timeline/TimelineItem';

vi.mock('../src/api/rest', () => ({ api: {} }));

const event = (over: Partial<ChatGoalEvent>): ChatEventEntry =>
  ({
    key: 'ge1',
    seq: 1,
    kind: 'goal_event',
    goalEvent: {
      type: 'chat.goal_event',
      chatId: 'c1',
      seq: 1,
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 1,
      total: 3,
      ...over,
    },
  }) as unknown as ChatEventEntry;

const turn = (kind: 'started' | 'continue' | 'question'): ChatEventEntry =>
  ({
    key: 't1',
    seq: 2,
    kind: 'message',
    role: 'user',
    content: 'Goal: ship it',
    goalTrigger: { kind, reason: 'Ship it' },
  }) as unknown as ChatEventEntry;

describe('goal timeline rows', () => {
  it('a ruling reads as one folded line', () => {
    const r = renderRN(<TimelineItem entry={event({})} chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('goal-event')), 'Goal checked · 1 of 3 done')).toBe(
      true,
    );
  });

  it('a ruling that put a question opens to the question and its answer', () => {
    const r = renderRN(
      <TimelineItem
        entry={event({ ask: { question: 'Did CI pass?', answer: null } })}
        chatId="c1"
      />,
    );
    act(() => findHost(r.root, byTestId('goal-event-summary')).props.onPress());
    expect(hasText(r.root, 'Asked: Did CI pass?')).toBe(true);
    expect(hasText(r.root, 'Answer: not yet')).toBe(true);
  });

  it('met and impossible name the goal', () => {
    expect(
      hasText(
        renderRN(<TimelineItem entry={event({ kind: 'met' })} chatId="c1" />).root,
        'Goal met — Ship it',
      ),
    ).toBe(true);
    expect(
      hasText(
        renderRN(<TimelineItem entry={event({ kind: 'impossible' })} chatId="c1" />).root,
        'Goal impossible — Ship it',
      ),
    ).toBe(true);
  });

  it('the turn that starts a goal is its row, showing what the agent was told', () => {
    const r = renderRN(<TimelineItem entry={turn('started')} chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('goal-event')), 'Goal started — Ship it')).toBe(true);
    act(() => findHost(r.root, byTestId('goal-event-summary')).props.onPress());
    expect(hasText(r.root, 'Goal: ship it')).toBe(true);
  });

  it('a nudge or a question turn shows nothing of its own', () => {
    for (const kind of ['continue', 'question'] as const) {
      const r = renderRN(<TimelineItem entry={turn(kind)} chatId="c1" />);
      expect(queryHost(r.root, byTestId('goal-event'))).toBeNull();
      expect(queryHost(r.root, byTestId('automated-turn'))).toBeNull();
    }
  });
});
