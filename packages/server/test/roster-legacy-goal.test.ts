import { describe, expect, it, vi } from 'vitest';
import { ChatInFlight, goalSetOpen, type GoalSetView } from '@patch/wire';
import { withReadableGoalSet } from '../src/roster-ops.js';
import { pendingWork } from '../src/pending-work.js';

const base = { chatId: 'c1', pendingWake: null, backgroundTasks: null, runningAgents: null };

// A set written before protocol 18: a prose goal the judge never titled, with a judge-written item.
const legacy = (phase: string) => ({
  goals: [
    {
      id: 'g1',
      kind: 'prose',
      text: 'Ship it',
      title: null,
      items: [{ id: 'i1', text: 'Tests pass', source: 'judge', mark: 'needs_you', note: '' }],
      outcome: phase === 'met' ? 'met' : null,
    },
  ],
  strictness: 'review',
  checkInEvery: null,
  remindEvery: null,
  current: 0,
  phase,
  checks: 3,
  startedAt: 1,
});

const current = {
  goals: [
    { id: 'g1', title: 'Ship it', instructions: '', items: [], judgeChatId: null, complete: false },
  ],
  current: 0,
  phase: 'working',
  lastCheck: null,
  startedAt: 1,
};

const read = (goalSet: unknown) =>
  withReadableGoalSet({ ...base, goalSet }) as typeof base & {
    goalSet: GoalSetView | null;
  };

describe('a stored row with a goal set in the pre-18 shape', () => {
  it.each([
    ['met', 'complete', false],
    ['impossible', 'complete', false],
    ['needs_you', 'working', true],
    ['paused', 'working', true],
    ['waiting', 'waiting', true],
    ['working', 'working', true],
  ])('%s reads as %s, open: %s, and its in-flight goal decodes', (old, phase, open) => {
    const row = read(legacy(old));
    expect(row.goalSet?.phase).toBe(phase);
    expect(row.goalSet?.goals[0]).toMatchObject({
      title: 'Ship it',
      items: [{ id: 'i1', text: 'Tests pass', mark: 'open', note: '' }],
    });
    expect(goalSetOpen(row.goalSet)).toBe(open);
    expect(ChatInFlight.safeParse(pendingWork(row as never)).success).toBe(true);
  });

  it('keeps a set in the current shape', () => {
    const row = read(current);
    expect(row.goalSet).toEqual(current);
    expect(pendingWork(row as never).goal).toEqual({ title: 'Ship it', phase: 'working' });
  });

  it('drops a set in no known shape, and says so', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const row = read({ nonsense: true });
    expect(row.goalSet).toBeNull();
    expect(err).toHaveBeenCalledWith(expect.stringContaining('c1'));
    err.mockRestore();
  });
});

describe('goalSetOpen', () => {
  it('counts only working, waiting and check_failed as open', () => {
    for (const phase of ['working', 'waiting', 'check_failed'])
      expect(goalSetOpen({ phase } as never)).toBe(true);
    for (const phase of ['complete', 'met', 'impossible'])
      expect(goalSetOpen({ phase } as never)).toBe(false);
  });
});
