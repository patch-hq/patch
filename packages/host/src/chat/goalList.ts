import { randomUUID } from 'node:crypto';
import type { GoalItemView, GoalView } from '@patch/wire';
import { currentGoal, goalOpen, settleSet, type StoredGoalSet } from './goalSet.js';

/** One entry of the list an agent keeps with its to-do tool. */
export interface ListEntry {
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

const STATUSES: ReadonlySet<unknown> = new Set(['pending', 'in_progress', 'completed']);

/** The list a to-do tool call carries, or null when its arguments are not one. */
export function listOf(args: unknown): ListEntry[] | null {
  const raw = (args as { todos?: unknown } | null | undefined)?.todos;
  if (!Array.isArray(raw)) return null;
  const list: ListEntry[] = [];
  for (const entry of raw as Array<{ content?: unknown; status?: unknown } | null>) {
    const { content, status } = entry ?? {};
    if (typeof content !== 'string' || content.trim() === '' || !STATUSES.has(status)) return null;
    list.push({ text: content.trim(), status: status as ListEntry['status'] });
  }
  return list;
}

const fresh = (now: number): StoredGoalSet => ({
  goals: [],
  current: 0,
  startedAt: now,
  lastCheck: null,
  check: null,
  checkedTurnId: null,
});

const asStep = (step: GoalView, status: ListEntry['status']): GoalView => {
  const { said: _said, ...rest } = step;
  void _said;
  return status === 'completed' && !step.complete ? { ...rest, said: true } : rest;
};

const asItem = (item: GoalItemView, status: ListEntry['status']): GoalItemView => {
  const { doing: _doing, ...rest } = item;
  void _doing;
  const mark = status === 'completed' ? 'done' : 'open';
  return {
    ...rest,
    mark,
    note: mark === item.mark ? item.note : '',
    ...(status === 'in_progress' ? { doing: true as const } : {}),
  };
};

/** Where new lines go among `lines`: after the line the entry before them is, or at the end. */
function place<T extends { id: string }>(
  lines: readonly T[],
  entries: ReadonlyArray<{ id: string; line?: T }>,
): T[] {
  const out = [...lines];
  const first = entries.find((e) => lines.some((l) => l.id === e.id));
  let at = first ? lines.findIndex((l) => l.id === first.id) : lines.length;
  for (const { id, line } of entries) {
    if (line === undefined) at = Math.max(at, out.findIndex((l) => l.id === id) + 1);
    else out.splice(at++, 0, line);
  }
  return out;
}

/**
 * The goal after the agent wrote its own list, which is always the whole of it. An entry that is
 * already a line of the goal marks that line; any other is a new one, beside the agent's own steps,
 * or under the step being worked on when a person or a job set the steps. What the agent once listed,
 * has not finished and no longer lists goes. Null when nothing is left.
 */
export function withList(
  prev: StoredGoalSet | null,
  list: readonly ListEntry[],
  now: number,
): StoredGoalSet | null {
  const set = prev && goalOpen(prev) ? prev : fresh(now);
  const listed = new Set(set.listed ?? []);
  const at = currentGoal(set) ?? set.goals.at(-1);
  const own = at === undefined || listed.has(at.id);

  const open = new Map<string, string[]>();
  const closed = new Map<string, string[]>();
  const offer = (to: typeof open, text: string, id: string) =>
    to.set(text, [...(to.get(text) ?? []), id]);
  for (const step of set.goals) {
    offer(step.complete ? closed : open, step.title, step.id);
    for (const item of step.items) offer(step.complete ? closed : open, item.text, item.id);
  }
  const entries = list.map(({ text, status }) => {
    const known =
      open.get(text)?.shift() ?? (status === 'completed' ? closed.get(text)?.shift() : undefined);
    return { id: known ?? randomUUID(), text, status, known: known !== undefined };
  });
  const status = new Map(entries.map((e) => [e.id, e.status]));
  const stays = (id: string, done: boolean) => done || status.has(id) || !listed.has(id);

  const added = entries.map(({ id, text, status: is, known }) => {
    if (known) return { id };
    listed.add(id);
    const step = { id, title: text, instructions: '', items: [], judgeChatId: null };
    const item = { id, text, mark: 'open' as const, note: '', depth: 1 };
    return { id, step: asStep({ ...step, complete: false }, is), item: asItem(item, is) };
  });
  const steps = set.goals.map((step): GoalView => {
    const items = step.items
      .filter((i) => stays(i.id, i.mark === 'done'))
      .map((i) => (status.has(i.id) ? asItem(i, status.get(i.id)!) : i));
    const marked = status.has(step.id) ? asStep(step, status.get(step.id)!) : step;
    if (own || step !== at) return { ...marked, items };
    return {
      ...marked,
      items: place(
        items,
        added.map(({ id, item }) => ({ id, ...(item ? { line: item } : {}) })),
      ),
    };
  });
  const goals = (
    own
      ? place(
          steps,
          added.map(({ id, step }) => ({ id, ...(step ? { line: step } : {}) })),
        )
      : steps
  ).filter(
    (g) => stays(g.id, g.complete || g.said === true) || g.items.some((i) => !listed.has(i.id)),
  );
  if (goals.length === 0) return null;
  const ids = new Set(goals.flatMap((g) => [g.id, ...g.items.map((i) => i.id)]));
  return settleSet({ ...set, goals, listed: [...listed].filter((id) => ids.has(id)) }, now);
}
