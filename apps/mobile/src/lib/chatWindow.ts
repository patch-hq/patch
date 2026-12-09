// The window of a chat's transcript the phone holds in memory (spec/05 §
// Loading). Every commit that touches a chat's timeline walks it — grouping,
// branch points, the reversed list the screen draws — and on Hermes that walk
// costs roughly 0.25 s per thousand entries, so a long agent chat that was left
// to grow (a catch-up pages in everything missed, a streaming run appends
// several entries a second) kept the JS thread saturated for minutes. The
// store therefore keeps the newest `CHAT_WINDOW` entries and the server keeps
// the rest: scrolling up asks for an older page, which widens the window by that
// page (`growChatWindow`) so what the reader asked for stays.

/** Entries a chat holds until the reader scrolls up for more. */
export const CHAT_WINDOW = 300;
/**
 * How far past the window a timeline may run before it is cut back. Cutting on
 * every append would copy the whole list per event; cutting in steps keeps the
 * cost per event constant.
 */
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
