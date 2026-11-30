// The window of a chat's transcript the phone holds in memory (spec/05 §
// Loading). Every commit that touches a chat's timeline walks it — grouping,
// branch points, the reversed list the screen draws — and on Hermes that walk
// costs roughly 0.25 s per thousand entries, so a long agent chat that was left
// to grow (a catch-up pages in everything missed, a streaming run appends
// several entries a second) kept the JS thread saturated for minutes. The
// store therefore keeps the newest `CHAT_WINDOW` entries and the server keeps
// the rest: scrolling up asks for an older page, which widens the window by that
// page (`growChatWindow`) so what the reader asked for stays.

import type { ChatEventEntry } from '../stores/chatStore';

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

/** An entry the window must not drop: not yet on the server, or still awaiting an answer. */
function pinned(e: ChatEventEntry): boolean {
  return (
    e.queued === true ||
    e.localId !== undefined ||
    e.seq < 0 ||
    (e.kind === 'permission' && e.permissionResolved === undefined)
  );
}

/**
 * The timeline cut back to `window` entries, oldest settled entries first, with
 * the highest seq dropped — or null when it is within the window plus slack.
 */
export function cutToWindow(
  list: readonly ChatEventEntry[],
  window: number,
): { kept: ChatEventEntry[]; droppedBelow: number } | null {
  if (list.length <= window + CHAT_WINDOW_SLACK) return null;
  let toDrop = list.length - window;
  let droppedBelow = -1;
  const kept: ChatEventEntry[] = [];
  for (const e of list) {
    if (toDrop > 0 && !pinned(e)) {
      toDrop -= 1;
      if (e.seq > droppedBelow) droppedBelow = e.seq;
      continue;
    }
    kept.push(e);
  }
  return { kept, droppedBelow };
}
