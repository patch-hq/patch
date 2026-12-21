import type { ChatRow } from '../chat/row.js';

/** How long streamed changes are gathered before the list is rewritten. */
const CHAT_LIST_SAVE_MS = 1_000;

/** How many rows the device copy holds: the newest by last update; the rest load from the server. */
const CACHED_LIST_ROWS = 300;

/** The rows worth holding for the next launch's first paint: active ones, newest first, bounded. */
export function cachedRows(rows: readonly ChatRow[]): ChatRow[] {
  return rows
    .filter((r) => r.status === 'active')
    .sort((a, b) => b.lastUpdated - a.lastUpdated)
    .slice(0, CACHED_LIST_ROWS);
}

export interface ChatListSaver {
  /** Rewrite the held copy soon, once, however many changes ask for it; `rows` is read when the write happens. */
  schedule(rows: () => readonly ChatRow[]): void;
  /** Write any scheduled save now. */
  flush(): void;
}

/**
 * Every write serialises the whole list, so a catch-up that streams many changes
 * must not write per change. The first change starts the wait; later ones only
 * replace which rows get written, so the last state wins and a steady stream
 * cannot postpone the write for ever.
 */
export function createChatListSaver(write: (rows: ChatRow[]) => void): ChatListSaver {
  let pending: (() => readonly ChatRow[]) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const rows = pending;
    pending = null;
    if (rows) write(cachedRows(rows()));
  };
  return {
    schedule(rows) {
      pending = rows;
      if (timer === null) timer = setTimeout(flush, CHAT_LIST_SAVE_MS);
    },
    flush,
  };
}
