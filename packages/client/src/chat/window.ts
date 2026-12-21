/** Entries of a chat's transcript held in memory until the reader scrolls up for more; the server keeps the rest. */
export const CHAT_WINDOW = 300;
/** How far past the window a transcript may run before it is cut back, so a cut is one copy per slack and not per append. */
export const CHAT_WINDOW_SLACK = 100;

const widened = new Map<string, number>();

export function chatWindowOf(chatId: string): number {
  return widened.get(chatId) ?? CHAT_WINDOW;
}

/** The reader loaded `by` older entries: the window grows by as many. */
export function growChatWindow(chatId: string, by: number): void {
  widened.set(chatId, chatWindowOf(chatId) + by);
}

export function resetChatWindows(): void {
  widened.clear();
}
