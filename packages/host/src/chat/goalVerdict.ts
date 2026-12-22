import type { GoalMark, GoalView } from '@patch/wire';
import { settleSet, type StoredGoalSet } from './goalSet.js';

/** What the judge's `give_verdict` call says, as the route receives it. */
export interface Verdict {
  outcome: 'complete' | 'not_complete' | 'waiting' | 'needs_you';
  message?: string | undefined;
  /** `needs_you`: what only the user can do, one line each. */
  asks?: readonly string[] | undefined;
  items?: ReadonlyArray<{ id: string; mark: GoalMark; note: string }> | undefined;
}

export type Applied = { set: StoredGoalSet; goal: GoalView } | { error: string };

const itemsOf = (goal: GoalView): string =>
  goal.items.length === 0
    ? 'it has no items'
    : `its items are ${goal.items.map((i) => `${i.id} (${i.text})`).join(', ')}`;

/**
 * What a verdict does to the current goal, or why it cannot be applied: an item that is not on the
 * goal, a completion with items still open, a message missing where the agent or the user needs one.
 * Pure: the caller records and acts.
 */
export function applyVerdict(
  set: StoredGoalSet,
  goalId: string,
  verdict: Verdict,
  now: number,
): Applied {
  const goal = set.goals[set.current];
  if (goal === undefined || goal.id !== goalId) return { error: 'this goal is no longer current' };
  const marks = new Map((verdict.items ?? []).map((i) => [i.id, i]));
  const unknown = [...marks.keys()].filter((id) => !goal.items.some((i) => i.id === id));
  if (unknown.length > 0) {
    return { error: `${unknown.join(', ')} not on this goal; ${itemsOf(goal)}` };
  }
  const items = goal.items.map((item) => {
    const given = marks.get(item.id);
    return given === undefined ? item : { ...item, mark: given.mark, note: given.note };
  });
  if (verdict.outcome === 'complete') {
    const open = items.filter((i) => i.mark !== 'done');
    if (open.length > 0) {
      return {
        error: `items still open: ${open.map((i) => i.id).join(', ')}; mark them done or give another outcome`,
      };
    }
  } else if (verdict.outcome === 'needs_you') {
    if (!verdict.asks?.length) return { error: 'needs_you needs at least one line in asks' };
  } else if (!verdict.message?.trim()) {
    return { error: `${verdict.outcome} needs a message` };
  }
  const ruled: GoalView = { ...goal, items, complete: verdict.outcome === 'complete' };
  const goals = set.goals.map((g, i) => (i === set.current ? ruled : g));
  return { set: settleSet({ ...set, goals }, now), goal: ruled };
}
