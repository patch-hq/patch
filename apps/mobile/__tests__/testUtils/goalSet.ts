import type { GoalSetView, GoalView } from '@patch/wire';

export function goalView(over: Partial<GoalView> = {}): GoalView {
  return {
    id: 'g1',
    title: 'Ship it',
    instructions: '',
    items: [],
    judgeChatId: null,
    complete: false,
    ...over,
  };
}

/** A set of one open goal, being worked on. */
export function goalSetFixture(over: Partial<GoalSetView> = {}): GoalSetView {
  return {
    goals: [goalView()],
    current: 0,
    phase: 'working',
    lastCheck: null,
    startedAt: 0,
    ...over,
  };
}
