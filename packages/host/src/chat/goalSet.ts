import { randomUUID } from 'node:crypto';
import {
  DEFAULT_GOAL_STRINGENCY,
  GoalOutcome,
  GoalSetView,
  goalSetOpen,
  goalTitle,
  strictnessFromSetting,
  type GoalInput,
  type GoalItemView,
  type GoalPhase,
  type GoalSetInput,
  type GoalStrictness,
  type GoalView,
  type ReminderEvery,
} from '@patch/wire';
import { z } from 'zod';

/** What `meta.json` keeps of a chat's goals: the wire's view, without the derived phase, plus the host's own bookkeeping. */
export const StoredGoalSet = GoalSetView.omit({ phase: true })
  .extend({
    /** Set once the sequence has ended: every goal met, or one ruled impossible. */
    outcome: GoalOutcome.nullable(),
    /** The chat's last record that a ruling covered. A judgement is due once the chat has stopped past it. */
    judgedThroughSeq: z.number().int(),
    /** Rulings in a row that changed no mark. */
    stalled: z.number().int().nonnegative(),
    /** Rulings since the last check-in. */
    sinceCheckIn: z.number().int().nonnegative(),
    lastCheckInAt: z.number().int(),
    remindLastAt: z.number().int(),
    /** Questions the judge has put to the agent about the current goal. */
    asks: z.number().int().nonnegative(),
    /** The question sent to the agent that the next judgement answers. */
    ask: z.string().nullable(),
  })
  .strict();
export type StoredGoalSet = z.infer<typeof StoredGoalSet>;

export const MAX_ASKS_PER_GOAL = 3;

export function goalOpen(set: StoredGoalSet | null | undefined): boolean {
  return goalSetOpen(set ? { phase: set.outcome ?? 'working' } : null);
}

export function currentGoal(set: StoredGoalSet): GoalView | undefined {
  return set.goals[set.current];
}

/** What a chat is working towards, in a line: the current goal's title, or null when none is open. */
export function openGoalTitle(set: StoredGoalSet | null | undefined): string | null {
  const goal = set && goalOpen(set) ? currentGoal(set) : undefined;
  return goal ? goalTitle(goal) : null;
}

/** The goal as the agent is told it: the text, then a checklist's items. */
export function renderGoal(goal: Pick<GoalView, 'text' | 'items'>): string {
  return goal.items.length === 0
    ? goal.text
    : `${goal.text}\n${goal.items.map((item) => `- ${item.text}`).join('\n')}`;
}

/** The set a plain description makes: each goal prose, or a checklist when it lists items. Ids are minted here. */
export function goalSetOf(
  goals: ReadonlyArray<{ text: string; items?: readonly string[] | undefined }>,
  options: {
    strictness: GoalStrictness;
    remindEvery?: ReminderEvery | null | undefined;
    checkInEvery?: ReminderEvery | null | undefined;
  },
): GoalSetInput {
  return {
    goals: goals.map(({ text, items = [] }) => ({
      id: randomUUID(),
      kind: items.length > 0 ? 'checklist' : 'prose',
      text,
      items: items.map((item) => ({ id: randomUUID(), text: item })),
    })),
    strictness: options.strictness,
    remindEvery: options.remindEvery ?? null,
    checkInEvery: options.checkInEvery ?? null,
  };
}

function viewOfInput(goal: GoalInput, prev: GoalView | undefined): GoalView {
  if (goal.kind === 'prose') {
    const same = prev?.kind === 'prose' && prev.text === goal.text;
    return {
      id: goal.id,
      kind: 'prose',
      text: goal.text,
      title: same ? prev.title : null,
      items: same ? prev.items : [],
      outcome: same ? prev.outcome : null,
    };
  }
  const before = new Map((prev?.kind === 'checklist' ? prev.items : []).map((i) => [i.id, i]));
  const items: GoalItemView[] = goal.items.map((item) => {
    const old = before.get(item.id);
    return old?.text === item.text
      ? old
      : { id: item.id, text: item.text, source: 'user', mark: 'open', note: '' };
  });
  const unchanged =
    prev?.kind === 'checklist' &&
    prev.text === goal.text &&
    prev.items.length === items.length &&
    prev.items.every((p, i) => p === items[i]);
  return {
    id: goal.id,
    kind: 'checklist',
    text: goal.text,
    title: null,
    items,
    outcome: unchanged ? prev.outcome : null,
  };
}

/** `current` and `outcome` follow from which goals have ended. */
export function settleSet(set: StoredGoalSet, now: number): StoredGoalSet {
  const impossible = set.goals.some((g) => g.outcome === 'impossible');
  const next = set.goals.findIndex((g) => g.outcome !== 'met');
  const current = impossible || next === -1 ? set.goals.length : next;
  const outcome = impossible ? 'impossible' : next === -1 ? 'met' : null;
  const { endedAt: _drop, ...rest } = set;
  void _drop;
  return {
    ...rest,
    current,
    outcome,
    ...(outcome === null ? {} : { endedAt: set.endedAt ?? now }),
  };
}

const sameGoal = (a: GoalView, b: GoalView): boolean =>
  a.id === b.id &&
  a.kind === b.kind &&
  a.text === b.text &&
  a.items.length === b.items.length &&
  a.items.every((item, i) => item.id === b.items[i]!.id && item.text === b.items[i]!.text);

/** Whether `next` is working on a goal `prev` was not: another one, an edited one, or the first. */
export function beginsGoal(prev: StoredGoalSet | null, next: StoredGoalSet): boolean {
  const goal = currentGoal(next);
  const before = prev && goalOpen(prev) ? currentGoal(prev) : undefined;
  return goal !== undefined && !(before && sameGoal(before, goal));
}

/**
 * The set a user's input makes: a new one, or an edit of `prev` that keeps the marks of every goal and
 * item whose id and text are unchanged. A goal switched between prose and checklist starts over.
 */
export function applyGoalInput(
  prev: StoredGoalSet | null,
  input: GoalSetInput,
  now: number,
  seq: number,
): StoredGoalSet {
  const before = new Map((prev?.goals ?? []).map((g) => [g.id, g]));
  const next = settleSet(
    {
      goals: input.goals.map((g) => viewOfInput(g, before.get(g.id))),
      strictness: input.strictness,
      checkInEvery: input.checkInEvery,
      remindEvery: input.remindEvery,
      current: 0,
      outcome: null,
      checks: prev?.checks ?? 0,
      startedAt: prev?.startedAt ?? now,
      judgedThroughSeq: seq,
      stalled: 0,
      sinceCheckIn: prev?.sinceCheckIn ?? 0,
      lastCheckInAt: prev?.lastCheckInAt ?? now,
      remindLastAt: prev?.remindLastAt ?? now,
      asks: prev?.asks ?? 0,
      ask: null,
    },
    now,
  );
  return prev && !beginsGoal(prev, next)
    ? { ...next, stalled: prev.stalled, asks: prev.asks, ask: prev.ask }
    : next;
}

export interface GoalFacts {
  /** A bare stop is holding the goal. */
  paused: boolean;
  /** The chat has declared a question or report for the user. */
  declared: boolean;
  /** A delegate, or a watch or wake that belongs to the goal, is still running. */
  awaiting: boolean;
}

export function goalPhase(set: StoredGoalSet, facts: GoalFacts): GoalPhase {
  if (set.outcome !== null) return set.outcome;
  if (facts.paused) return 'paused';
  if (facts.declared) return 'needs_you';
  return facts.awaiting ? 'waiting' : 'working';
}

export function goalSetView(set: StoredGoalSet, phase: GoalPhase): GoalSetView {
  const { goals, strictness, checkInEvery, remindEvery, current, checks, startedAt, endedAt } = set;
  return {
    goals,
    strictness,
    checkInEvery,
    remindEvery,
    current,
    phase,
    checks,
    startedAt,
    ...(endedAt !== undefined ? { endedAt } : {}),
  };
}

type LegacyMeta = Record<string, unknown>;

/**
 * A meta file written before goals were one set: `goal`, `goalQueue` and `lastGoal` become a set, the
 * check-in is off, and the old keys go. Runs on every read until the file is next written.
 */
export function migrateGoalMeta(raw: LegacyMeta): LegacyMeta {
  const {
    goal,
    goalQueue,
    lastGoal,
    goalReminderEvery,
    goalCheckInEvery: _checkIn,
    goalReminderLastAt,
    goalCheckInLastAt,
    ...rest
  } = raw;
  void _checkIn;
  if (rest['goalSet'] !== undefined) return rest;
  const finished = lastGoal as
    | { condition: string; startedAt: number; endedAt: number; outcome: 'met' | 'impossible' }
    | null
    | undefined;
  const texts =
    typeof goal === 'string'
      ? [goal, ...((goalQueue as string[] | undefined) ?? [])]
      : finished
        ? [finished.condition]
        : [];
  if (texts.length === 0) return rest;
  const now = (rest['updatedAt'] as number | undefined) ?? 0;
  const goals: GoalView[] = texts.map((text, i) => ({
    id: `legacy-${i}`,
    kind: 'prose',
    text,
    title: null,
    items: [],
    outcome: typeof goal === 'string' ? null : finished!.outcome,
  }));
  const set: StoredGoalSet = {
    goals,
    strictness: strictnessFromSetting(DEFAULT_GOAL_STRINGENCY),
    checkInEvery: null,
    remindEvery: (goalReminderEvery as StoredGoalSet['remindEvery'] | undefined) ?? null,
    current: 0,
    outcome: null,
    checks: 0,
    startedAt: finished?.startedAt ?? now,
    judgedThroughSeq: -1,
    stalled: 0,
    sinceCheckIn: 0,
    lastCheckInAt: (goalCheckInLastAt as number | undefined) ?? now,
    remindLastAt: (goalReminderLastAt as number | undefined) ?? now,
    asks: 0,
    ask: null,
  };
  return { ...rest, goalSet: settleSet(set, finished?.endedAt ?? now) };
}
