import { describe, it, expect } from 'vitest';
import { stepRun } from '../runs/runsNav.js';

const runs = [{ key: 'a', chatId: 'ca' }, { key: 'b' }, { key: 'c', chatId: 'cc' }, { key: 'd' }];

describe('stepRun', () => {
  it('steps to the next run that has a chat, skipping ones without', () => {
    expect(stepRun(runs, 'a', 1)?.key).toBe('c');
    expect(stepRun(runs, 'c', -1)?.key).toBe('a');
  });

  it('stays put at either end, and when there is no chat past a run', () => {
    expect(stepRun(runs, 'a', -1)).toBeNull();
    expect(stepRun(runs, 'c', 1)).toBeNull();
  });

  it('can start from a run that has no chat', () => {
    expect(stepRun(runs, 'b', 1)?.key).toBe('c');
    expect(stepRun(runs, 'b', -1)?.key).toBe('a');
  });

  it('does nothing for a run it does not know', () => {
    expect(stepRun(runs, 'zz', 1)).toBeNull();
  });
});
