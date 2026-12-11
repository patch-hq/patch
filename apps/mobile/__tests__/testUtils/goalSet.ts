import type { GoalSetView, GoalView } from '@patch/wire';

export function goalView(over: Partial<GoalView> = {}): GoalView {
  return {
    id: 'g1',
    kind: 'prose',
    text: 'Ship it',
    title: null,
    items: [],
    outcome: null,
    ...over,
  };
}

/** A set of one open prose goal, being worked on. */
export function goalSetFixture(over: Partial<GoalSetView> = {}): GoalSetView {
  return {
    goals: [goalView()],
    strictness: 'review',
    checkInEvery: null,
    remindEvery: null,
    current: 0,
    phase: 'working',
    checks: 0,
    startedAt: 0,
    ...over,
  };
}
