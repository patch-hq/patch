import { describe, expect, it } from 'vitest';
import {
  applyEdit,
  canSwap,
  NO_EDIT,
  planSave,
  removeStep,
  setCondition,
  swapWithNext,
} from '../sequence/edit.js';
import { follows, makeJob } from '@patch/client/testing';
import { buildSequences } from '../model/sequences.js';

const chain = () => [
  makeJob({ id: 'h' }),
  follows('a', 'h', { createdAt: 2 }),
  follows('b', 'a', { createdAt: 3 }),
  follows('c', 'b', { createdAt: 4 }),
];
const stepsOf = (jobs: ReturnType<typeof chain>) => buildSequences(jobs).sequences[0]!.steps;
const order = (jobs: ReturnType<typeof chain>) => stepsOf(jobs).map((s) => s.job.id);

describe('swapWithNext', () => {
  it('trades two steps and keeps the rest of the chain behind them', () => {
    const jobs = chain();
    const edit = swapWithNext(NO_EDIT, stepsOf(jobs), 0);
    expect(order(applyEdit(jobs, edit))).toEqual(['b', 'a', 'c']);
  });

  it('leaves the conditions in their positions', () => {
    const jobs = chain();
    jobs[2] = follows('b', 'a', {
      createdAt: 3,
      trigger: { type: 'follows', jobId: 'a', on: 'any' },
    });
    const steps = stepsOf(jobs);
    const after = stepsOf(applyEdit(jobs, swapWithNext(NO_EDIT, steps, 0)) as typeof jobs);
    expect(after.map((s) => [s.job.id, s.on])).toEqual([
      ['b', 'success'],
      ['a', 'any'],
      ['c', 'success'],
    ]);
  });

  it('refuses inside a branch', () => {
    const jobs = [...chain(), follows('d', 'a', { createdAt: 5 })];
    expect(canSwap(stepsOf(jobs), 0)).toBe(false);
    expect(() => swapWithNext(NO_EDIT, stepsOf(jobs), 0)).toThrow();
  });
});

describe('removeStep', () => {
  it('deletes the step and points what followed it at what it followed', () => {
    const jobs = chain();
    const steps = stepsOf(jobs);
    const edit = removeStep(NO_EDIT, steps, steps[1]!);
    expect(edit.removed).toEqual(['b']);
    expect(order(applyEdit(jobs, edit))).toEqual(['a', 'c']);
  });
});

describe('planSave', () => {
  it('writes only the jobs whose trigger changed, head outwards, then deletes', () => {
    const jobs = chain();
    const steps0 = stepsOf(jobs);
    const edit = removeStep(NO_EDIT, steps0, steps0[1]!);
    const steps = stepsOf(applyEdit(jobs, edit) as typeof jobs);
    const plan = planSave(jobs, steps, edit);
    expect(plan.patches.map((p) => p.job.id)).toEqual(['c']);
    expect(plan.patches[0]?.trigger).toEqual({ type: 'follows', jobId: 'a', on: 'success' });
    expect(plan.deletes.map((j) => j.id)).toEqual(['b']);
  });

  it('is empty once an edit is undone', () => {
    const jobs = chain();
    const steps = stepsOf(jobs);
    const edit = setCondition(setCondition(NO_EDIT, steps[0]!, 'any'), steps[0]!, 'success');
    expect(planSave(jobs, stepsOf(applyEdit(jobs, edit) as typeof jobs), edit)).toEqual({
      patches: [],
      deletes: [],
    });
  });

  it('orders a reorder head outwards', () => {
    const jobs = chain();
    const edit = swapWithNext(NO_EDIT, stepsOf(jobs), 0);
    const plan = planSave(jobs, stepsOf(applyEdit(jobs, edit) as typeof jobs), edit);
    expect(plan.patches.map((p) => p.job.id)).toEqual(['b', 'a', 'c']);
  });
});
