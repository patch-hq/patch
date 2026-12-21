// The snooze sheet's rules (spec/04 § Snooze, spec/14 § Snooze sheet), shared
// by the web and Android sheets so they offer the same rows and apply them the
// same way. Pure: each surface supplies the store, the request and the toast.

import { errorCopy, type ErrorTitle } from './error-copy.js';
import { formatWakeAt } from './snooze-format.js';

const MINUTE = 60_000;

/** Choices closer than this to an earlier one say the same thing (Next week on a Sunday is Tomorrow morning). */
const SAME_MOMENT = 15 * MINUTE;

export interface SnoozeHours {
  morningHour: number;
  eveningHour: number;
}

export interface SnoozeChoice {
  id: '30-minutes' | '1-hour' | 'evening' | 'tomorrow-morning' | 'next-week';
  label: string;
  /** The absolute wake time, resolved at `now`. */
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

/** The rows of the sheet: each time that is not the same moment as an earlier one. */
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
  return distinct.map((c) => ({ ...c, detail: formatWakeAt(c.until, now) }));
}

/** What the sheet needs of a chat. */
export interface SnoozeRow {
  chatId: string;
  snoozedUntil: number | null;
}

export interface SnoozeDeps {
  request(chatId: string, until: number | null, setId?: string): Promise<unknown>;
  toast(title: string, undo: () => void): void;
  error(title: ErrorTitle, detail: string): void;
  /** Move the user off any open chat that is about to leave the list. */
  leave(chatIds: string[]): void;
}

export interface SnoozeRequest {
  targets: readonly SnoozeRow[];
  until: number;
  /** The chat's or project's name, for the toast. */
  name: string;
}

function newSetId(): string {
  return `set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Snooze every target: ask for each, say so if one is refused, and toast with an Undo that restores
 * each chat's previous wake time.
 */
export async function runSnooze(deps: SnoozeDeps, req: SnoozeRequest): Promise<void> {
  const { targets, until, name } = req;
  const setId = newSetId();
  const previous = new Map(targets.map((c) => [c.chatId, c.snoozedUntil]));

  deps.leave(targets.map((c) => c.chatId));
  deps.toast(`${name} snoozed until ${formatWakeAt(until)}`, () => {
    for (const c of targets) {
      const was = previous.get(c.chatId) ?? null;
      const restore = was !== null && was > Date.now() ? was : null;
      deps.request(c.chatId, restore).catch((e: Error) => {
        deps.error(errorCopy.failed('unsnooze'), e.message);
      });
    }
  });

  await Promise.all(
    targets.map((c) =>
      deps.request(c.chatId, until, setId).then(undefined, (e: Error) => {
        deps.error(errorCopy.failed('snooze'), e.message);
      }),
    ),
  );
}
