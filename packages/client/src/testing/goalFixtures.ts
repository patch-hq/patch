import type { GoalMark, GoalPhase, GoalSetView } from '@patch/wire';

/** A one-goal set for tests, with the judge's checklist given as `items` (text and mark). */
export function goalSetOf(
  title: string,
  over: Partial<GoalSetView> & { items?: [string, GoalMark][] } = {},
): GoalSetView {
  const { items = [], ...rest } = over;
  return {
    goals: [
      {
        id: 'g1',
        title,
        instructions: '',
        complete: rest.phase === 'complete',
        judgeChatId: null,
        items: items.map(([text, mark], i) => ({ id: `i${i}`, text, mark, note: '' })),
      },
    ],
    current: 0,
    phase: 'working' as GoalPhase,
    lastCheck: null,
    startedAt: 1,
    ...rest,
  };
}
