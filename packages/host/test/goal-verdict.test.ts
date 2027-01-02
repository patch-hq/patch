import { describe, expect, it } from 'vitest';
import { applyGoalInput, type StoredGoalSet } from '../src/chat/goalSet.js';
import { applyVerdict } from '../src/chat/goalVerdict.js';
import { parseVerdict, verdictTool } from '../src/goalVerdictTool.js';
import { PromptStore } from '../src/promptStore.js';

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
    expect(r.set.goals[0]!.complete).toBe(true);
  });

  it('ends the set when the last goal completes', () => {
    const last = applyGoalInput(
      null,
      { goals: [{ id: 'b', title: 'B', instructions: '', items: [] }] },
      1,
    );
    const r = applyVerdict(last, { outcome: 'complete' }, 8);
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
    const r = applyVerdict(set, verdict as never, 5);
    expect('error' in r && r.error).toContain(text);
  });

  describe('over several steps', () => {
    const said: StoredGoalSet = {
      ...set,
      current: 1,
      goals: set.goals.map((g, i) => (i === 0 ? { ...g, items: [], said: true as const } : g)),
    };
    const ids = (r: ReturnType<typeof applyVerdict>) =>
      'set' in r ? r.set.goals.filter((g) => g.complete).map((g) => g.id) : r.error;

    it('completes all of them at once', () => {
      const r = applyVerdict(said, { outcome: 'complete' }, 5);
      expect(ids(r)).toEqual(['a', 'b']);
      expect('set' in r && r.set.endedAt).toBe(5);
    });

    it('completes the ones marked done and goes back to the first that is not', () => {
      const items = [{ id: 'b', mark: 'done' as const, note: 'ok' }];
      const r = applyVerdict(said, { outcome: 'not_complete', message: 'A is missing', items }, 5);
      expect(ids(r)).toEqual(['b']);
      expect('set' in r && r.set.current).toBe(0);
      expect('set' in r && r.set.goals[0]).not.toHaveProperty('said');
    });

    it('refuses a completion that marks a step open', () => {
      const items = [{ id: 'b', mark: 'open' as const, note: 'no' }];
      expect(ids(applyVerdict(said, { outcome: 'complete', items }, 5))).toContain('b');
    });
  });

  it('lists the goal’s own item ids when it refuses a foreign one', () => {
    const r = applyVerdict(
      set,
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

describe('the verdict tool with saved prompt edits from before the judge stopped asking', () => {
  const toolWith = (edits: Record<string, string>) =>
    verdictTool(
      () => ({ ok: true, text: 'ok' }),
      new PromptStore({
        overrides: () =>
          Object.fromEntries(
            Object.entries(edits).map(([id, text]) => [id, { text, baseHash: '', editedAt: 0 }]),
          ),
      }),
    );

  it('ignores an edit of a prompt that no longer exists', () => {
    const tool = toolWith({ 'goal.verdict.needs-you': 'x', 'goal.verdict.asks': 'y' });
    const props = tool.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(props['outcome']!.enum).toEqual(['complete', 'not_complete', 'waiting']);
    expect(props).not.toHaveProperty('asks');
  });

  it('stops loudly, naming the prompt, for an edit of the item mark that still names {blocked}', () => {
    expect(() =>
      toolWith({ 'goal.verdict.item-mark': '"done": {met}\n"needs_you": {blocked}' }),
    ).toThrow('goal.verdict.item-mark: the edited text is not valid: {blocked} is not a slot');
  });
});
