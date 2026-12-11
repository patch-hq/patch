import { describe, expect, it } from 'vitest';
import { goalSetOpen } from '@patch/wire';
import type { GoalSetInput } from '@patch/wire';
import {
  applyGoalInput,
  beginsGoal,
  goalOpen,
  goalPhase,
  migrateGoalMeta,
  renderGoal,
  settleSet,
  type StoredGoalSet,
} from '../src/chat/goalSet.js';

const input = (...goals: GoalSetInput['goals']): GoalSetInput => ({
  goals,
  strictness: 'review',
  checkInEvery: null,
  remindEvery: null,
});
const prose = (id: string, text: string): GoalSetInput['goals'][number] => ({
  id,
  kind: 'prose',
  text,
  items: [],
});
const checklist = (
  id: string,
  text: string,
  ...items: string[]
): GoalSetInput['goals'][number] => ({
  id,
  kind: 'checklist',
  text,
  items: items.map((t, i) => ({ id: `${id}-i${i}`, text: t })),
});
const withMarks = (
  set: StoredGoalSet,
  marks: Record<string, 'done' | 'needs_you'>,
): StoredGoalSet => ({
  ...set,
  goals: set.goals.map((g) => ({
    ...g,
    items: g.items.map((i) => ({
      ...i,
      mark: marks[i.id] ?? i.mark,
      note: marks[i.id] ? 'ok' : i.note,
    })),
  })),
});

describe('editing a goal set', () => {
  it('keeps the marks of items whose id and text are unchanged', () => {
    const first = applyGoalInput(null, input(checklist('g', 'Ship', 'build', 'test')), 1, 0);
    const marked = withMarks(first, { 'g-i0': 'done' });
    const edited = applyGoalInput(
      marked,
      input(checklist('g', 'Ship', 'build', 'test again')),
      2,
      0,
    );
    expect(edited.goals[0]!.items.map((i) => i.mark)).toEqual(['done', 'open']);
  });

  it('resets a goal whose kind is switched, and a prose goal whose text changes', () => {
    const first = applyGoalInput(null, input(prose('g', 'Ship')), 1, 0);
    const judged: StoredGoalSet = {
      ...first,
      goals: [
        {
          ...first.goals[0]!,
          title: 'Shipping',
          items: [{ id: 'x', text: 'build', source: 'judge', mark: 'done', note: 'ok' }],
        },
      ],
    };
    expect(applyGoalInput(judged, input(prose('g', 'Ship')), 2, 0).goals[0]!.items).toHaveLength(1);
    expect(applyGoalInput(judged, input(prose('g', 'Ship it now')), 2, 0).goals[0]).toMatchObject({
      title: null,
      items: [],
    });
    expect(
      applyGoalInput(judged, input(checklist('g', 'Ship', 'build')), 2, 0).goals[0]!.items,
    ).toEqual([{ id: 'g-i0', text: 'build', source: 'user', mark: 'open', note: '' }]);
  });

  it('starts at the first goal that is not met, and reopens a finished set when a goal is added', () => {
    const done = settleSet(
      {
        ...applyGoalInput(null, input(prose('a', 'A')), 1, 0),
        goals: [
          { ...applyGoalInput(null, input(prose('a', 'A')), 1, 0).goals[0]!, outcome: 'met' },
        ],
      },
      5,
    );
    expect(done).toMatchObject({ current: 1, outcome: 'met', endedAt: 5 });
    const reopened = applyGoalInput(done, input(prose('a', 'A'), prose('b', 'B')), 6, 0);
    expect(reopened).toMatchObject({ current: 1, outcome: null });
    expect(reopened.endedAt).toBeUndefined();
  });

  it('begins a goal only when the current one is new or changed', () => {
    const first = applyGoalInput(null, input(prose('a', 'A'), prose('b', 'B')), 1, 0);
    expect(beginsGoal(null, first)).toBe(true);
    expect(
      beginsGoal(first, applyGoalInput(first, input(prose('a', 'A'), prose('b', 'B2')), 2, 0)),
    ).toBe(false);
    expect(
      beginsGoal(first, applyGoalInput(first, input(prose('a', 'A2'), prose('b', 'B')), 2, 0)),
    ).toBe(true);
  });

  it('keeps a pending question and the stall count through an edit that leaves the current goal alone', () => {
    const first = {
      ...applyGoalInput(null, input(prose('a', 'A')), 1, 0),
      ask: 'why?',
      asks: 1,
      stalled: 2,
    };
    const same = applyGoalInput(first, { ...input(prose('a', 'A')), strictness: 'full' }, 2, 0);
    expect(same).toMatchObject({ ask: 'why?', asks: 1, stalled: 2, strictness: 'full' });
    expect(applyGoalInput(first, input(prose('a', 'A2')), 2, 0)).toMatchObject({
      ask: null,
      stalled: 0,
    });
  });
});

describe('what the agent is told', () => {
  it('renders a checklist goal with its items', () => {
    const set = applyGoalInput(null, input(checklist('g', 'Ship', 'build', 'test')), 1, 0);
    expect(renderGoal(set.goals[0]!)).toBe('Ship\n- build\n- test');
  });
});

describe('open and phase agree', () => {
  it.each([
    ['working', { paused: false, declared: false, awaiting: false }],
    ['paused', { paused: true, declared: false, awaiting: false }],
    ['needs_you', { paused: false, declared: true, awaiting: false }],
    ['waiting', { paused: false, declared: false, awaiting: true }],
  ] as const)('a set being worked on reads %s and is open', (phase, facts) => {
    const set = applyGoalInput(null, input(prose('a', 'A')), 1, 0);
    expect(goalPhase(set, facts)).toBe(phase);
    expect(goalOpen(set)).toBe(true);
    expect(goalSetOpen({ phase: goalPhase(set, facts) })).toBe(true);
  });

  it('a finished set is not open, whatever else is true', () => {
    const open = applyGoalInput(null, input(prose('a', 'A')), 1, 0);
    const finished = settleSet(
      { ...open, goals: [{ ...open.goals[0]!, outcome: 'impossible' }] },
      5,
    );
    expect(goalOpen(finished)).toBe(false);
    expect(goalPhase(finished, { paused: true, declared: true, awaiting: true })).toBe(
      'impossible',
    );
  });
});

describe('meta written before goals were one set', () => {
  const old = { chatId: 'c', updatedAt: 100, goalCheckInEvery: { unit: 'minutes', n: 120 } };

  it('turns goal and goalQueue into prose goals in order, with the check-in off', () => {
    const migrated = migrateGoalMeta({
      ...old,
      goal: 'one',
      goalQueue: ['two', 'three'],
      goalReminderEvery: { unit: 'turns', n: 3 },
    });
    const set = migrated['goalSet'] as StoredGoalSet;
    expect(set.goals.map((g) => g.text)).toEqual(['one', 'two', 'three']);
    expect(set).toMatchObject({
      current: 0,
      outcome: null,
      checkInEvery: null,
      remindEvery: { unit: 'turns', n: 3 },
    });
    expect(Object.keys(migrated)).not.toContain('goal');
    expect(Object.keys(migrated)).not.toContain('goalCheckInEvery');
  });

  it('turns lastGoal into a finished set', () => {
    const migrated = migrateGoalMeta({
      ...old,
      lastGoal: {
        condition: 'done thing',
        startedAt: 10,
        endedAt: 50,
        turns: 2,
        tokens: 0,
        outcome: 'met',
        reason: 'ok',
      },
    });
    expect(migrated['goalSet']).toMatchObject({
      outcome: 'met',
      current: 1,
      endedAt: 50,
      startedAt: 10,
    });
  });

  it('leaves a meta that has no goal alone, and one already migrated', () => {
    expect(migrateGoalMeta({ chatId: 'c' })).toEqual({ chatId: 'c' });
    const set = applyGoalInput(null, input(prose('a', 'A')), 1, 0);
    expect(migrateGoalMeta({ chatId: 'c', goalSet: set })).toEqual({ chatId: 'c', goalSet: set });
  });

  it('migrates the same way every time it is read', () => {
    expect(migrateGoalMeta({ ...old, goal: 'one' })).toEqual(
      migrateGoalMeta({ ...old, goal: 'one' }),
    );
  });
});
