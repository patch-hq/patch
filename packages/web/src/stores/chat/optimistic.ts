import type { AttachmentRef } from '@patch/wire';
import { headCodePoints } from '@patch/wire';
import type { ChatRow } from '../types.js';
import { emptyRow } from './rows.js';
import type { ChatEventEntry, LocalAttachment } from './types.js';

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
    opts?: { localAttachments?: LocalAttachment[] },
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

export function optimisticActions(
  set: (partial: Partial<Slice>) => void,
  get: () => Slice,
): OptimisticActions {
  const setTimeline = (chatId: string, list: ChatEventEntry[]) =>
    set({ timelines: { ...get().timelines, [chatId]: list } });

  /** Replace (or, with `null`, remove) the outgoing turn `localId`; no-op when it is gone. */
  const patchEntry = (
    chatId: string,
    localId: string,
    fn: (e: ChatEventEntry) => ChatEventEntry | null,
  ) => {
    const cur = get().timelines[chatId];
    const idx = cur ? cur.findIndex((e) => e.localId === localId && e.kind === 'message') : -1;
    if (!cur || idx < 0) return;
    const next = fn(cur[idx]!);
    setTimeline(
      chatId,
      next ? cur.map((e, i) => (i === idx ? next : e)) : cur.filter((_, i) => i !== idx),
    );
  };

  const setDelivery = (chatId: string, localId: string, pending: boolean, failed: boolean) =>
    patchEntry(chatId, localId, (e) => ({
      ...e,
      deliveryPending: pending,
      deliveryFailed: failed,
    }));

  /**
   * Append an optimistic user turn. A new chat has no row yet (`chat.spawned`
   * lands a beat later), so one is seeded to let the route render at once.
   */
  const push = (
    chatId: string,
    entry: Omit<ChatEventEntry, 'seq' | 'at' | 'kind' | 'role'>,
    folder: string | undefined,
    previewOf?: string,
  ) => {
    const state = get();
    // Local timestamp seq sorts after every real stream seq until the echo reconciles it.
    const now = Date.now();
    const list = [
      ...(state.timelines[chatId] ?? []),
      { ...entry, seq: now, kind: 'message', role: 'user', at: now } as ChatEventEntry,
    ];
    const row = state.chats[chatId] ?? emptyRow(chatId, folder ?? '');
    set({
      timelines: { ...state.timelines, [chatId]: list },
      chats: {
        ...state.chats,
        // The durable preview is seeded once; a later send must not overwrite it.
        [chatId]:
          previewOf === undefined
            ? row
            : { ...row, preview: row.preview ?? headCodePoints(previewOf, 140) },
      },
    });
  };

  /** The user turn a retry of `retryOfSeq` folds into: its own seq, or one of its earlier attempts. */
  const retryAnchor = (chatId: string, retryOfSeq: number) => {
    const list = get().timelines[chatId];
    const idx = list
      ? list.findIndex(
          (e) =>
            e.kind === 'message' &&
            e.role === 'user' &&
            (e.seq === retryOfSeq || (e.attempts?.some((a) => a.seq === retryOfSeq) ?? false)),
        )
      : -1;
    return list && idx >= 0 ? { list, idx, anchor: list[idx]! } : null;
  };

  return {
    addLocalMessage(chatId, content, localId, folder, attachments, opts) {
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
      const found = retryAnchor(chatId, retryOfSeq);
      if (!found) return;
      const prior = found.anchor.attempts ?? [{ seq: found.anchor.seq }];
      if (prior[prior.length - 1]!.pending) return;
      const next = [...found.list];
      next[found.idx] = {
        ...found.anchor,
        attempts: [...prior, { seq: Number.MAX_SAFE_INTEGER, pending: true }],
      };
      setTimeline(chatId, next);
    },

    cancelRetryAttempt(chatId, retryOfSeq) {
      const found = retryAnchor(chatId, retryOfSeq);
      const attempts = found?.anchor.attempts;
      if (!found || !attempts || !attempts[attempts.length - 1]!.pending) return;
      const kept = attempts.slice(0, -1);
      const { attempts: _drop, ...rest } = found.anchor;
      const next = [...found.list];
      next[found.idx] =
        kept.length > 1 ? { ...found.anchor, attempts: kept } : (rest as ChatEventEntry);
      setTimeline(chatId, next);
    },
  };
}
