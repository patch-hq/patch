import { randomUUID } from 'node:crypto';
import type { GoalSetInput, GoalStrictness } from '@patch/wire';

/**
 * Jobs stored before goals were a set carry `action.goal`, one prose string.
 * Read as one prose goal with the account's strictness and no check-in or
 * reminder. The file is left as it is until the job is next saved.
 */
export function migrateJobGoal(
  job: unknown,
  strictness: (() => GoalStrictness) | undefined,
): unknown {
  const action = (job as { action?: Record<string, unknown> } | null)?.action;
  if (typeof action?.['goal'] !== 'string') return job;
  if (!strictness) throw new Error('job has a legacy goal and no strictness to migrate it with');
  const { goal, ...rest } = action;
  const goals: GoalSetInput = {
    goals: [{ id: randomUUID(), kind: 'prose', text: goal as string, items: [] }],
    strictness: strictness(),
    checkInEvery: null,
    remindEvery: null,
  };
  return { ...(job as object), action: { ...rest, goals } };
}
