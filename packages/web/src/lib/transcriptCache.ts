// A chat's transcript, kept on this device (spec/12 § Cold start).
//
// Replay is cheap now that tool bodies stay in the blob store and the answer
// arrives as a few frames instead of thousands. This is the last piece: a
// chat you have already opened should not be downloaded again just because
// you restarted the app. Opening one paints from here immediately, then asks
// the server only for what is newer than the last seq we hold.
//
// The SERVER stays the record. This is a cache, never a source of truth:
//   - It holds only DURABLE events — the ones carrying a seq, exactly what a
//     replay would re-send. Live-only frames (deltas, state) are never kept.
//   - It is keyed by branch. A fork, an edit or a branch switch makes the
//     cached track the wrong track, and the whole chat is dropped and
//     refetched rather than merged into something plausible.
//   - Every read is tolerant of a broken store: a cache that cannot be read
//     is NO cache (the chat loads from the host, a little slower), never a
//     chat that fails to open. It is re-derivable; the server's log is not.
//
// What the events cover is recorded beside them as a span of seqs: only events
// inside it are kept, and a chat cached with no span counts as nothing held.
//
// One exception to "only events with a seq": a question's ANSWER. The host
// sends `chat.permission_response` without a seq, so it can never be an
// event row here — yet the cached `chat.permission_request` it settles WAS
// kept. Hold only the request and a restart paints the card open and blank
// while the agent already has the answer, and the follow-up replay (seq >
// the highest held) never re-sends the settled pair. So resolutions are kept
// in their own store, keyed by request, and re-applied after the events.
//
// Bounded by chat count, trimmed oldest-opened-first, so a year of chats
// cannot fill a browser's quota. And pruned to the chat list each time it is
// loaded (`pruneTranscripts`), so a chat deleted, archived or hidden elsewhere
// does not stay in the browser until it ages out.

import type { Span } from '@patch/wire';

const DB_NAME = 'patch-transcripts';
const DB_VERSION = 2;
const EVENTS = 'events';
const CHATS = 'chats';
const RESOLUTIONS = 'resolutions';
/** How many chats' transcripts to keep. Beyond this, least-recently-opened go. */
export const MAX_CACHED_CHATS = 40;

/** What a cached chat knows about itself. */
interface CachedChatMeta {
  chatId: string;
  /** The track these events belong to; a different one invalidates them all. */
  branchId: string | null;
  /** Epoch ms this chat was last opened, for trimming. */
  openedAt: number;
  /** The contiguous seqs the cached events cover. */
  span?: Span;
}

/** One decision taken on a question, in the order it was taken. */
export interface CachedResolutionStep {
  decision: 'approve' | 'deny';
  answers?: Record<string, string>;
}

export interface CachedResolution {
  chatId: string;
  requestId: string;
  steps: CachedResolutionStep[];
}

export interface CachedTranscript {
  events: unknown[];
  /** Answers given to cached questions; re-apply after the events. */
  resolutions: CachedResolution[];
  branchId: string | null;
  span: Span;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(EVENTS)) {
        db.createObjectStore(EVENTS, { keyPath: ['chatId', 'seq'] });
      }
      if (!db.objectStoreNames.contains(CHATS)) {
        db.createObjectStore(CHATS, { keyPath: 'chatId' });
      }
      if (!db.objectStoreNames.contains(RESOLUTIONS)) {
        db.createObjectStore(RESOLUTIONS, { keyPath: ['chatId', 'requestId'] });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      console.warn('[patch] transcript cache unavailable:', req.error?.message);
      resolve(null);
    };
  });
  return dbPromise;
}

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('idb request failed'));
  });
}

/**
 * The durable seq an event carries, or null if it is not one worth keeping.
 * A negative seq is an optimistic local echo the host has not persisted —
 * caching one would resurrect a message that may never have been sent.
 */
function durableSeq(event: unknown): number | null {
  if (typeof event !== 'object' || event === null) return null;
  const e = event as { seq?: unknown; chatId?: unknown };
  if (typeof e.chatId !== 'string') return null;
  return typeof e.seq === 'number' && Number.isInteger(e.seq) && e.seq >= 0 ? e.seq : null;
}

/** The events inside the span held for a chat, oldest first, or null when no span is held. */
export async function loadTranscript(chatId: string): Promise<CachedTranscript | null> {
  try {
    const db = await openDb();
    if (!db) return null;
    const tx = db.transaction([EVENTS, CHATS, RESOLUTIONS], 'readonly');
    const meta = (await promisify(tx.objectStore(CHATS).get(chatId))) as CachedChatMeta | undefined;
    if (!meta?.span || meta.span.last < meta.span.first) return null;
    const { span } = meta;
    const rows = await promisify(
      tx.objectStore(EVENTS).getAll(IDBKeyRange.bound([chatId, span.first], [chatId, span.last])),
    );
    const resolutions = (await promisify(
      tx.objectStore(RESOLUTIONS).getAll(IDBKeyRange.bound([chatId, ''], [chatId, '\uffff'])),
    )) as CachedResolution[];
    return {
      events: (rows as Array<{ event: unknown }>).map((r) => r.event),
      resolutions,
      branchId: meta.branchId,
      span,
    };
  } catch (err) {
    console.warn('[patch] transcript cache read failed:', (err as Error).message);
    return null;
  }
}

/**
 * Keep these events for `chatId`, and the `span` the chat is now held over.
 * Only durable events inside the span are stored, keyed by seq, so re-delivering
 * one the cache already holds overwrites it rather than duplicating it; events
 * outside the span, now no longer joined to it, are dropped.
 */
export async function saveEvents(chatId: string, events: unknown[], span: Span): Promise<void> {
  const keepable = events
    .map((event) => ({ event, seq: durableSeq(event) }))
    .filter(
      (r): r is { event: unknown; seq: number } =>
        r.seq !== null && r.seq >= span.first && r.seq <= span.last,
    );
  if (keepable.length === 0) return;
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction([EVENTS, CHATS], 'readwrite');
    const store = tx.objectStore(EVENTS);
    for (const { event, seq } of keepable) store.put({ chatId, seq, event });
    if (span.first > 0) store.delete(IDBKeyRange.bound([chatId, 0], [chatId, span.first - 1]));
    store.delete(IDBKeyRange.bound([chatId, span.last + 1], [chatId, Infinity]));
    const chats = tx.objectStore(CHATS);
    const existing = (await promisify(chats.get(chatId))) as CachedChatMeta | undefined;
    chats.put({
      chatId,
      branchId: existing?.branchId ?? null,
      openedAt: Date.now(),
      span,
    } satisfies CachedChatMeta);
  } catch (err) {
    console.warn('[patch] transcript cache write failed:', (err as Error).message);
  }
}

/**
 * Keep the answer given to a question, so a restart draws the card answered
 * (see the header). Only for a chat that is already cached: a resolution with
 * no transcript beside it would never be loaded or trimmed.
 */
export async function saveResolution(
  chatId: string,
  requestId: string,
  decision: 'approve' | 'deny',
  answers?: Record<string, string>,
): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction([CHATS, RESOLUTIONS], 'readwrite');
    const known = await promisify(tx.objectStore(CHATS).get(chatId));
    if (!known) return;
    const store = tx.objectStore(RESOLUTIONS);
    const held = (await promisify(store.get([chatId, requestId]))) as CachedResolution | undefined;
    const steps = held?.steps ?? [];
    const last = steps[steps.length - 1];
    if (
      last &&
      last.decision === decision &&
      JSON.stringify(last.answers) === JSON.stringify(answers)
    ) {
      return;
    }
    store.put({
      chatId,
      requestId,
      steps: [...steps, { decision, ...(answers !== undefined ? { answers } : {}) }],
    } satisfies CachedResolution);
  } catch (err) {
    console.warn('[patch] transcript cache resolution write failed:', (err as Error).message);
  }
}

/**
 * Record which track the cached events belong to. Called when the host says
 * what the active branch is; a LATER disagreement is what `dropTranscript`
 * exists for.
 */
export async function setBranch(chatId: string, branchId: string): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction(CHATS, 'readwrite');
    const chats = tx.objectStore(CHATS);
    const existing = (await promisify(chats.get(chatId))) as CachedChatMeta | undefined;
    chats.put({
      ...existing,
      chatId,
      branchId,
      openedAt: existing?.openedAt ?? Date.now(),
    } satisfies CachedChatMeta);
  } catch (err) {
    console.warn('[patch] transcript cache branch write failed:', (err as Error).message);
  }
}

/** Forget a chat entirely — its track was replaced, not extended. */
export async function dropTranscript(chatId: string): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction([EVENTS, CHATS, RESOLUTIONS], 'readwrite');
    tx.objectStore(EVENTS).delete(IDBKeyRange.bound([chatId, 0], [chatId, Infinity]));
    tx.objectStore(RESOLUTIONS).delete(IDBKeyRange.bound([chatId, ''], [chatId, '\uffff']));
    tx.objectStore(CHATS).delete(chatId);
  } catch (err) {
    console.warn('[patch] transcript cache drop failed:', (err as Error).message);
  }
}

/** Forget every cached transcript: used when the account is signed out of this device. */
export async function clearTranscripts(): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction([EVENTS, CHATS, RESOLUTIONS], 'readwrite');
    tx.objectStore(EVENTS).clear();
    tx.objectStore(CHATS).clear();
    tx.objectStore(RESOLUTIONS).clear();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('idb transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('idb transaction aborted'));
    });
  } catch (err) {
    console.warn('[patch] transcript cache clear failed:', (err as Error).message);
  }
}

/** Drop all but the `MAX_CACHED_CHATS` most recently opened chats. */
export async function trimCache(): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const metas = (await promisify(
      db.transaction(CHATS, 'readonly').objectStore(CHATS).getAll(),
    )) as CachedChatMeta[];
    if (metas.length <= MAX_CACHED_CHATS) return;
    const doomed = metas
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(MAX_CACHED_CHATS)
      .map((m) => m.chatId);
    for (const chatId of doomed) await dropTranscript(chatId);
  } catch (err) {
    console.warn('[patch] transcript cache trim failed:', (err as Error).message);
  }
}

/**
 * Drop every cached chat not in `keep`: the chats the sidebar has just loaded
 * from the server, plus whatever this window has open.
 */
export async function pruneTranscripts(keep: Set<string>): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const metas = (await promisify(
      db.transaction(CHATS, 'readonly').objectStore(CHATS).getAll(),
    )) as CachedChatMeta[];
    for (const { chatId } of metas) {
      if (!keep.has(chatId)) await dropTranscript(chatId);
    }
  } catch (err) {
    console.warn('[patch] transcript cache prune failed:', (err as Error).message);
  }
}

/** Test seam: forget the memoised handle so a fresh DB can be opened. */
export function __resetCacheForTests(): void {
  dbPromise = null;
}
