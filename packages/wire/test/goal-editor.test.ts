import { describe, expect, it } from 'vitest';
import {
  goalCadenceWithUnit,
  goalEditorFrom,
  goalEditorInput,
  goalEditorIsAdvanced,
  goalEditorIsBlank,
  goalEditorProblems,
  goalEditorReduce,
  type GoalEditorAction,
  type GoalEditorState,
  type GoalSetView,
} from '../src/index.js';

const fresh = (text = '') => goalEditorFrom(null, { id: 'g1', strictness: 'review', text });
const run = (state: GoalEditorState, ...actions: GoalEditorAction[]) =>
  actions.reduce(goalEditorReduce, state);

describe('goal editor', () => {
  it('starts with one prose goal, prefilled, and off options', () => {
    expect(fresh('ship it')).toEqual({
      goals: [{ id: 'g1', kind: 'prose', text: 'ship it', items: [] }],
      strictness: 'review',
      checkInEvery: null,
      remindEvery: null,
    });
  });

  it('is simple until a second goal or a checklist appears', () => {
    expect(goalEditorIsAdvanced(fresh())).toBe(false);
    expect(goalEditorIsAdvanced(run(fresh(), { type: 'addGoal', id: 'g2' }))).toBe(true);
    expect(
      goalEditorIsAdvanced(run(fresh(), { type: 'setKind', goalId: 'g1', kind: 'checklist' })),
    ).toBe(true);
  });

  it('edits and reorders goals, and never removes the last one', () => {
    let s = run(
      fresh('a'),
      { type: 'addGoal', id: 'g2' },
      { type: 'setText', goalId: 'g2', text: 'b' },
    );
    s = run(s, { type: 'moveGoal', goalId: 'g2', by: -1 });
    expect(s.goals.map((g) => g.text)).toEqual(['b', 'a']);
    expect(run(s, { type: 'moveGoal', goalId: 'g2', by: -1 })).toBe(s);
    s = run(s, { type: 'removeGoal', goalId: 'g2' }, { type: 'removeGoal', goalId: 'g1' });
    expect(s.goals.map((g) => g.id)).toEqual(['g1']);
  });

  it('adds, edits and removes checklist items, and clears them on switching kind', () => {
    let s = run(
      fresh('Release'),
      { type: 'setKind', goalId: 'g1', kind: 'checklist' },
      { type: 'addItem', goalId: 'g1', id: 'i1' },
      { type: 'setItem', goalId: 'g1', itemId: 'i1', text: 'tag' },
      { type: 'addItem', goalId: 'g1', id: 'i2' },
      { type: 'removeItem', goalId: 'g1', itemId: 'i2' },
    );
    expect(s.goals[0]!.items).toEqual([{ id: 'i1', text: 'tag' }]);
    expect(run(s, { type: 'setKind', goalId: 'g1', kind: 'checklist' })).toEqual(s);
    s = run(s, { type: 'setKind', goalId: 'g1', kind: 'prose' });
    expect(s.goals[0]!.items).toEqual([]);
  });

  it('sets the options', () => {
    const every = { unit: 'minutes', n: 30 } as const;
    const s = run(
      fresh(),
      { type: 'setStrictness', strictness: 'full' },
      { type: 'setCheckIn', every },
      { type: 'setRemind', every },
    );
    expect([s.strictness, s.checkInEvery, s.remindEvery]).toEqual(['full', every, every]);
  });

  it('reports what blocks saving', () => {
    expect(goalEditorProblems(fresh())).toEqual(['Goal 1 has no text']);
    const s = run(
      fresh('Release'),
      { type: 'setKind', goalId: 'g1', kind: 'checklist' },
      { type: 'addItem', goalId: 'g1', id: 'i' },
    );
    expect(goalEditorProblems(s)).toEqual(['Goal 1 has no items']);
    expect(goalEditorProblems(fresh('ship it'))).toEqual([]);
  });

  it('builds a request with text trimmed and blank items dropped', () => {
    const s = run(
      fresh('  Release '),
      { type: 'setKind', goalId: 'g1', kind: 'checklist' },
      { type: 'addItem', goalId: 'g1', id: 'i1' },
      { type: 'setItem', goalId: 'g1', itemId: 'i1', text: ' tag ' },
      { type: 'addItem', goalId: 'g1', id: 'i2' },
    );
    expect(goalEditorInput(s).goals[0]).toEqual({
      id: 'g1',
      kind: 'checklist',
      text: 'Release',
      items: [{ id: 'i1', text: 'tag' }],
    });
  });

  it('opens a running set with its ids kept and the judge items left out', () => {
    const set: GoalSetView = {
      goals: [
        {
          id: 'p',
          kind: 'prose',
          text: 'ship',
          title: 'Ship it',
          items: [{ id: 'j', text: 'built', source: 'judge', mark: 'done', note: '' }],
          outcome: null,
        },
        {
          id: 'c',
          kind: 'checklist',
          text: 'Release',
          title: null,
          items: [{ id: 'u', text: 'tag', source: 'user', mark: 'open', note: '' }],
          outcome: null,
        },
      ],
      strictness: 'full',
      checkInEvery: null,
      remindEvery: null,
      current: 0,
      phase: 'working',
      checks: 1,
      startedAt: 1,
    };
    const s = goalEditorFrom(set, { id: 'new', strictness: 'trust' });
    expect(s.goals.map((g) => [g.id, g.items.map((i) => i.id)])).toEqual([
      ['p', []],
      ['c', ['u']],
    ]);
    expect(s.strictness).toBe('full');
  });
});

describe('goalEditorIsBlank', () => {
  const blank = () => goalEditorFrom(null, { id: 'g', strictness: 'review' });

  it('is true until something is written or added', () => {
    expect(goalEditorIsBlank(blank())).toBe(true);
    expect(
      goalEditorIsBlank(goalEditorReduce(blank(), { type: 'setText', goalId: 'g', text: ' ' })),
    ).toBe(true);
    expect(
      goalEditorIsBlank(goalEditorReduce(blank(), { type: 'setText', goalId: 'g', text: 'x' })),
    ).toBe(false);
    expect(goalEditorIsBlank(goalEditorReduce(blank(), { type: 'addGoal', id: 'h' }))).toBe(false);
    expect(
      goalEditorIsBlank(
        goalEditorReduce(blank(), { type: 'setKind', goalId: 'g', kind: 'checklist' }),
      ),
    ).toBe(false);
  });
});

describe('goalCadenceWithUnit', () => {
  it('starts at 5, keeps a count already chosen, and clears on off', () => {
    expect(goalCadenceWithUnit(null, 'turns')).toEqual({ unit: 'turns', n: 5 });
    expect(goalCadenceWithUnit({ unit: 'turns', n: 9 }, 'minutes')).toEqual({
      unit: 'minutes',
      n: 9,
    });
    expect(goalCadenceWithUnit({ unit: 'turns', n: 9 }, 'off')).toBeNull();
  });
});
