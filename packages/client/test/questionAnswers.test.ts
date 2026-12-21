import { describe, expect, it } from 'vitest';
import type { AskQuestion } from '@patch/wire';
import {
  NO_PICKS,
  answersOf,
  picksFromAnswers,
  toggleOther,
  togglePick,
  typeOther,
} from '../src/index.js';

const single = {
  question: 'Which?',
  multiSelect: false,
  options: [{ label: 'A' }, { label: 'B' }],
};
const multi = {
  question: 'Which all?',
  multiSelect: true,
  options: [{ label: 'A' }, { label: 'B' }],
};
const questions = [single, multi] as unknown as AskQuestion[];

describe('question answers', () => {
  it('a single-select question has one answer: picking puts Other away, and Other puts the pick away', () => {
    let p = toggleOther(NO_PICKS, single.question, false);
    p = togglePick(p, single.question, 'A', false);
    expect(p.otherOn[single.question]).toBe(false);
    p = toggleOther(p, single.question, false);
    expect(p.picked[single.question]).toEqual([]);
    expect(p.otherOn[single.question]).toBe(true);
  });

  it('Other with no comment answers with its own label on a single-select, and not at all on a multi-select', () => {
    expect(
      answersOf([single as unknown as AskQuestion], toggleOther(NO_PICKS, single.question, false)),
    ).toEqual({
      'Which?': 'Other',
    });
    expect(
      answersOf([multi as unknown as AskQuestion], toggleOther(NO_PICKS, multi.question, true)),
    ).toEqual({});
  });

  it('a multi-select answer joins the picks and the comment', () => {
    let p = togglePick(NO_PICKS, multi.question, 'A', true);
    p = togglePick(p, multi.question, 'B', true);
    p = toggleOther(p, multi.question, true);
    p = typeOther(p, multi.question, 'and more');
    expect(answersOf([multi as unknown as AskQuestion], p)['Which all?']).toBe('A, B, and more');
  });

  it('a partial answer carries only the questions answered', () => {
    const p = togglePick(NO_PICKS, multi.question, 'B', true);
    expect(answersOf(questions, p)).toEqual({ 'Which all?': 'B' });
    expect(answersOf(questions, NO_PICKS)).toEqual({});
  });

  it('a resolved card reads its picks back from the recorded answers', () => {
    const p = picksFromAnswers({ 'Which?': 'B' }, questions);
    expect(p.picked['Which?']).toEqual(['B']);
    expect(answersOf([single as unknown as AskQuestion], p)).toEqual({ 'Which?': 'B' });
  });

  it('a pick can be taken back, and a recorded free-text answer comes back as Other with its comment', () => {
    const on = togglePick(NO_PICKS, multi.question, 'A', true);
    expect(togglePick(on, multi.question, 'A', true).picked[multi.question]).toEqual([]);
    const p = picksFromAnswers({ 'Which all?': 'A, my own words' }, questions);
    expect(p.picked['Which all?']).toEqual(['A']);
    expect(p.otherOn['Which all?']).toBe(true);
    expect(p.otherText['Which all?']).toBe('my own words');
  });
});
