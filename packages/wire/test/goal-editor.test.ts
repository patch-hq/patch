import { describe, expect, it } from 'vitest';
import {
  goalEditorFrom,
  goalEditorInput,
  goalEditorIsBlank,
  goalEditorProblems,
  goalEditorReduce,
  type GoalEditorAction,
  type GoalEditorState,
  type GoalSetView,
} from '../src/index.js';

const start = (): GoalEditorState => goalEditorFrom(null, { id: 'g1' });
const run = (state: GoalEditorState, ...actions: GoalEditorAction[]): GoalEditorState =>
  actions.reduce(goalEditorReduce, state);

describe('goal editor', () => {
  it('starts with one empty goal, prefilled when given a title', () => {
    expect(start().goals).toEqual([{ id: 'g1', title: '', instructions: '', items: [] }]);
    expect(goalEditorFrom(null, { id: 'g1', title: 'Ship it' }).goals[0]!.title).toBe('Ship it');
  });

  it('edits titles, instructions and items', () => {
    const s = run(
      start(),
      { type: 'setTitle', goalId: 'g1', title: 'Release' },
      { type: 'setInstructions', goalId: 'g1', instructions: 'Be strict' },
      { type: 'addItem', goalId: 'g1', id: 'i1' },
      { type: 'setItem', goalId: 'g1', itemId: 'i1', text: 'tag' },
    );
    expect(s.goals[0]).toEqual({
      id: 'g1',
      title: 'Release',
      instructions: 'Be strict',
      items: [{ id: 'i1', text: 'tag' }],
    });
    expect(run(s, { type: 'removeItem', goalId: 'g1', itemId: 'i1' }).goals[0]!.items).toEqual([]);
  });

  it('adds, reorders and removes goals, and never removes the last one', () => {
    const s = run(
      start(),
      { type: 'addGoal', id: 'g2' },
      { type: 'moveGoal', goalId: 'g2', by: -1 },
    );
    expect(s.goals.map((g) => g.id)).toEqual(['g2', 'g1']);
    expect(run(s, { type: 'moveGoal', goalId: 'g2', by: -1 })).toBe(s);
    const one = run(s, { type: 'removeGoal', goalId: 'g2' });
    expect(one.goals.map((g) => g.id)).toEqual(['g1']);
    expect(run(one, { type: 'removeGoal', goalId: 'g1' })).toBe(one);
  });

  it('is blank until something is written or added', () => {
    expect(goalEditorIsBlank(start())).toBe(true);
    expect(goalEditorIsBlank(run(start(), { type: 'setTitle', goalId: 'g1', title: 'x' }))).toBe(
      false,
    );
    expect(goalEditorIsBlank(run(start(), { type: 'addGoal', id: 'g2' }))).toBe(false);
  });

  it('reports what blocks saving, and builds a request with text trimmed and blank items dropped', () => {
    expect(goalEditorProblems(start())).not.toEqual([]);
    const s = run(
      start(),
      { type: 'setTitle', goalId: 'g1', title: '  Release  ' },
      { type: 'addItem', goalId: 'g1', id: 'i1' },
      { type: 'addItem', goalId: 'g1', id: 'i2' },
      { type: 'setItem', goalId: 'g1', itemId: 'i2', text: ' tag ' },
    );
    expect(goalEditorProblems(s)).toEqual([]);
    expect(goalEditorInput(s)).toEqual({
      goals: [{ id: 'g1', title: 'Release', instructions: '', items: [{ id: 'i2', text: 'tag' }] }],
    });
  });

  it('opens a running set with its ids kept and the judge marks left out', () => {
    const set: GoalSetView = {
      goals: [
        {
          id: 'g',
          title: 'Release',
          instructions: 'x',
          items: [{ id: 'i', text: 'tag', mark: 'done', note: 'ok' }],
          judgeChatId: 'j',
          complete: false,
        },
      ],
      current: 0,
      phase: 'working',
      lastCheck: null,
      startedAt: 1,
    };
    expect(goalEditorFrom(set, { id: 'new' }).goals).toEqual([
      { id: 'g', title: 'Release', instructions: 'x', items: [{ id: 'i', text: 'tag' }] },
    ]);
  });
});
