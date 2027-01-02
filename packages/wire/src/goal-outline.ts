import { goalStep, goalUnderReview, stepDone } from './goals.js';
import type { GoalInput, GoalItemView, GoalSetInput, GoalSetView, GoalView } from './goals.js';

// The goal as an outline of lines, and every edit to one (spec/14 § Goal): shared by web and phone.
// Ids are supplied by the caller, which keeps every function here pure.

/** A line being edited. `done` is set only once a person ticks or unticks it. */
export interface GoalLine {
  id: string;
  text: string;
  /** 0 is a step; each level under it is one more. */
  depth: number;
  done?: boolean;
}
export type GoalLines = readonly GoalLine[];

/** What a line's mark shows. */
export type GoalLineState = 'todo' | 'working' | 'reviewing' | 'waiting' | 'done';

const firstLine = (id: string): GoalLine => ({ id, text: '', depth: 0 });

/** The lines of a goal as it stands. */
export function goalLines(source: GoalSetInput | GoalSetView | null): GoalLine[] {
  return (source?.goals ?? []).flatMap((g) => [
    { id: g.id, text: g.title, depth: 0 },
    ...g.items.map((i) => ({ id: i.id, text: i.text, depth: i.depth ?? 1 })),
  ]);
}

/** The request the lines make: blank lines dropped with nothing lost under them, or null when none is left. */
export function goalInput(lines: GoalLines): GoalSetInput | null {
  const goals: GoalInput[] = [];
  for (const { id, text, depth, done } of lines) {
    const said = text.trim();
    if (said === '') continue;
    const state = done === undefined ? {} : { done };
    const step = goals.at(-1);
    if (depth === 0 || step === undefined) {
      goals.push({ id, title: said, instructions: '', items: [], ...state });
    } else {
      const above = step.items.at(-1)?.depth ?? 0;
      step.items.push({ id, text: said, depth: Math.min(depth, above + 1), ...state });
    }
  }
  return goals.length === 0 ? null : { goals };
}

/** Whether a request says anything a host from before the outline would drop (`GOAL_OUTLINE_PROTOCOL`). */
export const isOutline = (input: GoalSetInput | null): boolean =>
  input !== null &&
  input.goals.some(
    (g) => g.done !== undefined || g.items.some((i) => (i.depth ?? 1) > 1 || i.done !== undefined),
  );

/** What a line is follows its id, whatever its text becomes; only a person's tick changes it. */
function editedStep(step: GoalInput, prev: GoalView | undefined): GoalView {
  const before = new Map((prev?.items ?? []).map((i) => [i.id, i]));
  const items = step.items.map((item): GoalItemView => {
    const old = before.get(item.id);
    const depth = item.depth ?? old?.depth;
    const mark = item.done === undefined ? (old?.mark ?? 'open') : item.done ? 'done' : 'open';
    return {
      id: item.id,
      text: item.text,
      mark,
      note: old?.note ?? '',
      ...(depth !== undefined ? { depth } : {}),
      ...(old?.doing && mark === 'open' ? { doing: true as const } : {}),
    };
  });
  return {
    id: step.id,
    title: step.title,
    instructions: '',
    items,
    judgeChatId: prev?.judgeChatId ?? null,
    complete: step.done ?? prev?.complete ?? false,
    ...(step.done === undefined && prev?.said ? { said: true as const } : {}),
  };
}

/** The steps an edit makes of the ones there were. */
export function editedSteps(prev: readonly GoalView[], input: GoalSetInput): GoalView[] {
  const before = new Map(prev.map((g) => [g.id, g]));
  return input.goals.map((g) => editedStep(g, before.get(g.id)));
}

/** The index of the first step not done: the one being worked on, or past the last. */
export function stepsDoneTo(goals: readonly GoalView[]): number {
  const next = goals.findIndex((g) => !stepDone(g));
  return next === -1 ? goals.length : next;
}

/** The goal as it reads with an edit made, before its host has said so. */
export function editedGoal(set: GoalSetView | null, input: GoalSetInput, at: number): GoalSetView {
  const goals = editedSteps(set?.goals ?? [], input);
  const { endedAt, ...kept } = set ?? {
    startedAt: at,
    lastCheck: null,
    phase: 'working' as const,
    endedAt: undefined,
  };
  const current = stepsDoneTo(goals);
  if (goals.every((g) => g.complete))
    return { ...kept, goals, current, phase: 'complete', endedAt: endedAt ?? at };
  return { ...kept, goals, current, phase: kept.phase === 'complete' ? 'working' : kept.phase };
}

const sameLine = (a: GoalLine | undefined, b: GoalLine | undefined): boolean =>
  a?.id === b?.id && a?.text === b?.text && a?.depth === b?.depth && a?.done === b?.done;

export const sameLines = (a: GoalLines, b: GoalLines): boolean =>
  a.length === b.length && a.every((line, i) => sameLine(line, b[i]));

/** One past the last line under line `at`. */
function endOf(lines: GoalLines, at: number): number {
  let end = at + 1;
  while (end < lines.length && lines[end]!.depth > lines[at]!.depth) end += 1;
  return end;
}

function change(lines: GoalLines, id: string, edit: (line: GoalLine) => GoalLine): GoalLine[] {
  return lines.map((line) => (line.id === id ? edit(line) : line));
}

export const setLineText = (lines: GoalLines, id: string, text: string): GoalLine[] =>
  change(lines, id, (line) => ({ ...line, text }));

/** Breaks a line in pieces: the first stays, and the rest follow as its own first lines under it, or beside it when it has none. */
export function splitLine(
  lines: GoalLines,
  id: string,
  pieces: readonly string[],
  newId: () => string,
): { lines: GoalLine[]; focus: string } {
  const at = lines.findIndex((line) => line.id === id);
  const line = lines[at]!;
  // A break before the first letter opens a line above: the text stays the line it was.
  if (pieces.length === 2 && pieces[0] === '' && line.text !== '') {
    const above = { id: newId(), text: '', depth: line.depth };
    const own = { ...line, text: pieces[1]! };
    return { lines: [...lines.slice(0, at), above, own, ...lines.slice(at + 1)], focus: id };
  }
  const depth = endOf(lines, at) > at + 1 ? line.depth + 1 : line.depth;
  const added = pieces.slice(1).map((text): GoalLine => ({ id: newId(), text, depth }));
  return {
    lines: [...lines.slice(0, at), { ...line, text: pieces[0]! }, ...added, ...lines.slice(at + 1)],
    focus: added.at(-1)?.id ?? id,
  };
}

/** The text a phone's keyboard left in a line: every line break it put in starts a new line. A break that was already there stays. */
export function typeInLine(
  lines: GoalLines,
  id: string,
  text: string,
  newId: () => string,
): { lines: GoalLine[]; focus: string } {
  const was = lines.find((line) => line.id === id)!.text;
  let start = 0;
  while (start < Math.min(was.length, text.length) && was[start] === text[start]) start += 1;
  let end = 0;
  const room = Math.min(was.length, text.length) - start;
  while (end < room && was[was.length - 1 - end] === text[text.length - 1 - end]) end += 1;
  const put = text.slice(start, text.length - end).split('\n');
  const pieces = put.map(
    (piece, i) =>
      (i === 0 ? text.slice(0, start) : '') +
      piece +
      (i === put.length - 1 ? text.slice(text.length - end) : ''),
  );
  return splitLine(lines, id, pieces, newId);
}

/** Moves a line, and everything under it, a level in or out. Unchanged when it has nowhere to go. */
export function shiftLine(lines: GoalLines, id: string, by: -1 | 1): GoalLines {
  const at = lines.findIndex((line) => line.id === id);
  const depth = lines[at]!.depth + by;
  const above = lines[at - 1]?.depth ?? -1;
  if (depth < 0 || depth > above + 1) return lines;
  const end = endOf(lines, at);
  return lines.map((line, i) => (i >= at && i < end ? { ...line, depth: line.depth + by } : line));
}

/** Takes a line out; what was under it moves out a level. The last line left is emptied instead. */
export function removeLine(lines: GoalLines, id: string): { lines: GoalLine[]; focus: string } {
  const at = lines.findIndex((line) => line.id === id);
  if (lines.length === 1) return { lines: [firstLine(id)], focus: id };
  const end = endOf(lines, at);
  const left = lines.flatMap((line, i) =>
    i === at ? [] : i > at && i < end ? [{ ...line, depth: line.depth - 1 }] : [line],
  );
  return { lines: left, focus: left[Math.max(0, at - 1)]!.id };
}

/** Ticks a line and what is under it, or unticks it and what it is under. */
export function tickLine(lines: GoalLines, id: string, done: boolean): GoalLine[] {
  const at = lines.findIndex((line) => line.id === id);
  const end = done ? endOf(lines, at) : at + 1;
  const ticked = new Set(lines.slice(at, end).map((line) => line.id));
  if (!done) {
    let { depth } = lines[at]!;
    for (let i = at - 1; i >= 0 && depth > 0; i -= 1) {
      if (lines[i]!.depth >= depth) continue;
      depth = lines[i]!.depth;
      ticked.add(lines[i]!.id);
    }
  }
  return lines.map((line) => (ticked.has(line.id) ? { ...line, done } : line));
}

/**
 * The person's edit carried onto a goal that changed while they made it. A line they did not touch
 * is as the goal now has it; one the goal gained goes after the line it follows there; one the goal
 * lost goes, unless they had changed it.
 */
export function rebaseLines(base: GoalLines, now: GoalLines, edited: GoalLines): GoalLines {
  if (sameLines(base, now)) return edited;
  const was = new Map(base.map((line) => [line.id, line]));
  const is = new Map(now.map((line) => [line.id, line]));
  const kept = edited.flatMap((line): GoalLine[] => {
    const before = was.get(line.id);
    const current = is.get(line.id);
    if (before === undefined) return [line];
    const touched = !sameLine(before, line);
    if (current === undefined) return touched ? [line] : [];
    return [touched ? line : current];
  });
  let after = -1;
  for (const line of now) {
    const at = kept.findIndex((k) => k.id === line.id);
    if (at !== -1) after = at;
    else if (!was.has(line.id)) kept.splice(++after, 0, line);
  }
  return kept;
}

/** The goal with one more step at its end. */
export function goalWithStep(set: GoalSetView | null, id: string, text: string): GoalSetInput {
  return goalInput([...goalLines(set), { id, text, depth: 0 }])!;
}

/** What each line's mark shows, by id. A line a person ticked or unticked and has not sent is drawn by its own `done`. */
export function goalLineStates(set: GoalSetView | null): Map<string, GoalLineState> {
  const states = new Map<string, GoalLineState>();
  if (set === null) return states;
  const review = goalUnderReview(set);
  const current = goalStep(set);
  for (const [i, step] of set.goals.entries()) {
    const reviewing = set.reviewing === true && i >= review.from && i < review.to;
    const live = step === current && set.phase !== 'complete';
    states.set(
      step.id,
      reviewing
        ? 'reviewing'
        : stepDone(step)
          ? 'done'
          : !live
            ? 'todo'
            : set.phase === 'waiting'
              ? 'waiting'
              : 'working',
    );
    for (const item of step.items) {
      states.set(item.id, item.mark === 'done' ? 'done' : live && item.doing ? 'working' : 'todo');
    }
  }
  return states;
}

/** What the last review said of the current step: what to change, or what it waits for. */
export function goalNote(
  set: GoalSetView,
): { label: string; text: string; judgeChatId: string | null } | null {
  const { lastCheck } = set;
  // Once the agent has moved past the step, what was said of it is answered.
  if (goalUnderReview(set).from !== set.current) return null;
  if (set.phase === 'complete' || set.reviewing || lastCheck?.message === undefined) return null;
  const { judgeChatId } = goalStep(set);
  if (lastCheck.result === 'not_complete')
    return { label: 'Changes needed:', text: lastCheck.message, judgeChatId };
  if (set.phase === 'waiting')
    return { label: goalWaitLabel(set), text: lastCheck.message, judgeChatId: null };
  return null;
}

const goalWaitLabel = (set: Pick<GoalSetView, 'waitingForYou'>): string =>
  set.waitingForYou ? 'Waiting for you:' : 'Waiting:';
