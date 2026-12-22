import { describe, expect, it } from 'vitest';
import { applyGoalInput } from '../src/chat/goalSet.js';
import { applyVerdict } from '../src/chat/goalVerdict.js';
import { parseVerdict } from '../src/goalVerdictTool.js';

const set = applyGoalInput(
  null,
  {
    goals: [
      {
        id: 'a',
        title: 'A',
        instructions: '',
        items: [
          { id: 'i1', text: 'build' },
          { id: 'i2', text: 'test' },
        ],
      },
      { id: 'b', title: 'B', instructions: '', items: [] },
    ],
  },
  1,
);

describe('applyVerdict', () => {
  it('completes a goal whose items are all marked done, and moves to the next', () => {
    const r = applyVerdict(
      set,
      'a',
      {
        outcome: 'complete',
        items: [
          { id: 'i1', mark: 'done', note: 'ok' },
          { id: 'i2', mark: 'done', note: 'ok' },
        ],
      },
      5,
    );
    expect('error' in r).toBe(false);
    if ('error' in r) return;
    expect(r.set.current).toBe(1);
    expect(r.goal.complete).toBe(true);
  });

  it('ends the set when the last goal completes', () => {
    const last = applyGoalInput(
      null,
      { goals: [{ id: 'b', title: 'B', instructions: '', items: [] }] },
      1,
    );
    const r = applyVerdict(last, 'b', { outcome: 'complete' }, 8);
    expect('set' in r && r.set.endedAt).toBe(8);
  });

  it.each([
    [
      'an item that is not on the goal',
      { outcome: 'not_complete', message: 'm', items: [{ id: 'zz', mark: 'done', note: '' }] },
      'zz',
    ],
    [
      'a completion with items open',
      { outcome: 'complete', items: [{ id: 'i1', mark: 'done', note: '' }] },
      'i2',
    ],
    ['not_complete with no message', { outcome: 'not_complete' }, 'needs a message'],
    ['waiting with a blank message', { outcome: 'waiting', message: '  ' }, 'needs a message'],
  ] as const)('refuses %s', (_name, verdict, text) => {
    const r = applyVerdict(set, 'a', verdict as never, 5);
    expect('error' in r && r.error).toContain(text);
  });

  it('refuses a goal that is not the current one', () => {
    const r = applyVerdict(set, 'b', { outcome: 'complete' }, 5);
    expect('error' in r && r.error).toContain('no longer current');
  });

  it('lists the goal’s own item ids when it refuses a foreign one', () => {
    const r = applyVerdict(
      set,
      'a',
      { outcome: 'not_complete', message: 'm', items: [{ id: 'x', mark: 'done', note: '' }] },
      5,
    );
    expect('error' in r && r.error).toMatch(/i1.*i2/);
  });
});

describe('parseVerdict', () => {
  it('reads a verdict', () => {
    expect(parseVerdict({ outcome: 'waiting', message: 'the build' })).toEqual({
      ok: { outcome: 'waiting', message: 'the build', items: [] },
    });
  });
  it('says what is wrong with one it cannot read', () => {
    expect(parseVerdict({ outcome: 'maybe' })).toHaveProperty('problem');
    expect(parseVerdict('nope')).toHaveProperty('problem');
  });
});
