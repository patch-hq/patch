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
    /** Only read: a check that asked the user, as lines written before the agent was the only asker hold it. */
    needsUser: z.literal(true).optional(),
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

/** "3/4": the goal being worked on out of the set's goals; the last goal once the set is complete. */
export function goalFraction(set: Pick<GoalSetView, 'goals' | 'current'>): string {
  return `${Math.min(set.current + 1, set.goals.length)}/${set.goals.length}`;
}

/** Whether a goal line has a design of its own (a start line, a verdict, a completion); older lines read as plain system lines. */
export function goalLineIsEvent(line: Pick<GoalLineFields, 'kind' | 'verdict'>): boolean {
  return (
    line.kind === 'started' ||
    line.kind === 'met' ||
    (line.kind === 'checked' && line.verdict !== undefined)
  );
}

/** "Goal 2 of 4", or "Goal" for a line written before goals were counted. */
export function goalOrdinal(line: Pick<GoalLineFields, 'index' | 'goals'>): string {
  return line.goals === undefined ? 'Goal' : `Goal ${line.index + 1} of ${line.goals}`;
}

/** "6 h 12 m": how long a set ran. */
export function formatGoalDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} m` : `${Math.floor(minutes / 60)} h ${minutes % 60} m`;
}

/** A set still being worked on: not yet complete. */
const OPEN_PHASES: ReadonlySet<string> = new Set<GoalPhase>(['working', 'waiting', 'check_failed']);

/** A set still being pursued: working, waiting or after a failed check. Anything else, an old phase included, is closed. */
export function goalSetOpen(set: Pick<GoalSetView, 'phase'> | null | undefined): boolean {
  return set != null && OPEN_PHASES.has(set.phase);
}

/**
 * A goal set as protocol 17 and earlier stored it: prose goals with the text in `text` and a judge
 * title that may be null, items marked `needs_you`, and the phases met, impossible, needs_you and
 * paused. Read into today's shape, or null when it is neither shape.
 */
export function goalSetFromLegacy(raw: unknown): GoalSetView | null {
  const now = GoalSetView.safeParse(raw);
  if (now.success) return now.data;
  const old = LegacyGoalSet.safeParse(raw);
  if (!old.success) return null;
  const set = old.data;
  const closed = set.phase === 'met' || set.phase === 'impossible';
  const phase: GoalPhase = closed ? 'complete' : set.phase === 'waiting' ? 'waiting' : 'working';
  return GoalSetView.parse({
    goals: set.goals.map((g, i) => ({
      id: g.id,
      title: g.title ?? g.text,
      instructions: '',
      items: g.items.map((item) => ({
        id: item.id,
        text: item.text,
        mark: item.mark === 'done' ? 'done' : 'open',
        note: item.note ?? '',
      })),
      judgeChatId: null,
      complete: closed || g.outcome === 'met' || i < set.current,
    })),
    current: set.current,
    phase,
    lastCheck: null,
    startedAt: set.startedAt,
    ...(set.endedAt !== undefined ? { endedAt: set.endedAt } : {}),
  });
}

const LegacyGoalSet = z.object({
  goals: z
    .array(
      z.object({
        id,
        text: z.string().min(1),
        title: z.string().min(1).nullable().optional(),
        items: z.array(
          z.object({
            id,
            text: z.string().min(1),
            mark: z.string(),
            note: z.string().optional(),
          }),
        ),
        outcome: z.string().nullable().optional(),
      }),
    )
    .min(1),
  current: z.number().int().nonnegative(),
  phase: z.enum(['working', 'needs_you', 'waiting', 'paused', 'met', 'impossible']),
  startedAt: z.number().int(),
  endedAt: z.number().int().optional(),
});

export type GoalChipTone = 'wait' | 'you' | 'bad' | 'ok';

/** The state chip on a goal row: only for a goal that is waiting, needs the user, failed its check or is complete. Working has none. */
export function goalStateChip(
  set: Pick<GoalSetView, 'phase'>,
  needsYou: boolean,
): { label: string; tone: GoalChipTone } | null {
  if (set.phase === 'complete') return { label: 'Complete', tone: 'ok' };
  if (needsYou) return { label: 'Needs you', tone: 'you' };
  if (set.phase === 'check_failed') return { label: 'Check failed', tone: 'bad' };
  if (set.phase === 'waiting') return { label: 'Waiting', tone: 'wait' };
  return null;
}

export const GOAL_PHASE_LABEL: Record<GoalPhase, string> = {
  working: 'Working',
  waiting: 'Waiting',
  check_failed: 'Check failed',
  complete: 'Complete',
};
