import { randomUUID } from 'node:crypto';
import {
  GoalSetView,
  GoalView,
  goalSetOpen,
  type GoalInput,
  type GoalItemView,
  type GoalPhase,
  type GoalSetInput,
} from '@patch/wire';
import { z } from 'zod';

/** What `meta.json` keeps of a chat's goals: the wire's view, without the derived phase, plus the check's bookkeeping. */
export const StoredGoalSet = GoalSetView.omit({ phase: true })
  .extend({
    /** The check in flight: the working chat's turn it covers. */
    check: z
      .object({ turnId: z.string().min(1), startedAt: z.number().int() })
      .strict()
      .nullable(),
    /** The last turn a check covered, or that was over before the current goal began: it is never checked again. */
    checkedTurnId: z.string().min(1).nullable(),
    /** A restricted chat or turn armed it: every turn it starts is restricted. */
    restricted: z.literal(true).optional(),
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

/** The goal as the agent is told it: the title, then its items. */
export function renderGoal(goal: Pick<GoalView, 'title' | 'items'>): string {
  return goal.items.length === 0
    ? goal.title
    : `${goal.title}\n${goal.items.map((item) => `- ${item.text}`).join('\n')}`;
}

/** The set a plain description makes: a goal per entry, a checklist when it lists items. Ids are minted here. */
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

function viewOfInput(goal: GoalInput, prev: GoalView | undefined): GoalView {
  const before = new Map((prev?.items ?? []).map((i) => [i.id, i]));
  const items: GoalItemView[] = goal.items.map((item) => {
    const old = before.get(item.id);
    return old?.text === item.text ? old : { id: item.id, text: item.text, mark: 'open', note: '' };
  });
  const unchanged =
    prev !== undefined &&
    prev.title === goal.title &&
    prev.items.length === items.length &&
    prev.items.every((p, i) => p === items[i]);
  return {
    id: goal.id,
    title: goal.title,
    instructions: goal.instructions,
    items,
    judgeChatId: prev?.judgeChatId ?? null,
    complete: unchanged && prev.complete,
  };
}

/** `current` and the end of the set follow from which goals are complete. */
export function settleSet(set: StoredGoalSet, now: number): StoredGoalSet {
  const next = set.goals.findIndex((g) => !g.complete);
  const { endedAt: _drop, ...rest } = set;
  void _drop;
  return {
    ...rest,
    current: next === -1 ? set.goals.length : next,
    ...(next === -1 ? { endedAt: set.endedAt ?? now } : {}),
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

/** The set a user's input makes: a new one, or an edit of `prev` that keeps the marks of every goal and item whose id and text are unchanged. */
export function applyGoalInput(
  prev: StoredGoalSet | null,
  input: GoalSetInput,
  now: number,
): StoredGoalSet {
  const before = new Map((prev?.goals ?? []).map((g) => [g.id, g]));
  const next = settleSet(
    {
      goals: input.goals.map((g) => viewOfInput(g, before.get(g.id))),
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

/** The phase a surface shows: complete, or what the last check found while the chat is at rest. */
export function goalPhase(set: StoredGoalSet, atRest: boolean): GoalPhase {
  if (!goalOpen(set)) return 'complete';
  if (!atRest || set.check !== null) return 'working';
  switch (set.lastCheck?.result) {
    case 'waiting':
      return 'waiting';
    case 'failed':
      return 'check_failed';
    default:
      return 'working';
  }
}

export function goalSetView(set: StoredGoalSet, phase: GoalPhase): GoalSetView {
  const { check: _check, checkedTurnId: _turn, restricted: _restricted, ...view } = set;
  void [_check, _turn, _restricted];
  return { ...view, phase };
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
 * A meta file written before goals were titles: a goal's `text` is its title (or the judge's title for
 * a prose goal), `needs_you` marks are open, and the strictness, cadences, rulings count and stall
 * counters are dropped. A set ruled impossible is dropped whole: the log keeps its history. Runs on
 * every read until the file is next written.
 */
export function migrateGoalSet(raw: Record<string, unknown>): Record<string, unknown> {
  const { goalSet, ...rest } = raw;
  for (const key of PRE_SET_KEYS) delete rest[key];
  if (typeof goalSet !== 'object' || goalSet === null) return rest;
  const old = goalSet as Record<string, unknown>;
  if (!('strictness' in old)) {
    const { askId: _ask, ...current } = old;
    void _ask;
    return { ...rest, goalSet: current };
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
