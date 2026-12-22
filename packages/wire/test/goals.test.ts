import { describe, expect, it } from 'vitest';
import {
  GoalSetInput,
  GoalSetView,
  WireEvent,
  decode,
  encode,
  formatGoalDuration,
  goalCounts,
  goalFraction,
  goalLineIsEvent,
  goalOrdinal,
  goalPosition,
  goalSetOpen,
  type GoalView,
} from '../src/index.js';

const goal = (id: string, ...items: string[]) => ({
  id,
  title: 'ship it',
  instructions: '',
  items: items.map((text, n) => ({ id: `${id}-${n}`, text })),
});

describe('GoalSetInput', () => {
  it('accepts goals with and without items', () => {
    expect(() =>
      GoalSetInput.parse({ goals: [goal('a'), goal('b', 'tag', 'publish')] }),
    ).not.toThrow();
  });

  it.each([
    ['no goals', { goals: [] }],
    ['a repeated goal id', { goals: [goal('a'), goal('a')] }],
    [
      'an item id that is a goal id',
      { goals: [goal('a'), { ...goal('b'), items: [{ id: 'a', text: 'x' }] }] },
    ],
    ['an empty title', { goals: [{ ...goal('a'), title: '' }] }],
  ])('refuses %s', (_name, input) => {
    expect(GoalSetInput.safeParse(input).success).toBe(false);
  });

  it('reads a stored set from before goals were titles: text becomes the title, kind and the options go', () => {
    const parsed = GoalSetInput.parse({
      goals: [{ id: 'a', kind: 'prose', text: 'ship it', items: [] }],
      strictness: 'review',
    });
    expect(parsed).toEqual({ goals: [{ id: 'a', title: 'ship it', instructions: '', items: [] }] });
  });
});

const view = (over: Partial<GoalView> = {}): GoalView => ({
  id: 'g',
  title: 'ship it',
  instructions: '',
  items: [],
  judgeChatId: null,
  complete: false,
  ...over,
});

describe('goal helpers', () => {
  it('counts done items', () => {
    const item = (id: string, mark: 'open' | 'done') => ({ id, text: id, mark, note: '' });
    expect(
      goalCounts({ items: [item('a', 'done'), item('b', 'open'), item('c', 'done')] }),
    ).toEqual({ done: 2, total: 3 });
  });

  it('shows a position only for more than one goal, and stops at the last when finished', () => {
    expect(goalPosition({ goals: [view()], current: 0 })).toBeNull();
    expect(goalPosition({ goals: [view(), view({ id: 'h' })], current: 0 })).toBe('1 of 2');
    expect(goalPosition({ goals: [view(), view({ id: 'h' })], current: 2 })).toBe('2 of 2');
  });
});

describe('goals on the wire', () => {
  const goalSet = GoalSetView.parse({
    goals: [
      view({
        items: [{ id: 'i', text: 'tag', mark: 'done', note: 'ok' }],
        judgeChatId: 'judge-1',
      }),
    ],
    current: 0,
    phase: 'waiting',
    lastCheck: { at: 5, result: 'waiting', message: 'the build' },
    startedAt: 1,
  });

  it('round-trips chat.state with a goal set and status items', () => {
    const event: WireEvent = {
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'default',
      lastUpdated: 1,
      goalSet,
      statusItems: ['Approve the release'],
    };
    expect(decode(encode(event))).toEqual(event);
  });

  it('refuses the legacy goal fields on chat.state', () => {
    expect(() =>
      decode(
        JSON.stringify({
          type: 'chat.state',
          chatId: 'c1',
          permissionMode: 'default',
          lastUpdated: 1,
          goal: 'ship it',
        }),
      ),
    ).toThrow();
  });

  it('round-trips a goal trigger with its kind', () => {
    const event = {
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'continue',
      seq: 3,
      goalTrigger: { kind: 'continue', reason: 'step 1 is open' },
    } as const;
    expect(decode(encode(event))).toEqual(event);
  });

  it('clears the goal with a null request', () => {
    const event = { type: 'chat.goal_request', chatId: 'c1', goals: null } as const;
    expect(decode(encode(event))).toEqual(event);
  });
});

describe('goalSetOpen', () => {
  it('is open until complete', () => {
    expect(goalSetOpen(null)).toBe(false);
    expect(goalSetOpen({ phase: 'working' })).toBe(true);
    expect(goalSetOpen({ phase: 'waiting' })).toBe(true);
    expect(goalSetOpen({ phase: 'check_failed' })).toBe(true);
    expect(goalSetOpen({ phase: 'complete' })).toBe(false);
  });
});

describe('the goal line', () => {
  const message = (line: unknown) => ({
    type: 'chat.message',
    chatId: 'c1',
    seq: 4,
    role: 'system',
    content: 'Do it',
    line,
  });

  it('round-trips a check on a system message', () => {
    const line = {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 1,
      total: 2,
      goals: 2,
      verdict: 'not_complete',
      message: 'The deploy is missing.',
      judgeChatId: 'judge-1',
    };
    const decoded = WireEvent.parse(message(line));
    expect(decoded.type === 'chat.message' && decoded.line).toEqual(line);
  });

  it('still reads a line written before the judge became a chat', () => {
    const line = {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 1,
      total: 2,
      ask: { question: 'Is it deployed?', answer: null },
    };
    const decoded = WireEvent.parse(message(line));
    expect(decoded.type === 'chat.message' && decoded.line).toEqual(line);
  });

  it('is dropped, leaving the message, when its kind is one this build cannot read', () => {
    const decoded = WireEvent.parse(
      message({ type: 'goal', kind: 'paused', index: 0, title: '', done: 0, total: 0 }),
    );
    expect(decoded.type === 'chat.message' && decoded.line).toBeUndefined();
  });
});

describe('goal screen helpers', () => {
  it('goalFraction is the goal being worked on, clamped once complete', () => {
    const goals = [{}, {}, {}, {}] as GoalSetView['goals'];
    expect(goalFraction({ goals, current: 2 })).toBe('3/4');
    expect(goalFraction({ goals, current: 4 })).toBe('4/4');
  });
  it('goalLineIsEvent: starts, completions and judged checks only', () => {
    expect(goalLineIsEvent({ kind: 'started' })).toBe(true);
    expect(goalLineIsEvent({ kind: 'met' })).toBe(true);
    expect(goalLineIsEvent({ kind: 'checked', verdict: 'waiting' })).toBe(true);
    expect(goalLineIsEvent({ kind: 'checked' })).toBe(false);
    expect(goalLineIsEvent({ kind: 'impossible' })).toBe(false);
  });
  it('goalOrdinal and formatGoalDuration', () => {
    expect(goalOrdinal({ index: 1, goals: 4 })).toBe('Goal 2 of 4');
    expect(goalOrdinal({ index: 1 })).toBe('Goal');
    expect(formatGoalDuration(372 * 60_000)).toBe('6 h 12 m');
    expect(formatGoalDuration(5_000)).toBe('1 m');
  });
});
