import type { GoalPhase, GoalSetView } from '@patch/wire';

export function goalSet(phase: GoalPhase = 'working'): GoalSetView {
  return {
    goals: [
      {
        id: 'g1',
        title: 'Ship it',
        instructions: '',
        items: [],
        judgeChatId: null,
        complete: phase === 'complete',
      },
    ],
    current: 0,
    phase,
    lastCheck: null,
    startedAt: 0,
  };
}
