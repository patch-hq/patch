import type { AttachmentRef } from '@patch/wire';
import { headCodePoints } from '@patch/wire';
import {
  editEntry,
  editLocal,
  editTimeline,
  parkLocal,
  type Entry,
  type LocalEntry,
  type RowsState,
} from '@patch/wire/rows';
import type { ChatRow } from './row.js';
import { emptyRow } from './rows.js';
import type { ChatEventEntry, LocalAttachment } from './types.js';

export type CommitRows = (changes: Record<string, ChatRow | null>) => void;

interface Slice {
  chats: Record<string, ChatRow>;
  timelines: Record<string, ChatEventEntry[]>;
}

/** Outgoing user turns the surface renders before the host echoes them, keyed by `localId`. */
export interface OptimisticActions {
  /** Render an outgoing user turn now; the persisted echo reconciles by `localId`. */
  addLocalMessage(
    chatId: string,
    content: string,
    localId: string,
    folder?: string,
    attachments?: AttachmentRef[],
    opts?: { localAttachments?: LocalAttachment[]; dedupeAgainstPersisted?: boolean },
  ): void;
  /** Patch an outgoing turn (upload progress, refs); a key set to `undefined` is cleared. */
  patchLocalMessage(chatId: string, localId: string, patch: Partial<ChatEventEntry>): void;
  /** Drop an outgoing turn the user discarded. */
  removeLocalMessage(chatId: string, localId: string): void;
  /** Voice notes: show the bubble in a "Transcribing…" state the moment the user stops speaking. */
  addTranscribingMessage(chatId: string, localId: string, folder?: string): void;
  /** Fill the bubble with the transcript; an empty transcript removes it. */
  resolveTranscription(chatId: string, localId: string, transcript: string): void;
  cancelTranscription(chatId: string, localId: string): void;
  /** Delivery state (spec/12): observed as delivered / retries exhausted / (re)armed. */
  clearDelivery(chatId: string, localId: string): void;
  failDelivery(chatId: string, localId: string): void;
  retryDelivery(chatId: string, localId: string): void;
  /** Retry in place: open a pending attempt on the turn whose original seq this is. */
  beginRetryAttempt(chatId: string, retryOfSeq: number): void;
  /** The retry never reached the host: drop the pending attempt it opened. */
  cancelRetryAttempt(chatId: string, retryOfSeq: number): void;
}

/** The user turn a retry of `retryOfSeq` folds into: its own seq, or one of its earlier attempts. */
function retryAnchor(state: RowsState, retryOfSeq: number): Entry | undefined {
  return state.live.find(
    (e) =>
      e.kind === 'message' &&
      e.role === 'user' &&
      (e.seq === retryOfSeq || (e.attempts?.some((a) => a.seq === retryOfSeq) ?? false)),
  );
}

export function optimisticActions(
  set: (partial: Partial<Slice>) => void,
  get: () => Slice,
  commit: CommitRows,
): OptimisticActions {
  /** Change the transcript of a chat that has one; a chat with none is left alone. */
  const edit = (chatId: string, change: (state: RowsState) => RowsState) => {
    const held = get().timelines[chatId];
    const next = held && editTimeline(held, change);
    if (next && next !== held) set({ timelines: { ...get().timelines, [chatId]: next } });
  };

  /** Replace (or, with `null`, remove) the outgoing turn `localId`; no-op when it is gone. */
  const patchEntry = (
    chatId: string,
    localId: string,
    fn: (e: ChatEventEntry) => ChatEventEntry | null,
  ) => edit(chatId, (rows) => editLocal(rows, localId, (e) => fn(e) as LocalEntry | null));

  const setDelivery = (chatId: string, localId: string, pending: boolean, failed: boolean) =>
    patchEntry(chatId, localId, (e) => ({
      ...e,
      deliveryPending: pending,
      deliveryFailed: failed,
    }));

  /**
   * Add an optimistic user turn below the log. A new chat has no row yet
   * (`chat.spawned` lands a beat later), so one is seeded to let the route render at once.
   */
  const push = (
    chatId: string,
    entry: Omit<ChatEventEntry, 'key' | 'seq' | 'rank' | 'kind' | 'role'> & { localId: string },
    folder: string | undefined,
    previewOf?: string,
  ) => {
    const state = get();
    const sent: LocalEntry = {
      ...entry,
      key: entry.localId,
      kind: 'message',
      role: 'user',
    };
    const row = state.chats[chatId] ?? emptyRow(chatId, folder ?? '');
    set({
      timelines: {
        ...state.timelines,
        [chatId]: editTimeline(state.timelines[chatId] ?? [], (rows) => parkLocal(rows, sent)),
      },
    });
    // The durable preview is seeded once, and the row moves to the top of its folder the instant the user sends.
    commit({
      [chatId]: {
        ...row,
        ...(previewOf === undefined
          ? {}
          : { preview: row.preview ?? headCodePoints(previewOf, 140) }),
        lastUserActivity: Date.now(),
      },
    });
  };

  return {
    addLocalMessage(chatId, content, localId, folder, attachments, opts) {
      // A voice note's upload answers after the host has already echoed the turn; adding it again would show it twice.
      if (
        opts?.dedupeAgainstPersisted &&
        get().timelines[chatId]?.some(
          (e) =>
            e.kind === 'message' &&
            e.role === 'user' &&
            e.content === content &&
            e.localId === undefined,
        )
      )
        return;
      const local = opts?.localAttachments ?? [];
      push(
        chatId,
        {
          content,
          localId,
          // A turn with files to upload starts in the upload state: nothing is sent yet.
          deliveryPending: local.length === 0,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(local.length > 0
            ? { localAttachments: local, upload: { done: 0, total: local.length, failed: false } }
            : {}),
        },
        folder,
        content,
      );
    },

    addTranscribingMessage(chatId, localId, folder) {
      push(chatId, { content: '', localId, transcribing: true }, folder);
    },

    resolveTranscription(chatId, localId, transcript) {
      const text = transcript.trim();
      // Keep `localId` so the persisted `[voice • web]` copy reconciles instead of duplicating.
      patchEntry(chatId, localId, (e) =>
        text
          ? {
              ...e,
              content: text,
              transcribing: false,
              deliveryPending: false,
              deliveryFailed: false,
            }
          : null,
      );
    },

    cancelTranscription(chatId, localId) {
      patchEntry(chatId, localId, () => null);
    },

    patchLocalMessage(chatId, localId, patch) {
      patchEntry(chatId, localId, (e) => {
        const next: ChatEventEntry = { ...e, ...patch };
        for (const k of Object.keys(patch) as Array<keyof ChatEventEntry>) {
          if (patch[k] === undefined) delete next[k];
        }
        return next;
      });
    },

    removeLocalMessage(chatId, localId) {
      patchEntry(chatId, localId, () => null);
    },

    clearDelivery: (chatId, localId) => setDelivery(chatId, localId, false, false),
    failDelivery: (chatId, localId) => setDelivery(chatId, localId, false, true),
    retryDelivery: (chatId, localId) => setDelivery(chatId, localId, true, false),

    beginRetryAttempt(chatId, retryOfSeq) {
      edit(chatId, (rows) => {
        const anchor = retryAnchor(rows, retryOfSeq);
        const prior = anchor?.attempts ?? [{ seq: anchor?.seq ?? retryOfSeq }];
        if (!anchor || prior[prior.length - 1]!.pending) return rows;
        return editEntry(rows, anchor.key, (e) => ({
          ...e,
          attempts: [...prior, { seq: Number.MAX_SAFE_INTEGER, pending: true }],
        }));
      });
    },

    cancelRetryAttempt(chatId, retryOfSeq) {
      edit(chatId, (rows) => {
        const anchor = retryAnchor(rows, retryOfSeq);
        const attempts = anchor?.attempts;
        if (!anchor || !attempts || !attempts[attempts.length - 1]!.pending) return rows;
        const kept = attempts.slice(0, -1);
        return editEntry(rows, anchor.key, ({ attempts: _drop, ...rest }) =>
          kept.length > 1 ? { ...rest, attempts: kept } : rest,
        );
      });
    },
  };
}
