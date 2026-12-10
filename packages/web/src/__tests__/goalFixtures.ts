import type { GoalMark, GoalPhase, GoalSetView } from '@patch/wire';

/** A one-goal set for tests: prose, with the judge's checklist given as `items` (text and mark). */
export function goalSetOf(
  text: string,
  over: Partial<GoalSetView> & { items?: [string, GoalMark][] } = {},
): GoalSetView {
  const { items = [], ...rest } = over;
  return {
    goals: [
      {
        id: 'g1',
        kind: 'prose',
        text,
        title: text,
        outcome: rest.phase === 'met' ? 'met' : rest.phase === 'impossible' ? 'impossible' : null,
        items: items.map(([t, mark], i) => ({
          id: `i${i}`,
          text: t,
          source: 'judge' as const,
          mark,
          note: '',
        })),
      },
    ],
    strictness: 'review',
    checkInEvery: null,
    remindEvery: null,
    current: 0,
    phase: 'working' as GoalPhase,
    checks: 0,
    startedAt: 1,
    ...rest,
  };
}
