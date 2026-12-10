import { describe, it, expect } from 'vitest';
import { goalEditorFrom, goalEditorReduce } from '@patch/wire';
import { jobGoalsInput, jobGoalsProblems, jobGoalsUntouched } from '../components/goal/jobGoals.js';

const blank = () => goalEditorFrom(null, { id: 'g', strictness: 'review' });

describe('a job’s goals from the inline editor', () => {
  it('an untouched editor is no goals and no problem', () => {
    expect(jobGoalsUntouched(blank())).toBe(true);
    expect(jobGoalsInput(blank())).toBeNull();
    expect(jobGoalsProblems(blank())).toEqual([]);
  });

  it('typed text is the goals the job saves', () => {
    const state = goalEditorReduce(blank(), {
      type: 'setText',
      goalId: 'g',
      text: ' Keep it fresh ',
    });
    expect(jobGoalsInput(state)).toMatchObject({
      goals: [{ id: 'g', kind: 'prose', text: 'Keep it fresh' }],
      strictness: 'review',
    });
    expect(jobGoalsProblems(state)).toEqual([]);
  });

  it('a second goal makes the editor touched, and an empty one is a problem', () => {
    const state = goalEditorReduce(blank(), { type: 'addGoal', id: 'g2' });
    expect(jobGoalsUntouched(state)).toBe(false);
    expect(jobGoalsProblems(state)).toEqual(['Goal 1 has no text', 'Goal 2 has no text']);
  });

  it('a checklist with no items is a problem', () => {
    let state = goalEditorReduce(blank(), { type: 'setText', goalId: 'g', text: 'Release' });
    state = goalEditorReduce(state, { type: 'setKind', goalId: 'g', kind: 'checklist' });
    expect(jobGoalsProblems(state)).toEqual(['Goal 1 has no items']);
  });
});
