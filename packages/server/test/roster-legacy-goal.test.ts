import { describe, expect, it, vi } from 'vitest';
import { ChatInFlight } from '@patch/wire';
import { withReadableGoalSet } from '../src/roster-ops.js';
import { pendingWork } from '../src/pending-work.js';

const base = { chatId: 'c1', pendingWake: null, backgroundTasks: null, runningAgents: null };

// A row written before protocol 18: a prose goal (no title) the old judge ruled met.
const legacy = {
  goals: [
    { id: 'g1', text: 'Ship it', title: null, items: [], kind: 'prose', strictness: 'review' },
  ],
  current: 0,
  phase: 'met',
  startedAt: 1,
};

const current = {
  goals: [
    { id: 'g1', title: 'Ship it', instructions: '', items: [], judgeChatId: null, complete: false },
  ],
  current: 0,
  phase: 'working',
  lastCheck: null,
  startedAt: 1,
};

describe('a stored row with a goal set in an old shape', () => {
  it('reads with no goal set, says so, and its in-flight goal decodes', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const row = withReadableGoalSet({ ...base, goalSet: legacy });
    expect(row['goalSet']).toBeNull();
    expect(err).toHaveBeenCalledWith(expect.stringContaining('c1'));
    expect(ChatInFlight.safeParse(pendingWork(row as never)).success).toBe(true);
    err.mockRestore();
  });

  it('keeps a goal set in the current shape', () => {
    const row = withReadableGoalSet({ ...base, goalSet: current });
    expect(row['goalSet']).toEqual(current);
    const inFlight = pendingWork(row as never);
    expect(inFlight.goal).toEqual({ title: 'Ship it', phase: 'working' });
    expect(ChatInFlight.safeParse(inFlight).success).toBe(true);
  });
});
