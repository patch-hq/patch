import {
  SNOOZE_UNTIL_COMPLETE,
  count,
  errorCopy,
  isReservedSpecialThread,
  needsGoal,
  snoozeChoices,
  type SnoozeChoice,
  type SnoozeGoalDeps,
} from '@patch/wire';
import { submitChange } from '../changes/submit.js';
import type { ChatRow } from '../chat/row.js';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';
import { usePreference, requirePreferences } from '../stores/preferencesStore.js';

export type SnoozeStep = 'list' | 'custom' | 'goal';

export const SNOOZE_TITLES: Record<SnoozeStep, string> = {
  list: 'Snooze',
  custom: 'Pick a time',
  goal: 'Set goal to snooze',
};

/** What the Snooze sheet is open for (spec/14 § Snooze sheet). */
export type SnoozeTarget =
  | { kind: 'chat'; chatId: string }
  | { kind: 'chats'; chatIds: string[] }
  | { kind: 'project'; folder: string; hostId: string; name: string };

/**
 * Every chat a project snooze reaches: the project's chats that are not special threads and not
 * archived or deleted (snoozed and pinned ones included), newest first.
 */
export function chatsInProject(all: readonly ChatRow[], folder: string, hostId: string): ChatRow[] {
  return all
    .filter(
      (c) =>
        c.folder === folder &&
        c.hostId === hostId &&
        !isReservedSpecialThread(c.chatId) &&
        c.status !== 'archived' &&
        c.status !== 'deleted',
    )
    .sort((a, b) => b.lastUpdated - a.lastUpdated || (a.chatId < b.chatId ? -1 : 1));
}

/** The chats a target names, from the roster as it stands. */
export function snoozeTargetRows(chats: Record<string, ChatRow>, target: SnoozeTarget): ChatRow[] {
  if (target.kind === 'project')
    return chatsInProject(Object.values(chats), target.folder, target.hostId);
  const ids = target.kind === 'chat' ? [target.chatId] : target.chatIds;
  return ids.flatMap((id) => (chats[id] ? [chats[id]] : []));
}

/** What the sheet says it is snoozing, and whether the request is one chat or a set. */
export function describeSnoozeTarget(
  target: SnoozeTarget,
  rows: readonly ChatRow[],
  titleOf: (row: ChatRow) => string,
): { name: string; subtitle: string; scope: 'chat' | 'set'; single: ChatRow | null } {
  if (target.kind === 'chat') {
    const single = rows[0] ?? null;
    const name = single ? titleOf(single) : '';
    return { name, subtitle: name, scope: 'chat', single };
  }
  const chats = count(rows.length, 'chat');
  return target.kind === 'project'
    ? { name: target.name, subtitle: `${target.name} · ${chats}`, scope: 'set', single: null }
    : { name: chats, subtitle: chats, scope: 'set', single: null };
}

function hours(p: { snoozeMorningHour: number; snoozeEveningHour: number }) {
  return { morningHour: p.snoozeMorningHour, eveningHour: p.snoozeEveningHour };
}

/** The sheet's rows at the account's morning and evening hours; drawn again when the hours change. */
export function useSnoozeChoices(): SnoozeChoice[] {
  return snoozeChoices(hours(usePreference((p) => p)));
}

/**
 * Act on a chosen row as it resolves now, not as it was drawn: "Until done" on a chat with
 * nothing to wait on needs a goal first. A row no longer offered is said so.
 */
export function chooseSnooze(
  id: SnoozeChoice['id'],
  row: ChatRow | null,
  to: { onPick(until: number): void; onGoal(): void },
): void {
  const fresh = snoozeChoices(hours(requirePreferences())).find((c) => c.id === id);
  if (!fresh) return platform().toast.error(errorCopy.title('timeInPast'));
  if (fresh.until === SNOOZE_UNTIL_COMPLETE && row && needsGoal(row)) to.onGoal();
  else to.onPick(fresh.until);
}

/** A custom time that cannot be snoozed to; `title` is the copy the surface shows. */
export class CustomSnoozeError extends Error {
  constructor(
    readonly title: 'chooseTime' | 'timeInPast',
    message: string,
  ) {
    super(message);
  }
}

/** Parses a typed local `YYYY-MM-DD HH:mm` (or the picker's `T` form); throws on malformed, impossible or past input. */
export function parseCustomSnooze(text: string, now: number = Date.now()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) throw new CustomSnoozeError('chooseTime', 'enter a date and time as YYYY-MM-DD HH:mm');
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (at.getMonth() !== mo - 1 || at.getDate() !== d || h > 23 || mi > 59) {
    throw new CustomSnoozeError('chooseTime', 'that date or time does not exist');
  }
  if (at.getTime() <= now) throw new CustomSnoozeError('timeInPast', 'pick a time in the future');
  return at.getTime();
}

/** Snoozes to a typed custom time, or says why it can't. */
export function submitCustomSnooze(text: string, onPick: (until: number) => void): void {
  let until: number;
  try {
    until = parseCustomSnooze(text);
  } catch (e) {
    const err = e as CustomSnoozeError;
    return platform().toast.error(errorCopy.title(err.title), { detail: err });
  }
  onPick(until);
}

/** What a snooze needs of its surface: the toast with Undo, and moving off the chat being put away. */
export function snoozeDeps(surface: {
  toast(title: string, undo: () => void): void;
  leave(chatIds: string[]): void;
}): SnoozeGoalDeps {
  return {
    request: (chatId, until, setId, waitForSet) =>
      waitForSet
        ? api.snoozeChat(chatId, until, setId, true)
        : submitChange('chat.snooze', {
            chatId,
            snoozedUntil: until,
            ...(setId !== undefined ? { setId } : {}),
          }),
    toast: surface.toast,
    error: (title, detail) => platform().toast.error(title, { detail }),
    leave: surface.leave,
    setGoal: (chatId, goals) => api.setGoal(chatId, goals),
  };
}
