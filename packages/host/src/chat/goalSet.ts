import { randomUUID } from 'node:crypto';
import {
  GoalSetView,
  GoalView,
  goalSetOpen,
  editedSteps,
  goalUnderReview,
  stepDone,
  stepsDoneTo,
  type GoalPhase,
  type GoalSetInput,
} from '@patch/wire';
import { z } from 'zod';

/** What `meta.json` keeps of a chat's goal: the wire's view, without what is derived, plus the review's bookkeeping. */
export const StoredGoalSet = GoalSetView.omit({
  phase: true,
  reviewing: true,
  waitingForYou: true,
})
  .extend({
    /** The check in flight: the working chat's turn it covers. */
    check: z
      .object({
        turnId: z.string().min(1),
        startedAt: z.number().int(),
        /** The judge came to rest without ruling and was asked once more. */
        askedAgain: z.literal(true).optional(),
      })
      .strict()
      .nullable(),
    /** The last turn a check covered, or that was over before the current goal began: it is never checked again. */
    checkedTurnId: z.string().min(1).nullable(),
    /** A restricted chat or turn armed it: every turn it starts is restricted. */
    restricted: z.literal(true).optional(),
    /** The lines the agent's own list wrote, by id: a list it writes later may take them out. */
    listed: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type StoredGoalSet = z.infer<typeof StoredGoalSet>;

export function goalOpen(set: StoredGoalSet | null | undefined): boolean {
  return goalSetOpen(set ? { phase: set.endedAt === undefined ? 'working' : 'complete' } : null);
}

export function currentGoal(set: StoredGoalSet): GoalView | undefined {
  return set.goals[set.current];
}

/** What a chat is working towards, in a line: the current goal's title, or null when none is open. */
export function openGoalTitle(set: StoredGoalSet | null | undefined): string | null {
  return (set && goalOpen(set) ? currentGoal(set)?.title : undefined) ?? null;
}

/** What is left to do after the step being worked on, in the goal's own words. */
export function openSteps(set: StoredGoalSet | null | undefined): string[] {
  if (!set || !goalOpen(set)) return [];
  return set.goals.slice(set.current + 1).flatMap((g) => (stepDone(g) ? [] : [g.title]));
}

/** A step as the agent is told it: its text, then the lines under it. */
export function renderGoal(step: Pick<GoalView, 'title' | 'items'>, marked = false): string {
  const items = step.items.map(
    (item) =>
      `${'  '.repeat((item.depth ?? 1) - 1)}- ${item.text}${marked && item.mark === 'done' ? ' (done)' : ''}`,
  );
  return [step.title, ...items].join('\n');
}

/** The whole goal as the agent is told it: the one step, or every step numbered. */
export function renderGoalSet(set: Pick<StoredGoalSet, 'goals'>): string {
  const [only, ...rest] = set.goals;
  if (rest.length === 0) return renderGoal(only!, true);
  const steps = set.goals.map((g, i) => {
    const [title, ...items] = renderGoal(g, true).split('\n');
    return [
      `${i + 1}. ${title}${stepDone(g) ? ' (done)' : ''}`,
      ...items.map((line) => `   ${line}`),
    ].join('\n');
  });
  return `\n${steps.join('\n')}`;
}

/** The steps a plain description makes, each with the lines under it. Ids are minted here. */
export function goalSetOf(
  goals: ReadonlyArray<{ text: string; items?: readonly string[] | undefined }>,
): GoalSetInput {
  return {
    goals: goals.map(({ text, items = [] }) => ({
      id: randomUUID(),
      title: text,
      instructions: '',
      items: items.map((item) => ({ id: randomUUID(), text: item })),
    })),
  };
}

/** The goal with one more step at its end. */
export function withStep(set: StoredGoalSet | null, text: string): GoalSetInput {
  return {
    goals: [
      ...(set?.goals ?? []).map(({ id, title, items }) => ({
        id,
        title,
        instructions: '',
        items: items.map((item) => ({ id: item.id, text: item.text })),
      })),
      ...goalSetOf([{ text }]).goals,
    ],
  };
}

/** `current` and the end of the goal follow from which steps are done. */
export function settleSet(set: StoredGoalSet, now: number): StoredGoalSet {
  const { endedAt: _drop, ...rest } = set;
  void _drop;
  return {
    ...rest,
    current: stepsDoneTo(set.goals),
    ...(set.goals.every((g) => g.complete) ? { endedAt: set.endedAt ?? now } : {}),
  };
}

const sameGoal = (a: GoalView, b: GoalView): boolean =>
  a.id === b.id &&
  a.title === b.title &&
  a.items.length === b.items.length &&
  a.items.every((item, i) => item.id === b.items[i]!.id && item.text === b.items[i]!.text);

/** Whether `next` is working on a goal `prev` was not: another one, an edited one, or the first. */
export function beginsGoal(prev: StoredGoalSet | null, next: StoredGoalSet): boolean {
  const goal = currentGoal(next);
  const before = prev && goalOpen(prev) ? currentGoal(prev) : undefined;
  return goal !== undefined && !(before && sameGoal(before, goal));
}

/** The goal a request makes: a new one, or an edit of `prev` whose lines keep what they were. */
export function applyGoalInput(
  prev: StoredGoalSet | null,
  input: GoalSetInput,
  now: number,
): StoredGoalSet {
  const goals = editedSteps(prev?.goals ?? [], input);
  const ids = new Set(goals.flatMap((g) => [g.id, ...g.items.map((i) => i.id)]));
  const next = settleSet(
    {
      goals,
      listed: (prev?.listed ?? []).filter((id) => ids.has(id)),
      current: 0,
      startedAt: prev?.startedAt ?? now,
      lastCheck: null,
      check: null,
      checkedTurnId: null,
    },
    now,
  );
  return prev && !beginsGoal(prev, next)
    ? {
        ...next,
        lastCheck: prev.lastCheck,
        check: prev.check,
        checkedTurnId: prev.checkedTurnId,
      }
    : next;
}

/** The phase a surface shows: complete, or what the last review found while the chat is at rest. */
export function goalPhase(set: StoredGoalSet, atRest: boolean): GoalPhase {
  if (!goalOpen(set)) return 'complete';
  if (!atRest || set.check !== null) return 'working';
  return set.lastCheck?.result === 'waiting' ? 'waiting' : 'working';
}

/** What surfaces are sent. `asksUser`: the chat has a card open for the person. */
export function goalSetView(set: StoredGoalSet, atRest: boolean, asksUser: boolean): GoalSetView {
  const { check, checkedTurnId: _turn, restricted: _restricted, listed: _listed, ...view } = set;
  void [_turn, _restricted, _listed];
  const phase = goalPhase(set, atRest);
  return {
    ...view,
    phase,
    ...(check !== null ? { reviewing: true as const } : {}),
    ...(phase === 'waiting' && asksUser ? { waitingForYou: true as const } : {}),
  };
}

/** The steps a review of the goal as it stands rules on. */
export function stepsUnderReview(set: StoredGoalSet): GoalView[] {
  const { from, to } = goalUnderReview(set);
  return set.goals.slice(from, to);
}

/** What a meta file kept before goals were one set: dropped on read. */
const PRE_SET_KEYS = [
  'goal',
  'goalQueue',
  'lastGoal',
  'goalReminderEvery',
  'goalCheckInEvery',
  'goalReminderLastAt',
  'goalCheckInLastAt',
];

/**
 * A meta file written before a chat had one goal. A goal's `text` is its title (or the judge's title
 * for a prose goal), `needs_you` marks are open, and the strictness, cadences, rulings count, stall
 * counters and guidance for the judge are dropped. A set ruled impossible is dropped whole: the log
 * keeps its history. The task list joins the goal (`withTasks`). Runs on every read until the file is
 * next written, so nothing here may depend on when it runs.
 */
export function migrateGoalSet(raw: Record<string, unknown>): Record<string, unknown> {
  const { todos, todosRestricted, ...meta } = raw;
  const { goalSet, ...rest } = migrateGoals(meta);
  const kept = (goalSet ?? null) as StoredGoalSet | null;
  const joined = withTasks(kept, todos, todosRestricted === true, Number(raw['updatedAt']));
  return { ...rest, ...(joined === null ? {} : { goalSet: joined }) };
}

/** The task list as lines of the goal: under the step being worked on, or as its steps when none is. */
function withTasks(
  set: StoredGoalSet | null,
  todos: unknown,
  restricted: boolean,
  at: number,
): StoredGoalSet | null {
  if (!Array.isArray(todos) || todos.length === 0) return set;
  const tasks = (todos as Array<{ text: string; status: string }>).map((t, i) => ({
    id: `task-${i + 1}`,
    text: t.text,
    done: t.status === 'completed',
  }));
  const listed = tasks.map((t) => t.id);
  const held = restricted ? { restricted: true as const } : {};
  const step = set && goalOpen(set) ? currentGoal(set) : undefined;
  if (set && step) {
    const items = tasks.map((t) => ({
      id: t.id,
      text: t.text,
      mark: t.done ? ('done' as const) : ('open' as const),
      note: '',
    }));
    const goals = set.goals.map((g) => (g === step ? { ...g, items: [...g.items, ...items] } : g));
    return { ...set, goals, listed, ...held };
  }
  const steps = tasks.map((t) => ({
    id: t.id,
    title: t.text,
    instructions: '',
    items: [],
    judgeChatId: null,
    complete: t.done,
  }));
  return settleSet(
    {
      goals: [...(set?.goals ?? []), ...steps],
      current: 0,
      startedAt: set?.startedAt ?? at,
      lastCheck: null,
      check: null,
      checkedTurnId: null,
      listed,
      ...held,
    },
    at,
  );
}

function migrateGoals(raw: Record<string, unknown>): Record<string, unknown> {
  const { goalSet, ...rest } = raw;
  for (const key of PRE_SET_KEYS) delete rest[key];
  if (typeof goalSet !== 'object' || goalSet === null) return rest;
  const old = goalSet as Record<string, unknown>;
  if (!('strictness' in old)) {
    const { askId: _ask, ...current } = old;
    void _ask;
    const goals = (current['goals'] as Array<Record<string, unknown>>).map((g) => ({
      ...g,
      instructions: '',
    }));
    const ruled = (current['lastCheck'] as { result?: unknown } | null)?.result !== 'failed';
    return { ...rest, goalSet: { ...current, goals, ...(ruled ? {} : { lastCheck: null }) } };
  }
  const goals = (old['goals'] as Array<Record<string, unknown>>) ?? [];
  if (goals.some((g) => g['outcome'] === 'impossible')) return rest;
  const migrated = {
    goals: goals.map((g) => ({
      id: g['id'],
      title: g['kind'] === 'prose' ? (g['title'] ?? g['text']) : g['text'],
      instructions: '',
      items: ((g['items'] as Array<Record<string, unknown>>) ?? []).map((i) => ({
        id: i['id'],
        text: i['text'],
        mark: i['mark'] === 'done' ? 'done' : 'open',
        note: i['note'],
      })),
      judgeChatId: null,
      complete: g['outcome'] === 'met',
    })),
    current: old['current'],
    startedAt: old['startedAt'],
    ...(old['endedAt'] !== undefined ? { endedAt: old['endedAt'] } : {}),
    lastCheck: null,
    check: null,
    checkedTurnId: null,
  };
  return { ...rest, goalSet: migrated };
}
