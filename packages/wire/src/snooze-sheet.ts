// The snooze sheet's rules (spec/04 § Snooze, spec/14 § Snooze sheet), shared
// by the web and Android sheets so they offer the same rows and apply them the
// same way. Pure: each surface supplies the store, the request and the toast.

import { errorCopy, type ErrorTitle } from './error-copy.js';
import type { GoalSetInput } from './goals.js';
import { SNOOZE_UNTIL_COMPLETE } from './snooze.js';
import { formatWakeAt } from './snooze-format.js';

const MINUTE = 60_000;

/** Choices closer than this to an earlier one say the same thing (Next week on a Sunday is Tomorrow morning). */
const SAME_MOMENT = 15 * MINUTE;

export interface SnoozeHours {
  morningHour: number;
  eveningHour: number;
}

export interface SnoozeChoice {
  id: 'until-done' | '30-minutes' | '1-hour' | 'evening' | 'tomorrow-morning' | 'next-week';
  label: string;
  /** The absolute wake time, resolved at `now`; `SNOOZE_UNTIL_COMPLETE` for "Until done". */
  until: number;
  /** The right-hand text of the row. */
  detail: string;
}

function atHour(now: number, daysAhead: number, hour: number): number {
  const at = new Date(now);
  at.setDate(at.getDate() + daysAhead);
  at.setHours(hour, 0, 0, 0);
  return at.getTime();
}

/** The rows of the sheet: "Until done", then each time that is not the same moment as an earlier one. */
export function snoozeChoices(
  { morningHour, eveningHour }: SnoozeHours,
  now: number = Date.now(),
): SnoozeChoice[] {
  const evening = atHour(now, 0, eveningHour);
  const toMonday = (8 - new Date(now).getDay()) % 7 || 7;
  const timed: Array<Omit<SnoozeChoice, 'detail'>> = [
    { id: '30-minutes', label: '30 minutes', until: now + 30 * MINUTE },
    { id: '1-hour', label: '1 hour', until: now + 60 * MINUTE },
    ...(evening > now ? [{ id: 'evening' as const, label: 'This evening', until: evening }] : []),
    { id: 'tomorrow-morning', label: 'Tomorrow morning', until: atHour(now, 1, morningHour) },
    { id: 'next-week', label: 'Next week', until: atHour(now, toMonday, morningHour) },
  ];
  const distinct = timed.filter((c, i) =>
    timed.slice(0, i).every((k) => Math.abs(k.until - c.until) >= SAME_MOMENT),
  );
  return [
    {
      id: 'until-done',
      label: 'Until done',
      until: SNOOZE_UNTIL_COMPLETE,
      detail: 'turns, goals and agents complete',
    },
    ...distinct.map((c) => ({ ...c, detail: formatWakeAt(c.until, now) })),
  ];
}

/** What the host can see of a chat's own work; the rows of both surfaces satisfy it. */
export interface SnoozeRow {
  chatId: string;
  snoozedUntil: number | null;
  goalSet?: unknown;
  chatStatus?: { state: string } | undefined;
  runningAgents?: number | null | undefined;
  pendingWake?: { every?: number | undefined } | null | undefined;
}

function holdsWork(row: SnoozeRow): boolean {
  return (
    row.chatStatus?.state === 'running' ||
    (row.runningAgents ?? 0) > 0 ||
    (!!row.pendingWake && row.pendingWake.every === undefined)
  );
}

/** "Until done" needs something to wait on: a goal is drafted only for a chat with no goal and no running work. */
export function needsGoal(row: SnoozeRow): boolean {
  return !row.goalSet && !holdsWork(row);
}

export interface SnoozeDeps {
  /** Show a chat's new wake time at once, before the host has confirmed it. */
  setLocal(chatId: string, until: number | null): void;
  request(
    chatId: string,
    until: number | null,
    setId?: string,
    waitForSet?: boolean,
  ): Promise<unknown>;
  toast(title: string, undo: () => void): void;
  error(title: ErrorTitle, detail: string): void;
  /** Move the user off any open chat that is about to leave the list. */
  leave(chatIds: string[]): void;
}

export interface SnoozeGoalDeps extends SnoozeDeps {
  /** Set the chat's goals; rejects if the host refuses. */
  setGoal(chatId: string, goals: GoalSetInput): Promise<unknown>;
}

export interface SnoozeRequest {
  targets: readonly SnoozeRow[];
  until: number;
  /** The chat's or project's name, for the toast. */
  name: string;
  /** A project or a selection: until-done waits for the whole set. */
  scope: 'chat' | 'set';
}

function newSetId(): string {
  return `set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Snooze every target: flip them locally, ask the host for each, put a chat back
 * and say so if the host refuses, and toast with an Undo that restores each
 * chat's previous wake time. A set until-done goes busy chats first, one at a
 * time, so the host sees a busy set before an idle chat joins it.
 */
export async function runSnooze(deps: SnoozeDeps, req: SnoozeRequest): Promise<void> {
  const { targets, until, name, scope } = req;
  const setId = newSetId();
  const waitForSet = scope === 'set' && until === SNOOZE_UNTIL_COMPLETE;
  const previous = new Map(targets.map((c) => [c.chatId, c.snoozedUntil]));

  deps.leave(targets.map((c) => c.chatId));
  for (const c of targets) deps.setLocal(c.chatId, until);
  deps.toast(`${name} snoozed until ${formatWakeAt(until)}`, () => {
    for (const c of targets) {
      const was = previous.get(c.chatId) ?? null;
      const restore = was !== null && was > Date.now() ? was : null;
      deps.setLocal(c.chatId, restore);
      deps.request(c.chatId, restore).catch((e: Error) => {
        deps.setLocal(c.chatId, until);
        deps.error(errorCopy.failed('unsnooze'), e.message);
      });
    }
  });

  const send = (c: SnoozeRow): Promise<void> =>
    deps.request(c.chatId, until, setId, waitForSet).then(undefined, (e: Error) => {
      deps.setLocal(c.chatId, previous.get(c.chatId) ?? null);
      deps.error(errorCopy.failed('snooze'), e.message);
    });
  if (waitForSet) {
    for (const c of [...targets].sort((a, b) => Number(holdsWork(b)) - Number(holdsWork(a)))) {
      await send(c);
    }
  } else {
    await Promise.all(targets.map(send));
  }
}

/** Set the goal, then snooze until done: the host only waits on a goal it already has. */
export async function snoozeWithGoal(
  deps: SnoozeGoalDeps,
  row: SnoozeRow,
  goals: GoalSetInput,
  name: string,
): Promise<void> {
  try {
    await deps.setGoal(row.chatId, goals);
  } catch (e) {
    deps.error(errorCopy.failed('set goal'), (e as Error).message);
    return;
  }
  await runSnooze(deps, { targets: [row], until: SNOOZE_UNTIL_COMPLETE, name, scope: 'chat' });
}

/** "Snooze until done" from a menu: at once, or on the sheet's goal step for a chat with nothing to wait on. */
export function snoozeUntilDone(
  deps: SnoozeDeps,
  row: SnoozeRow,
  name: string,
  askGoal: () => void,
): void {
  if (needsGoal(row)) askGoal();
  else void runSnooze(deps, { targets: [row], until: SNOOZE_UNTIL_COMPLETE, name, scope: 'chat' });
}
