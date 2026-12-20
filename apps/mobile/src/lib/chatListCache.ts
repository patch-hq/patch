// The chat-list read cache (spec/15 § Instant open (read cache)). MMKV — the
// same store the credential uses.
//
// Without it every launch starts from an empty store and the Chats tab shows
// nothing until `GET /api/chats` answers, which on a phone is the whole
// "slow loading" experience: the app is up, the tab is on screen, and it is
// blank for as long as the network takes.
//
// SCOPE: roster rows only. Message timelines are never cached — a transcript is
// always loaded live, so there is no stale-transcript state to reason about.
//
// The cache is a read-mirror, never a source of truth. `chatStore.hydrate()`
// REPLACES the roster wholesale from the server's answer and rewrites the cache
// from that same answer, so a chat deleted or renamed elsewhere cannot survive
// here past the first fetch.

import { AppState } from 'react-native';
import { store, CHAT_LIST_KEY } from './credential';
import { type ChatRow } from '@patch/client';

/**
 * The cached roster, or an empty list when there is nothing usable on disk.
 *
 * Runs synchronously at store-construction time, so it must not throw: a
 * launch-blocking crash over a disposable read-mirror would be a far worse
 * failure than the empty list it is protecting against. It is NOT silent
 * though (NO SILENT FALLBACK) — unreadable cache content is reported and the
 * bad entry dropped, so the next fetch rewrites a clean one.
 */
export function loadCachedChatList(): ChatRow[] {
  const raw = store().getString(CHAT_LIST_KEY);
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('cached chat list is not an array');
    return parsed as ChatRow[];
  } catch (e) {
    store().remove(CHAT_LIST_KEY);
    console.error('chat list cache:', (e as Error).message);
    return [];
  }
}

/** Mirror the roster to disk for the next launch's first paint. */
export function saveCachedChatList(rows: ChatRow[]): void {
  store().set(CHAT_LIST_KEY, JSON.stringify(rows));
}

/** How long streamed changes are gathered before the list is rewritten. */
const CHAT_LIST_SAVE_MS = 1_000;

let pendingRows: (() => ChatRow[]) | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let watchingLeave = false;

/**
 * Rewrite the cached list soon, once, however many changes ask for it.
 *
 * Every write serialises the whole roster; doing it per streamed event pegged the
 * JS thread for minutes on a catch-up. `rows` is read when the write happens, so
 * the last state wins. Written at once if the app leaves the foreground, where
 * timers stop and the process may be killed before one fires.
 */
export function scheduleChatListSave(rows: () => ChatRow[]): void {
  pendingRows = rows;
  if (!watchingLeave) {
    watchingLeave = true;
    AppState.addEventListener('change', (next) => {
      if (next !== 'active') flushChatListSave();
    });
  }
  if (saveTimer !== null) return;
  saveTimer = setTimeout(flushChatListSave, CHAT_LIST_SAVE_MS);
}

/** Write any scheduled save now. */
export function flushChatListSave(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  const rows = pendingRows;
  pendingRows = null;
  if (rows) saveCachedChatList(rows());
}
