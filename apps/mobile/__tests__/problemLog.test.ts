import { beforeEach, describe, expect, it } from 'vitest';
import { store } from '../src/lib/credential';
import {
  MAX_PROBLEMS,
  clearProblems,
  problemsText,
  readProblems,
  recordProblem,
} from '../src/lib/problemLog';

beforeEach(() => clearProblems());

describe('problem log', () => {
  it('keeps problems in order and clears them', () => {
    recordProblem('call', 'no microphone audio', 1000);
    recordProblem('update', 'download interrupted', 2000);
    expect(readProblems().map((p) => p.kind)).toEqual(['call', 'update']);
    expect(problemsText()).toContain('call  no microphone audio');
    clearProblems();
    expect(readProblems()).toEqual([]);
  });

  it('keeps only the last 200', () => {
    for (let i = 0; i < MAX_PROBLEMS + 5; i++) recordProblem('dictation', `failure ${i}`, i);
    const all = readProblems();
    expect(all).toHaveLength(MAX_PROBLEMS);
    expect(all[0]!.detail).toBe('failure 5');
  });

  it('says so when it was unreadable instead of dropping it silently', () => {
    store().set('patch.problemLog.v1', '{broken');
    expect(readProblems()[0]!.detail).toMatch(/unreadable and was reset/);
  });
});
