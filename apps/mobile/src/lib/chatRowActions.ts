// What a chat row's menus do to a chat. Each is a change in the outbox; the sheet, the swipe tray,
// the ⋯ menu and the Hidden bar all call these and nothing else.
import { type ChatRow, submitChange, useChatStore } from '@patch/client';

/** Rename; empty clears the name back to the derived label. Seeded from the stored name, never the displayed one. */
export function renameChatRow(chatId: string, raw: string): void {
  const previous = useChatStore.getState().chats[chatId]?.name ?? null;
  const next = raw.trim() === '' ? null : raw.trim();
  if (next !== previous) void submitChange('chat.rename', { chatId, name: next });
}

export function toggleArchive(row: ChatRow): void {
  void submitChange('chat.archive', { chatId: row.chatId, archived: row.status !== 'archived' });
}

export function togglePin(row: ChatRow): void {
  void submitChange('chat.pin', { chatId: row.chatId, pinned: !row.pinned });
}

export function deleteChatRow(row: ChatRow): void {
  void submitChange('chat.delete', { chatId: row.chatId, deleted: true });
}

/** Snoozing has one path (`applySnoozeSet`); this only brings a chat back, so it has nowhere to navigate. */
export function unsnoozeChat(chatId: string): void {
  void submitChange('chat.snooze', { chatId, snoozedUntil: null });
}

/** Show (`hidden: false`) or hide a chat; a hidden running chat keeps running and is told it is hidden. */
export function setChatHidden(chatId: string, hidden: boolean): void {
  void submitChange('chat.hide', { chatId, hidden });
}
