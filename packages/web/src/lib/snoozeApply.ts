// Applying a snooze (spec/04 § Snooze, spec/14 § Snooze sheet): the absolute
// wake time is resolved by the caller at confirm time; each chat flips
// optimistically, reverts with a toast if the host refuses, and the open chat
// moves on the way archive does. Undo puts every chat's previous wake time back.

import type { NavigateFunction } from 'react-router-dom';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { navigateAfterArchive } from './archiveNav.js';
import { SNOOZE_UNTIL_COMPLETE, isSnoozeUntilComplete, errorCopy } from '@patch/wire';
import { formatWakeAt } from './snoozePresets.js';
import { deriveChatTitle } from './chatTitle.js';
import { stripMarkdown } from './stripMarkdown.js';
import type { ChatRow } from '../stores/types.js';
import { isRunning } from '../stores/types.js';
import { count } from '@patch/wire';

export function newSnoozeSetId(): string {
  return `set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The second line of the confirmation toast, or null when nothing keeps running. */
export function runningToastLine(running: number, isProject: boolean): string | null {
  if (running === 0) return null;
  if (!isProject) return 'Running in background';
  return `${count(running, 'chat')} running in background`;
}

export function applySnooze(opts: {
  targets: ChatRow[];
  until: number;
  /** The chat's or project's name, for the toast. */
  name: string;
  isProject: boolean;
  navigate: NavigateFunction;
}): void {
  const { targets, until, name, isProject, navigate } = opts;
  const store = useChatStore.getState();
  const ui = useUiStore.getState();
  const setId = newSnoozeSetId();
  const running = targets.filter((c) => isRunning(c)).length;
  const previous = new Map(targets.map((c) => [c.chatId, c.snoozedUntil]));

  // Snoozing takes the chats off the list, so move on like archive does —
  // resolved before the flip, while they are still in the list.
  navigateAfterArchive(
    navigate,
    targets.map((c) => c.chatId),
  );
  for (const c of targets) store.patchRow(c.chatId, { snoozedUntil: until });
  const revert = (c: ChatRow, e: Error): void => {
    useChatStore.getState().patchRow(c.chatId, { snoozedUntil: previous.get(c.chatId) ?? null });
    useUiStore.getState().pushError(errorCopy.failed('snooze'), { detail: e.message });
  };
  if (isProject && isSnoozeUntilComplete(until)) {
    // A project snooze until complete waits for the whole project: chats with
    // work go first, so the host sees a busy set before an idle chat joins it.
    const ordered = [...targets].sort((a, b) => Number(isRunning(b)) - Number(isRunning(a)));
    void (async () => {
      for (const c of ordered) {
        try {
          await api.snoozeChat(c.chatId, until, setId, true);
        } catch (e) {
          revert(c, e as Error);
        }
      }
    })();
  } else {
    for (const c of targets) {
      void api.snoozeChat(c.chatId, until, setId).catch((e: Error) => revert(c, e));
    }
  }

  ui.pushSnoozeToast(
    `${name} snoozed until ${isSnoozeUntilComplete(until) ? 'complete' : formatWakeAt(until)}`,
    runningToastLine(running, isProject),
    () => {
      for (const c of targets) {
        const was = previous.get(c.chatId) ?? null;
        // A wake time already gone is no snooze to restore.
        const restore = was !== null && was > Date.now() ? was : null;
        useChatStore.getState().patchRow(c.chatId, { snoozedUntil: restore });
        void api.snoozeChat(c.chatId, restore).catch((err) => {
          useChatStore.getState().patchRow(c.chatId, { snoozedUntil: until });
          useUiStore
            .getState()
            .pushError(errorCopy.failed('unsnooze'), { detail: (err as Error).message });
        });
      }
    },
  );
}

/**
 * "Until complete" for one chat. A chat with a goal snoozes on it, and so does one with a turn or
 * agents running, which wait for those; any other is offered a drafted goal first, because the
 * goal is what brings the chat back.
 */
export function snoozeUntilComplete(row: ChatRow, navigate: NavigateFunction): void {
  if (row.goal === null && !isRunning(row) && !((row.runningAgents ?? 0) > 0)) {
    useUiStore.getState().openGoalDraftSnooze(row.chatId);
    return;
  }
  applySnooze({
    targets: [row],
    until: SNOOZE_UNTIL_COMPLETE,
    name: stripMarkdown(deriveChatTitle(row.name ?? null)),
    isProject: false,
    navigate,
  });
}
