import { randomUUID } from 'node:crypto';
import { type GoalItemView, type GoalMark, type GoalView } from '@patch/wire';
import { MAX_ASKS_PER_GOAL, settleSet, type StoredGoalSet } from './goalSet.js';

/** Rulings in a row that change no mark before the user is asked. */
const STALL_RULINGS = 3;

/** One item of a ruling. A checklist goal's items are named by `id`; a prose goal's judge adds its own with `text`. */
export interface RulingItem {
  id?: string;
  text?: string;
  mark: GoalMark;
  note: string;
}

export interface Ruling {
  items: RulingItem[];
  /** What the agent is told to do next. */
  reason: string;
  title?: string;
  needsYou: string[];
  impossible?: string;
  ask?: string;
  onTrack?: 'on_track' | 'off_track';
  /** Present with `onTrack`. */
  onTrackReason?: string;
}

export type Outcome =
  | { kind: 'met' }
  | { kind: 'impossible'; reason: string }
  | { kind: 'needs_you'; lines: string[] }
  | { kind: 'stalled'; lines: string[] }
  | { kind: 'ask'; question: string }
  | { kind: 'continue' };

export interface Ruled {
  set: StoredGoalSet;
  outcome: Outcome;
  /** The goal that was ruled on, as it stands after the marks. */
  goal: GoalView;
  index: number;
  /** The question the agent has just answered, if one was pending. */
  answered: string | null;
}

const marksOf = (goal: GoalView) => goal.items.map((i) => `${i.id}:${i.mark}`).join('|');

function applyItems(goal: GoalView, ruling: Ruling): GoalView | string {
  const items = [...goal.items];
  for (const given of ruling.items) {
    const at = items.findIndex((i) => i.id === given.id);
    if (at !== -1) {
      items[at] = { ...items[at]!, mark: given.mark, note: given.note };
    } else if (goal.kind === 'prose' && given.id === undefined && given.text) {
      items.push({
        id: randomUUID(),
        text: given.text,
        source: 'judge',
        mark: given.mark,
        note: given.note,
      });
    } else {
      return `the ruling names an item that is not on the goal: ${given.id ?? given.text}`;
    }
  }
  if (items.length === 0) return 'the ruling has no items';
  return { ...goal, title: goal.kind === 'prose' ? (ruling.title ?? goal.title) : null, items };
}

function pendingLines(items: GoalItemView[], ruling: Ruling): string[] {
  if (ruling.needsYou.length > 0) return ruling.needsYou;
  return items.filter((i) => i.mark === 'needs_you').map((i) => i.note || i.text);
}

function outcomeOf(
  ruled: GoalView,
  ruling: Ruling,
  set: StoredGoalSet,
  unchanged: boolean,
): Outcome {
  const lines = pendingLines(ruled.items, ruling);
  if (ruling.ask !== undefined && set.asks < MAX_ASKS_PER_GOAL) {
    return { kind: 'ask', question: ruling.ask };
  }
  if (ruling.impossible !== undefined) return { kind: 'impossible', reason: ruling.impossible };
  if (ruled.items.every((i) => i.mark === 'done')) return { kind: 'met' };
  if (lines.length > 0) return { kind: 'needs_you', lines };
  if (unchanged && set.stalled + 1 >= STALL_RULINGS) {
    return {
      kind: 'stalled',
      lines: ruled.items.filter((i) => i.mark !== 'done').map((i) => i.text),
    };
  }
  return { kind: 'continue' };
}

/** What a ruling does to the set, or why it cannot be applied. Pure: the caller persists and acts. */
export function applyRuling(
  set: StoredGoalSet,
  ruling: Ruling,
  now: number,
): Ruled | { error: string } {
  const index = set.current;
  const goal = set.goals[index];
  if (!goal) return { error: 'the goal set has ended' };
  const ruled = applyItems(goal, ruling);
  if (typeof ruled === 'string') return { error: ruled };
  const unchanged = marksOf(ruled) === marksOf(goal);
  const outcome = outcomeOf(ruled, ruling, set, unchanged);
  const done: GoalView =
    outcome.kind === 'met'
      ? { ...ruled, outcome: 'met' }
      : outcome.kind === 'impossible'
        ? { ...ruled, outcome: 'impossible' }
        : ruled;
  const advancing = outcome.kind === 'met' || outcome.kind === 'impossible';
  const checkedIn = ruling.onTrack !== undefined;
  const next = settleSet(
    {
      ...set,
      goals: set.goals.map((g, i) => (i === index ? done : g)),
      checks: set.checks + 1,
      sinceCheckIn: checkedIn ? 0 : set.sinceCheckIn + 1,
      lastCheckInAt: checkedIn ? now : set.lastCheckInAt,
      stalled: advancing || outcome.kind === 'stalled' || !unchanged ? 0 : set.stalled + 1,
      asks: advancing ? 0 : set.asks + (outcome.kind === 'ask' ? 1 : 0),
      ask: outcome.kind === 'ask' ? outcome.question : null,
    },
    now,
  );
  return { set: next, outcome, goal: done, index, answered: set.ask };
}
