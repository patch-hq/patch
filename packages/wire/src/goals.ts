import { z } from 'zod';
import type { GoalStringency } from './goal-prompt.js';

// A chat's goals (spec/04 § Goals): an ordered list of goals plus the options of
// the whole set. `GoalSetInput` is all a request carries; `GoalSetView` is the
// same set with the judge's marks, which is what `chat.state` carries.

/**
 * How often a chat's reminder or check-in comes round: every `n` of the agent's
 * turns, or every `n` minutes (checked as a turn starts).
 */
export const ReminderEvery = z
  .object({ unit: z.enum(['turns', 'minutes']), n: z.number().int().min(1).max(10000) })
  .strict();
export type ReminderEvery = z.infer<typeof ReminderEvery>;

export const GoalStrictness = z.enum(['trust', 'review', 'full']);
export type GoalStrictness = z.infer<typeof GoalStrictness>;

export const GOAL_STRICTNESS_LABELS: Record<GoalStrictness, { label: string; detail: string }> = {
  trust: { label: 'Trust the agent', detail: 'Rules from the final message only' },
  review: { label: 'Review', detail: 'Investigates where in doubt' },
  full: { label: 'Full verification', detail: 'Verifies every item' },
};

const STRICTNESS_BY_SETTING: Record<GoalStringency, GoalStrictness> = {
  1: 'trust',
  2: 'review',
  3: 'full',
};

/** The editor's starting strictness, from the account's numeric Settings → Goals value. */
export function strictnessFromSetting(setting: GoalStringency): GoalStrictness {
  return STRICTNESS_BY_SETTING[setting];
}

export const GoalKind = z.enum(['prose', 'checklist']);
export type GoalKind = z.infer<typeof GoalKind>;

const id = z.string().min(1);

export const GoalItemInput = z.object({ id, text: z.string().min(1) }).strict();
export type GoalItemInput = z.infer<typeof GoalItemInput>;

/**
 * For a checklist `text` is the title and `items` are the user's definition of
 * done. A prose goal has no items on input; the judge builds its own.
 */
export const GoalInput = z
  .object({
    id,
    kind: GoalKind,
    text: z.string().min(1),
    items: z.array(GoalItemInput).max(200),
  })
  .strict();
export type GoalInput = z.infer<typeof GoalInput>;

export const GoalSetInput = z
  .object({
    goals: z.array(GoalInput).min(1).max(50),
    strictness: GoalStrictness,
    checkInEvery: ReminderEvery.nullable(),
    remindEvery: ReminderEvery.nullable(),
  })
  .strict()
  .superRefine((set, ctx) => {
    const seen = new Set<string>();
    for (const [g, goal] of set.goals.entries()) {
      if (goal.kind === 'prose' && goal.items.length > 0)
        ctx.addIssue({
          code: 'custom',
          path: ['goals', g, 'items'],
          message: 'prose goal has items',
        });
      if (goal.kind === 'checklist' && goal.items.length === 0)
        ctx.addIssue({
          code: 'custom',
          path: ['goals', g, 'items'],
          message: 'checklist is empty',
        });
      for (const key of [goal.id, ...goal.items.map((item) => item.id)]) {
        if (seen.has(key))
          ctx.addIssue({ code: 'custom', path: ['goals', g], message: `duplicate id ${key}` });
        seen.add(key);
      }
    }
  });
export type GoalSetInput = z.infer<typeof GoalSetInput>;

export const GoalMark = z.enum(['open', 'done', 'needs_you']);
export type GoalMark = z.infer<typeof GoalMark>;

export const GoalItemView = z
  .object({
    id,
    text: z.string().min(1),
    /** Who wrote the item: the user for a checklist goal, the judge for a prose one. */
    source: z.enum(['user', 'judge']),
    mark: GoalMark,
    note: z.string(),
  })
  .strict();
export type GoalItemView = z.infer<typeof GoalItemView>;

export const GoalOutcome = z.enum(['met', 'impossible']);
export type GoalOutcome = z.infer<typeof GoalOutcome>;

export const GoalView = z
  .object({
    id,
    kind: GoalKind,
    text: z.string().min(1),
    /** The judge's title for a prose goal, set on its first ruling; null before then and for a checklist. */
    title: z.string().min(1).nullable(),
    items: z.array(GoalItemView),
    outcome: GoalOutcome.nullable(),
  })
  .strict();
export type GoalView = z.infer<typeof GoalView>;

export const GoalPhase = z.enum(['working', 'needs_you', 'waiting', 'paused', 'met', 'impossible']);
export type GoalPhase = z.infer<typeof GoalPhase>;

export const GoalSetView = z
  .object({
    goals: z.array(GoalView).min(1),
    strictness: GoalStrictness,
    checkInEvery: ReminderEvery.nullable(),
    remindEvery: ReminderEvery.nullable(),
    /** Index of the goal being worked on; past the last goal once the set is finished. */
    current: z.number().int().nonnegative(),
    phase: GoalPhase,
    /** How many times the judge has ruled on this set. */
    checks: z.number().int().nonnegative(),
    startedAt: z.number().int(),
    endedAt: z.number().int().optional(),
  })
  .strict();
export type GoalSetView = z.infer<typeof GoalSetView>;

export const GoalTriggerKind = z.enum(['started', 'continue', 'question']);
export type GoalTriggerKind = z.infer<typeof GoalTriggerKind>;

/**
 * One persisted row of the timeline. `title`, `done` and `total` are what was
 * true when it was written, so the row reads the same after later edits.
 */
export const GoalEventFields = z
  .object({
    kind: z.enum(['started', 'checked', 'met', 'impossible']),
    /** Zero-based position of the goal in the set. */
    index: z.number().int().nonnegative(),
    title: z.string(),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    /** `started`: the exact text the agent was told. */
    told: z.string().optional(),
    /** `checked`: the question the judge put to the agent, and the answer once it is in. */
    ask: z.object({ question: z.string(), answer: z.string().nullable() }).strict().optional(),
    /** `impossible`: why. */
    reason: z.string().optional(),
  })
  .strict();
export type GoalEventFields = z.infer<typeof GoalEventFields>;

type Titled = { kind: GoalKind; text: string; title?: string | null };

export function goalTitle(goal: Titled): string {
  return goal.kind === 'checklist' ? goal.text : (goal.title ?? goal.text);
}

export function goalCounts(goal: Pick<GoalView, 'items'>): { done: number; total: number } {
  return {
    done: goal.items.filter((item) => item.mark === 'done').length,
    total: goal.items.length,
  };
}

/** "1 of 2": which goal the set is on, or null when the set is a single goal. */
export function goalPosition(set: Pick<GoalSetView, 'goals' | 'current'>): string | null {
  if (set.goals.length < 2) return null;
  return `${Math.min(set.current + 1, set.goals.length)} of ${set.goals.length}`;
}

/** A set still being worked on: not yet met or ruled impossible. */
export function goalSetOpen(set: Pick<GoalSetView, 'phase'> | null | undefined): boolean {
  return set != null && set.phase !== 'met' && set.phase !== 'impossible';
}

export const GOAL_PHASE_LABEL: Record<GoalPhase, string> = {
  working: 'Working',
  needs_you: 'Needs you',
  waiting: 'Waiting',
  paused: 'Paused',
  met: 'Met',
  impossible: 'Impossible',
};

/** The one line a `chat.goal_event` row shows, folded. */
export function goalEventSummary(
  e: Pick<GoalEventFields, 'kind' | 'title' | 'done' | 'total'>,
): string {
  switch (e.kind) {
    case 'started':
      return `Goal started — ${e.title}`;
    case 'checked':
      return e.total > 0 ? `Goal checked · ${e.done} of ${e.total} done` : 'Goal checked';
    case 'met':
      return `Goal met — ${e.title}`;
    case 'impossible':
      return `Goal impossible — ${e.title}`;
  }
}
