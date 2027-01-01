import { describe, it, expect } from 'vitest';
import type { GoalPhase, GoalSetView } from '../src/goals.js';
import { inFlightParts, pendingWork } from '../src/chat-in-flight.js';

const idle = {
  pendingWake: null,
  goalSet: null,
  backgroundTasks: 0,
  runningAgents: 0,
  chatStatus: undefined,
};

const goalSetWith = (phase: GoalPhase): GoalSetView => ({
  goals: [
    { id: 'g1', title: 'ship it', instructions: '', items: [], judgeChatId: null, complete: false },
  ],
  current: 0,
  phase,
  lastCheck: null,
  startedAt: 1,
});

describe('pendingWork', () => {
  it('reports nothing for a chat with nothing in flight', () => {
    const p = pendingWork(idle);
    expect(p).toEqual({ wake: null, goal: null, watches: 0, agents: 0 });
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

  it('reads counts a row does not carry as unknown', () => {
    const p = pendingWork({ pendingWake: null, goalSet: null });
    expect(p.watches).toBeNull();
    expect(p.agents).toBeNull();
  });

  it('counts what the chat is subscribed to as watches, whatever its host reports', () => {
    expect(pendingWork({ ...idle, backgroundTasks: 1, subscriptions: 2 }).watches).toBe(3);
    expect(pendingWork({ ...idle, backgroundTasks: null, subscriptions: 1 }).watches).toBe(1);
    expect(pendingWork({ ...idle, backgroundTasks: null, subscriptions: 0 }).watches).toBeNull();
  });

  it('names the open goal and its phase', () => {
    const goalSet = goalSetWith('waiting');
    const p = pendingWork({ ...idle, goalSet });
    expect(p.goal).toEqual({ title: 'ship it', phase: 'waiting' });
  });

  it('ignores a finished goal set', () => {
    expect(pendingWork({ ...idle, goalSet: goalSetWith('complete') }).goal).toBeNull();
  });
});

describe('inFlightParts', () => {
  const none = { wake: null, goal: null, watches: 0, agents: 0 };
  const at = new Date(2026, 11, 13, 10, 0).getTime();

  it('is empty when nothing is in flight', () => {
    expect(inFlightParts(none, at)).toEqual([]);
  });

  it('says a one-shot wake by its time and a loop by its interval', () => {
    const fireAt = new Date(2026, 11, 13, 14, 30).getTime();
    expect(inFlightParts({ ...none, wake: { message: 'm', fireAt } }, at)).toEqual([
      { kind: 'wake', text: 'Wake 14:30' },
    ]);
    expect(inFlightParts({ ...none, wake: { message: 'm', fireAt, every: 600_000 } }, at)).toEqual([
      { kind: 'wake', text: 'Wake every 10m' },
    ]);
    expect(
      inFlightParts({ ...none, wake: { message: 'm', fireAt, every: 5_400_000 } }, at)[0]!.text,
    ).toBe('Wake every 1h 30m');
  });

  it('counts watches and agents, singular and plural, and skips zero and unknown', () => {
    expect(inFlightParts({ ...none, watches: 1, agents: 2 }, at).map((p) => p.text)).toEqual([
      '1 watch',
      '2 agents',
    ]);
    expect(inFlightParts({ ...none, watches: null, agents: null }, at)).toEqual([]);
  });

  it('names the open goal last', () => {
    const goal = { title: 'ship it', phase: 'working' as GoalPhase };
    expect(inFlightParts({ ...none, goal, agents: 1 }, at).map((p) => p.kind)).toEqual([
      'agents',
      'goal',
    ]);
  });
});
