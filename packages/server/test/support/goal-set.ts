import type { GoalPhase, GoalSetView } from '@patch/wire';

export function goalSet(phase: GoalPhase = 'working'): GoalSetView {
  return {
    goals: [
      {
        id: 'g1',
        kind: 'prose',
        text: 'Ship it',
        title: null,
        items: [],
        outcome: phase === 'met' || phase === 'impossible' ? phase : null,
      },
    ],
    strictness: 'review',
    checkInEvery: null,
    remindEvery: null,
    current: 0,
    phase,
    checks: 0,
    startedAt: 0,
  };
}
