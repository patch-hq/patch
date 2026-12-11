import { describe, it, expect } from 'vitest';
import type { GoalPhase, GoalSetView } from '@patch/wire';
import { describePending, pendingWork } from '../src/pending-work.js';

const idle = {
  pendingWake: null,
  goalSet: null,
  backgroundTasks: 0,
  runningAgents: 0,
};

const goalSetWith = (phase: GoalPhase): GoalSetView => ({
  goals: [{ id: 'g1', kind: 'prose', text: 'ship it', title: null, items: [], outcome: null }],
  strictness: 'trust',
  checkInEvery: null,
  remindEvery: null,
  current: 0,
  phase,
  checks: 0,
  startedAt: 1,
});

describe('pendingWork', () => {
  it('reports nothing for a chat with nothing in flight', () => {
    const p = pendingWork(idle);
    expect(p).toEqual({ wake: null, goal: null, watches: 0, agents: 0 });
    expect(describePending(p)).toEqual([]);
  });

  it('separates watches from sub-agents', () => {
    const p = pendingWork({ ...idle, backgroundTasks: 3, runningAgents: 1 });
    expect(p.watches).toBe(2);
    expect(p.agents).toBe(1);
  });

  it('keeps unreported background counts unknown rather than zero', () => {
    const p = pendingWork({ ...idle, backgroundTasks: null, runningAgents: null });
    expect(p.watches).toBeNull();
    expect(p.agents).toBeNull();
  });

  it('names the open goal and its phase', () => {
    const goalSet = goalSetWith('waiting');
    const p = pendingWork({ ...idle, goalSet });
    expect(p.goal).toEqual({ title: 'ship it', phase: 'waiting' });
    expect(describePending(p)).toEqual(['an open goal (waiting): ship it']);
  });

  it('ignores a finished goal set', () => {
    expect(pendingWork({ ...idle, goalSet: goalSetWith('met') }).goal).toBeNull();
  });

  it('describes a wake and a loop', () => {
    const once = pendingWork({ ...idle, pendingWake: { message: 'm', fireAt: 0 } });
    expect(describePending(once)[0]).toMatch(/^a wake due at /);
    const loop = pendingWork({ ...idle, pendingWake: { message: 'm', fireAt: 0, every: 60000 } });
    expect(describePending(loop)).toEqual(['a recurring wake (every 60s)']);
  });
});
