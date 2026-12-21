import { z } from 'zod';

// A chat's goals (spec/04 § Goals): an ordered list of goals, each a title with optional checklist
// items. `GoalSetInput` is all a request carries; `GoalSetView` is the same set with the judge's
// marks, which is what `chat.state` carries.

/** How often a chat's reminder comes round: every `n` of the agent's turns, or every `n` minutes (checked as a turn starts). */
export const ReminderEvery = z
  .object({ unit: z.enum(['turns', 'minutes']), n: z.number().int().min(1).max(10000) })
  .strict();
export type ReminderEvery = z.infer<typeof ReminderEvery>;

const id = z.string().min(1);

export const GoalItemInput = z.object({ id, text: z.string().min(1) }).strict();
export type GoalItemInput = z.infer<typeof GoalItemInput>;

export const GoalInput = z
  .object({
    id,
    title: z.string().min(1),
    /** Extra guidance for this goal's judge, after the user's global instructions. */
    instructions: z.string(),
    items: z.array(GoalItemInput).max(200),
  })
  .strict();
export type GoalInput = z.infer<typeof GoalInput>;

/** A goal set sent before goals were titles (a stored job's): `text` is the title, and the set's options are gone. */
function fromLegacyGoalSet(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('goals' in raw) || !Array.isArray(raw.goals)) {
    return raw;
  }
  return {
    goals: raw.goals.map((g: Record<string, unknown>) => {
      const { text, kind: _kind, ...rest } = g;
      void _kind;
      return { instructions: '', title: text, ...rest };
    }),
  };
}

export const GoalSetShape = z
  .object({ goals: z.array(GoalInput).min(1).max(50) })
  .strict()
  .superRefine((set, ctx) => {
    const seen = new Set<string>();
    for (const [g, goal] of set.goals.entries()) {
      for (const key of [goal.id, ...goal.items.map((item) => item.id)]) {
        if (seen.has(key))
          ctx.addIssue({ code: 'custom', path: ['goals', g], message: `duplicate id ${key}` });
        seen.add(key);
      }
    }
  });

export const GoalSetInput = z.preprocess(fromLegacyGoalSet, GoalSetShape);
export type GoalSetInput = z.output<typeof GoalSetInput>;

export const GoalMark = z.enum(['open', 'done']);
export type GoalMark = z.infer<typeof GoalMark>;

export const GoalItemView = z
  .object({ id, text: z.string().min(1), mark: GoalMark, note: z.string() })
  .strict();
export type GoalItemView = z.infer<typeof GoalItemView>;

export const GoalView = z
  .object({
    id,
    title: z.string().min(1),
    instructions: z.string(),
    items: z.array(GoalItemView),
    /** The hidden chat holding this goal's checks; null until its first check. */
    judgeChatId: id.nullable(),
    complete: z.boolean(),
  })
  .strict();
export type GoalView = z.infer<typeof GoalView>;

/** What a check decided: the judge's three outcomes, or that it never decided. */
export const GoalCheckResult = z.enum(['complete', 'not_complete', 'waiting', 'failed']);
export type GoalCheckResult = z.infer<typeof GoalCheckResult>;

export const GoalLastCheck = z
  .object({ at: z.number().int(), result: GoalCheckResult, message: z.string().optional() })
  .strict();
export type GoalLastCheck = z.infer<typeof GoalLastCheck>;

export const GoalPhase = z.enum(['working', 'waiting', 'check_failed', 'complete']);
export type GoalPhase = z.infer<typeof GoalPhase>;

export const GoalSetView = z
  .object({
    goals: z.array(GoalView).min(1),
    /** Index of the goal being worked on; past the last goal once the set is complete. */
    current: z.number().int().nonnegative(),
    phase: GoalPhase,
    lastCheck: GoalLastCheck.nullable(),
    startedAt: z.number().int(),
    endedAt: z.number().int().optional(),
  })
  .strict();
export type GoalSetView = z.infer<typeof GoalSetView>;

/** `question` is only read, from turns the judge once started by questioning the agent. */
export const GoalTriggerKind = z.enum(['started', 'continue', 'question']);
export type GoalTriggerKind = z.infer<typeof GoalTriggerKind>;

/** What a check decided, as a timeline line records it. */
export const GoalVerdict = z.enum(['not_complete', 'waiting', 'failed']);
export type GoalVerdict = z.infer<typeof GoalVerdict>;

/**
 * The fields of a `goal` line (spec/04 § Goals), written on a system `chat.message`. `title`, `done` and `total` are what was
 * true when it was written, so the row reads the same after later edits. `ask` and `reason` are only read, from lines
 * written before the judge stopped questioning the agent and ruling a goal impossible.
 */
export const GoalLineFields = z
  .object({
    kind: z.enum(['started', 'checked', 'met', 'impossible']),
    /** Zero-based position of the goal in the set, and how many goals the set has (absent on older lines). */
    index: z.number().int().nonnegative(),
    goals: z.number().int().positive().optional(),
    title: z.string(),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    /** `started`: the exact text the agent was told. */
    told: z.string().optional(),
    /** `checked`: what the check decided, and its message to the agent (not complete) or on what it waits (waiting). */
    verdict: GoalVerdict.optional(),
    message: z.string().optional(),
    /** `checked`, `met`: the judge chat to open. */
    judgeChatId: id.optional(),
    /** `met`: the goal's items, ticked. */
    items: z.array(z.string()).optional(),
    /** `met` on the last goal: how many goals ran and for how long. */
    last: z
      .object({ goals: z.number().int().positive(), elapsedMs: z.number().int().nonnegative() })
      .strict()
      .optional(),
    ask: z.object({ question: z.string(), answer: z.string().nullable() }).strict().optional(),
    reason: z.string().optional(),
  })
  .strict();
export type GoalLineFields = z.infer<typeof GoalLineFields>;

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

/** A set still being worked on: not yet complete. */
export function goalSetOpen(set: Pick<GoalSetView, 'phase'> | null | undefined): boolean {
  return set != null && set.phase !== 'complete';
}

export const GOAL_PHASE_LABEL: Record<GoalPhase, string> = {
  working: 'Working',
  waiting: 'Waiting',
  check_failed: 'Check failed',
  complete: 'Complete',
};
