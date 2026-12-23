import { describe, expect, it } from 'vitest';
import {
  applyGoalInput,
  beginsGoal,
  goalPhase,
  goalSetView,
  migrateGoalSet,
  renderGoal,
  settleSet,
  StoredGoalSet,
} from '../src/chat/goalSet.js';

const goal = (id: string, title = id, ...items: string[]) => ({
  id,
  title,
  instructions: '',
  items: items.map((text, n) => ({ id: `${id}-${n}`, text })),
});
const input = (...goals: ReturnType<typeof goal>[]) => ({ goals });
const mark = (set: StoredGoalSet, goalId: string): StoredGoalSet =>
  settleSet(
    { ...set, goals: set.goals.map((g) => (g.id === goalId ? { ...g, complete: true } : g)) },
    9,
  );

describe('editing a goal set', () => {
  it('starts at the first goal and carries nothing over from no set', () => {
    const set = applyGoalInput(null, input(goal('a'), goal('b')), 1);
    expect(set).toMatchObject({ current: 0, startedAt: 1, check: null, checkedTurnId: null });
    expect(set.endedAt).toBeUndefined();
  });

  it('keeps the marks of items whose id and text are unchanged, and resets the rest', () => {
    const first = applyGoalInput(null, input(goal('a', 'A', 'build', 'test')), 1);
    const marked: StoredGoalSet = {
      ...first,
      goals: [
        {
          ...first.goals[0]!,
          items: first.goals[0]!.items.map((i) => ({ ...i, mark: 'done' as const, note: 'ok' })),
        },
      ],
    };
    const edited = applyGoalInput(marked, input(goal('a', 'A', 'build', 'test again')), 2);
    expect(edited.goals[0]!.items.map((i) => i.mark)).toEqual(['done', 'open']);
  });

  it('starts at the first goal not complete, and reopens a finished set when a goal is added', () => {
    const two = applyGoalInput(null, input(goal('a'), goal('b')), 1);
    const done = mark(mark(two, 'a'), 'b');
    expect(done.endedAt).toBe(9);
    const again = applyGoalInput(done, input(goal('a'), goal('b'), goal('c')), 10);
    expect(again.current).toBe(2);
    expect(again.endedAt).toBeUndefined();
  });

  it('begins a goal only when the current one is new or changed', () => {
    const prev = applyGoalInput(null, input(goal('a', 'A'), goal('b')), 1);
    expect(beginsGoal(null, prev)).toBe(true);
    expect(
      beginsGoal(prev, applyGoalInput(prev, input(goal('a', 'A'), goal('b'), goal('c')), 2)),
    ).toBe(false);
    expect(beginsGoal(prev, applyGoalInput(prev, input(goal('a', 'Changed'), goal('b')), 2))).toBe(
      true,
    );
  });

  it('keeps the check state through an edit that leaves the current goal alone', () => {
    const prev: StoredGoalSet = {
      ...applyGoalInput(null, input(goal('a', 'A')), 1),
      checkedTurnId: 't1',
      lastCheck: { at: 5, result: 'waiting', message: 'x' },
    };
    const edited = applyGoalInput(prev, input(goal('a', 'A'), goal('b')), 2);
    expect(edited).toMatchObject({ checkedTurnId: 't1', lastCheck: { result: 'waiting' } });
  });
});

describe('what the agent is told', () => {
  it('renders a goal with its items', () => {
    expect(renderGoal({ title: 'Ship', items: [] })).toBe('Ship');
    expect(
      renderGoal({
        title: 'Ship',
        items: [
          { id: '1', text: 'build', mark: 'open', note: '' },
          { id: '2', text: 'test', mark: 'open', note: '' },
        ],
      }),
    ).toBe('Ship\n- build\n- test');
  });
});

describe('the phase a surface shows', () => {
  const open = applyGoalInput(null, input(goal('a')), 1);
  it('is working while the chat is busy, a check runs, or nothing was found', () => {
    expect(goalPhase(open, false)).toBe('working');
    expect(goalPhase({ ...open, check: { turnId: 't', startedAt: 1 } }, true)).toBe('working');
    expect(goalPhase(open, true)).toBe('working');
  });
  it('shows what the last check found once the chat is at rest', () => {
    expect(goalPhase({ ...open, lastCheck: { at: 1, result: 'waiting' } }, true)).toBe('waiting');
    expect(goalPhase({ ...open, lastCheck: { at: 1, result: 'failed' } }, true)).toBe(
      'check_failed',
    );
    expect(goalPhase({ ...open, lastCheck: { at: 1, result: 'not_complete' } }, true)).toBe(
      'working',
    );
  });
  it('is complete once every goal is, and the view carries no check bookkeeping', () => {
    const done = mark(open, 'a');
    expect(goalPhase(done, true)).toBe('complete');
    expect(goalSetView(done, 'complete')).not.toHaveProperty('checkedTurnId');
  });
});

describe('a set kept before goals were titles', () => {
  const old = (over: Record<string, unknown> = {}) => ({
    name: 'chat',
    goalSet: {
      goals: [
        { id: 'a', kind: 'prose', text: 'raw', title: 'Ship it', items: [], outcome: 'met' },
        {
          id: 'b',
          kind: 'checklist',
          text: 'Release',
          title: null,
          items: [
            { id: 'i', text: 'tag', source: 'user', mark: 'needs_you', note: 'n' },
            { id: 'j', text: 'push', source: 'judge', mark: 'done', note: '' },
          ],
          outcome: null,
        },
      ],
      strictness: 'review',
      checkInEvery: null,
      remindEvery: null,
      current: 1,
      phase: 'working',
      checks: 4,
      startedAt: 7,
      ...over,
    },
  });

  it('becomes titles, open marks and no check history', () => {
    const migrated = migrateGoalSet(old()) as { goalSet: StoredGoalSet };
    expect(migrated.goalSet.goals.map((g) => [g.title, g.complete])).toEqual([
      ['Ship it', true],
      ['Release', false],
    ]);
    expect(migrated.goalSet.goals[1]!.items.map((i) => i.mark)).toEqual(['open', 'done']);
    expect(migrated.goalSet).toMatchObject({ check: null, checkedTurnId: null, lastCheck: null });
    expect(migrated.goalSet).not.toHaveProperty('strictness');
  });

  it('drops a set with an impossible goal, and the pre-set goal keys', () => {
    const impossible = old();
    (impossible.goalSet.goals[0] as { outcome: string }).outcome = 'impossible';
    expect(migrateGoalSet({ ...impossible, goal: 'x', goalQueue: [] })).toEqual({ name: 'chat' });
  });

  it('leaves a set already in the new shape alone', () => {
    const fresh = { goalSet: applyGoalInput(null, input(goal('a')), 1) };
    expect(migrateGoalSet(fresh)).toEqual(fresh);
  });

  it('drops the card id a judge-posted ask left on a saved set, which the schema no longer holds', () => {
    const saved = { goalSet: { ...applyGoalInput(null, input(goal('a')), 1), askId: 'card-1' } };
    expect(StoredGoalSet.safeParse(saved.goalSet).success).toBe(false);
    const migrated = migrateGoalSet(saved) as { goalSet: StoredGoalSet };
    expect(StoredGoalSet.parse(migrated.goalSet)).toEqual(
      applyGoalInput(null, input(goal('a')), 1),
    );
  });
});
