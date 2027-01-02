import type { GoalMark, GoalView } from '@patch/wire';
import { settleSet, stepsUnderReview, type StoredGoalSet } from './goalSet.js';

/** What the judge's `give_verdict` call says, as the route receives it. */
export interface Verdict {
  outcome: 'complete' | 'not_complete' | 'waiting';
  message?: string | undefined;
  items?: ReadonlyArray<{ id: string; mark: GoalMark; note: string }> | undefined;
}

export type Applied = { set: StoredGoalSet } | { error: string };

type Line = { id: string; text: string };

/** The lines a verdict may mark: what is under the steps, and the steps themselves when it rules on several. */
const markable = (steps: readonly GoalView[]): Line[] =>
  steps.flatMap((g) => [...(steps.length > 1 ? [{ id: g.id, text: g.title }] : []), ...g.items]);

/**
 * What a verdict does to the steps under review, or why it cannot be applied: a line that is not
 * theirs, a completion with lines still open, a message missing where the agent needs one. Ruling on
 * several, a step the judge marks done is done whatever the outcome says of the rest. Pure: the
 * caller records and acts.
 */
export function applyVerdict(set: StoredGoalSet, verdict: Verdict, now: number): Applied {
  const steps = stepsUnderReview(set);
  const marks = new Map((verdict.items ?? []).map((i) => [i.id, i]));
  const lines = markable(steps);
  const unknown = [...marks.keys()].filter((id) => !lines.some((line) => line.id === id));
  if (unknown.length > 0) {
    const items =
      lines.length === 0
        ? 'it has no items'
        : `its items are ${lines.map((l) => `${l.id} (${l.text})`).join(', ')}`;
    return { error: `${unknown.join(', ')} not on this goal; ${items}` };
  }
  const complete = verdict.outcome === 'complete';
  if (!complete && !verdict.message?.trim()) return { error: `${verdict.outcome} needs a message` };
  const ruled = steps.map((step): GoalView => {
    const items = step.items.map((item) => {
      const given = marks.get(item.id);
      return given === undefined ? item : { ...item, mark: given.mark, note: given.note };
    });
    const { said: _said, ...rest } = step;
    void _said;
    const open = items.some((i) => i.mark !== 'done') || marks.get(step.id)?.mark === 'open';
    return { ...rest, items, complete: !open && (complete || marks.get(step.id)?.mark === 'done') };
  });
  if (complete && ruled.some((g) => !g.complete)) {
    const open = ruled.flatMap((g) => [
      ...(marks.get(g.id)?.mark === 'open' ? [g.id] : []),
      ...g.items.filter((i) => i.mark !== 'done').map((i) => i.id),
    ]);
    return {
      error: `items still open: ${open.join(', ')}; mark them done or give another outcome`,
    };
  }
  const byId = new Map(ruled.map((g) => [g.id, g]));
  return { set: settleSet({ ...set, goals: set.goals.map((g) => byId.get(g.id) ?? g) }, now) };
}
