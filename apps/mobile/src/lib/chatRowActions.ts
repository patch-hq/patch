// What a chat row's menus do to a chat. Each is optimistic where it can be and toasts a refusal;
// the sheet, the swipe tray, the ⋯ menu and the Hidden bar all call these and nothing else.
import { type ChatRow, useChatStore } from '@patch/client';
import { archiveCancelledNote, errorCopy, type FailedVerb } from '@patch/wire';
import { api } from '../api/rest';
import { useUiStore } from '../stores/uiStore';

function refused(verb: FailedVerb, e: Error): void {
  useUiStore.getState().pushError(errorCopy.failed(verb), { detail: e });
}

/** Rename; empty clears the name back to the derived label. Seeded from the stored name, never the displayed one. */
export function renameChatRow(chatId: string, raw: string): void {
  const previous = useChatStore.getState().chats[chatId]?.name ?? null;
  const next = raw.trim() === '' ? null : raw.trim();
  if (next === previous) return;
  useChatStore.getState().patchRow(chatId, { name: next });
  void api.renameChat(chatId, next).catch((e: Error) => {
    useChatStore.getState().patchRow(chatId, { name: previous });
    refused('rename', e);
  });
}

export function toggleArchive(row: ChatRow): void {
  const archived = row.status !== 'archived';
  void api
    .archiveChat(row.chatId, archived)
    .then((res) => {
      const note = archived ? archiveCancelledNote(res.cancelled) : null;
      if (note) useUiStore.getState().pushOk('Archived', note);
    })
    .catch((e: Error) => refused(archived ? 'archive' : 'unarchive', e));
}

export function togglePin(row: ChatRow): void {
  const pinned = !row.pinned;
  void api.pinChat(row.chatId, pinned).catch((e: Error) => refused(pinned ? 'pin' : 'unpin', e));
}

/** Optimistic: a refusal puts the chat back, row and transcript, or it would vanish while still existing on the host. */
export function deleteChatRow(row: ChatRow): void {
  const held = useChatStore.getState().removeChat(row.chatId);
  void api.deleteChat(row.chatId).catch((e: Error) => {
    if (held) useChatStore.getState().restoreChat(held);
    refused('delete', e);
  });
}

/** Snoozing has one path (`applySnoozeSet`); this only brings a chat back, so it has nowhere to navigate. */
export function unsnoozeChat(chatId: string): void {
  void api.snoozeChat(chatId, null).catch((e: Error) => refused('unsnooze', e));
}

/** Show (`hidden: false`) or hide a chat; a hidden running chat keeps running and is told it is hidden. */
export function setChatHidden(chatId: string, hidden: boolean): void {
  void api.hideChat(chatId, hidden).catch((e: Error) => refused(hidden ? 'hide' : 'show', e));
}
