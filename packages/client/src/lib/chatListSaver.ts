import type { ChatRow } from '../chat/row.js';

/** How long streamed changes are gathered before the list is rewritten. */
const CHAT_LIST_SAVE_MS = 1_000;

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
export function createChatListSaver(write: (rows: readonly ChatRow[]) => void): ChatListSaver {
  let pending: (() => readonly ChatRow[]) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const rows = pending;
    pending = null;
    if (rows) write(rows());
  };
  return {
    schedule(rows) {
      pending = rows;
      if (timer === null) timer = setTimeout(flush, CHAT_LIST_SAVE_MS);
    },
    flush,
  };
}
