import { describe, expect, it } from 'vitest';
import {
  goalSetOpen,
  GoalSetInput,
  GoalSetView,
  decode,
  encode,
  goalCounts,
  goalPosition,
  goalTitle,
  strictnessFromSetting,
  type GoalView,
  WireEvent,
  MIN_HOST_PROTOCOL,
  MIN_SERVER_PROTOCOL,
  MIN_SURFACE_PROTOCOL,
} from '../src/index.js';

const options = { strictness: 'review', checkInEvery: null, remindEvery: null } as const;
const prose = (id: string) => ({ id, kind: 'prose', text: 'ship it', items: [] }) as const;
const checklist = (id: string, ...items: string[]) =>
  ({
    id,
    kind: 'checklist',
    text: 'Release',
    items: items.map((text, n) => ({ id: `${id}-${n}`, text })),
  }) as const;

describe('GoalSetInput', () => {
  it('accepts a prose goal and a checklist', () => {
    expect(() =>
      GoalSetInput.parse({ goals: [prose('a'), checklist('b', 'tag', 'publish')], ...options }),
    ).not.toThrow();
  });

  it.each([
    ['no goals', { goals: [], ...options }],
    [
      'a prose goal with items',
      { goals: [{ ...prose('a'), items: [{ id: 'x', text: 'y' }] }], ...options },
    ],
    ['an empty checklist', { goals: [checklist('a')], ...options }],
    ['a repeated goal id', { goals: [prose('a'), prose('a')], ...options }],
    [
      'an item id that is a goal id',
      {
        goals: [prose('a'), checklist('b', 'x')].map((g, n) =>
          n ? { ...g, items: [{ id: 'a', text: 'x' }] } : g,
        ),
        ...options,
      },
    ],
    ['an unknown strictness', { goals: [prose('a')], ...options, strictness: 'lax' }],
  ])('refuses %s', (_name, input) => {
    expect(GoalSetInput.safeParse(input).success).toBe(false);
  });
});

const view = (over: Partial<GoalView> = {}): GoalView => ({
  id: 'g',
  kind: 'prose',
  text: 'ship it',
  title: null,
  items: [],
  outcome: null,
  ...over,
});

describe('goal helpers', () => {
  it('titles a checklist by its text and a prose goal by the judge title, else its text', () => {
    expect(goalTitle(view({ kind: 'checklist', text: 'Release', title: 'ignored' }))).toBe(
      'Release',
    );
    expect(goalTitle(view({ title: 'Ship the app' }))).toBe('Ship the app');
    expect(goalTitle(view())).toBe('ship it');
  });

  it('counts done items', () => {
    const item = (id: string, mark: 'open' | 'done' | 'needs_you') => ({
      id,
      text: id,
      source: 'user' as const,
      mark,
      note: '',
    });
    expect(
      goalCounts({ items: [item('a', 'done'), item('b', 'needs_you'), item('c', 'done')] }),
    ).toEqual({
      done: 2,
      total: 3,
    });
  });

  it('shows a position only for more than one goal, and stops at the last when finished', () => {
    expect(goalPosition({ goals: [view()], current: 0 })).toBeNull();
    expect(goalPosition({ goals: [view(), view({ id: 'h' })], current: 0 })).toBe('1 of 2');
    expect(goalPosition({ goals: [view(), view({ id: 'h' })], current: 2 })).toBe('2 of 2');
  });

  it('maps the account setting to a strictness', () => {
    expect([1, 2, 3].map((n) => strictnessFromSetting(n as 1 | 2 | 3))).toEqual([
      'trust',
      'review',
      'full',
    ]);
  });
});

describe('goals on the wire', () => {
  const goalSet = GoalSetView.parse({
    goals: [
      view({
        title: 'Ship the app',
        items: [{ id: 'i', text: 'tag', source: 'judge', mark: 'done', note: 'ok' }],
      }),
    ],
    ...options,
    current: 0,
    phase: 'needs_you',
    checks: 2,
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

  it('speaks protocol 11 and nothing older', () => {
    expect([MIN_HOST_PROTOCOL, MIN_SERVER_PROTOCOL, MIN_SURFACE_PROTOCOL]).toEqual([11, 11, 11]);
  });
});

describe('goalSetOpen', () => {
  it('is open until met or impossible', () => {
    expect(goalSetOpen(null)).toBe(false);
    expect(goalSetOpen({ phase: 'working' })).toBe(true);
    expect(goalSetOpen({ phase: 'needs_you' })).toBe(true);
    expect(goalSetOpen({ phase: 'met' })).toBe(false);
    expect(goalSetOpen({ phase: 'impossible' })).toBe(false);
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

  it('round-trips on a system message', () => {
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

  it('carries the step of a goal turn on a trigger line', () => {
    const line = { type: 'trigger', source: 'goal', step: 'question', body: 'Is it deployed?' };
    const decoded = WireEvent.parse(message(line));
    expect(decoded.type === 'chat.message' && decoded.line).toEqual(line);
  });
});
