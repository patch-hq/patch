import { rowsStateOf } from '@patch/wire/rows';
import { DELIVERY_WORDS, deliveryHostWords, errorCopy } from '@patch/wire';
import {
  expiresAt,
  notSentDetail,
  notSentLine,
  notSentText,
  phaseOf,
  type QueueEntry,
} from '@patch/outbox';
import { useEffect, useMemo, useState } from 'react';
import type { ChatRow } from '../chat/row.js';
import { useChatStore } from '../chat/store.js';
import { useOutboxVersion } from '../changes/hooks.js';
import { useStatusLine, type StatusLine } from '../lib/link.js';
import { useHostName } from '../stores/presenceStore.js';
import { outbox } from './outbox.js';
import { inFlightOf, useUploadProgress } from './uploadProgress.js';

/**
 * Where an unsent message stands, as every surface draws it: one phase and the one sentence for it.
 * `sending` covers a pre-send hook check too; it is not a state of its own.
 */
export interface DeliveryState {
  phase: 'uploading' | 'sending' | 'waiting' | 'notSent' | 'delivered';
  /** What it waits for, or why it is not sent; null when there is nothing to say. */
  line: string | null;
  /** What the server said, for a Details line. */
  detail: string | null;
  /** Files out of the total are on the server, `percent` with each file counted alike; `failed` is the upload that did not make it. */
  upload: { done: number; total: number; failed: boolean; percent: number } | null;
  /** Whether pressing Retry on its line would do something: not while it waits only for the message above. */
  retryable: boolean;
}

const NONE = { line: null, detail: null, upload: null, retryable: false } as const;

/** An upload says how much has gone once anything is known to have: a relay carries the bytes without saying. */
export const uploadingWords = (percent: number): string =>
  percent === 0 ? 'Uploading…' : `Uploading ${percent}%`;

/** How long a handed-over message may go unanswered before it is said to be sending: a send the server confirms at once says nothing. */
export const SENDING_AFTER_MS = 1000;

/** When it was handed over. A change is not marked when it is, so it counts from when it was made or sent again. */
const handedAtOf = (entry: QueueEntry): number | undefined =>
  entry.kind === 'change' ? (entry.sentAgainAt ?? Math.floor(entry.at / 1000)) : entry.handedAt;

const unansweredSince = (entry: QueueEntry, now: number): boolean => {
  const at = handedAtOf(entry);
  return at !== undefined && now - at >= SENDING_AFTER_MS;
};

/** The next moment this entry's state changes by itself: its hour, or the second after it was handed over. */
export function nextChangeAt(entry: QueueEntry, now: number): number | null {
  if (entry.failure) return null;
  const at = handedAtOf(entry);
  const sending = at === undefined ? null : at + SENDING_AFTER_MS;
  return sending !== null && sending > now ? sending : expiresAt(entry);
}

function holdLine(status: StatusLine | null, hostName: string | null): string | null {
  switch (status?.kind) {
    case 'offline':
    case 'cant-reach':
      return DELIVERY_WORDS.link;
    case 'updating':
      return DELIVERY_WORDS.updating;
    case 'host-offline':
      return hostName === null ? null : deliveryHostWords(hostName);
    default:
      return null;
  }
}

/**
 * The state of the message `entry` stands for, or of a message the outbox has handed over: `queued` is the
 * server holding it behind a running turn or an away host; `blocked` is an earlier entry of its lane showing a line
 * of its own, which the entry waits for when nothing else explains it (`change` when that is a change that was not
 * sent, which no bubble shows: Retry sends it again too); `inFlight` is the sum of the fractions of its files
 * on their way. Pure; the hook feeds it.
 */
export function deliveryStateOf(
  entry: QueueEntry | undefined,
  queued: boolean,
  status: StatusLine | null,
  hostName: string | null,
  now: number,
  blocked: boolean | 'change' = false,
  inFlight = 0,
): DeliveryState {
  const line = holdLine(status, hostName);
  if (entry?.kind === 'turn') {
    const done = entry.files.filter((f) => f.ref).length;
    const total = entry.files.length;
    const upload = {
      done,
      total,
      failed: entry.failure?.stage === 'upload',
      percent: total === 0 ? 100 : Math.round(((done + inFlight) / total) * 100),
    };
    const phase = phaseOf(entry, now);
    if (phase === 'notSent') {
      return {
        phase,
        line: notSentText(entry, now),
        detail: notSentDetail(entry),
        upload: upload.failed ? upload : null,
        retryable: false,
      };
    }
    // With nothing to carry it, an upload waits like any other message.
    if (phase === 'uploading' && line === null) return { phase, ...NONE, upload };
  } else if (entry) {
    if (phaseOf(entry, now) === 'notSent') {
      return {
        ...NONE,
        phase: 'notSent',
        line: notSentText(entry, now),
        detail: notSentDetail(entry),
      };
    }
  } else if (!queued) {
    return { phase: 'delivered', ...NONE };
  }
  if (line !== null) return { phase: 'waiting', ...NONE, line, retryable: true };
  if (!entry) return { phase: 'delivered', ...NONE };
  if (blocked && (entry.kind === 'change' || entry.handedAt === undefined)) {
    return blocked === 'change'
      ? { phase: 'waiting', ...NONE, line: DELIVERY_WORDS.behindChange, retryable: true }
      : { phase: 'waiting', ...NONE, line: DELIVERY_WORDS.behind };
  }
  return {
    phase: 'sending',
    ...NONE,
    line: unansweredSince(entry, now) ? DELIVERY_WORDS.sending : null,
    retryable: true,
  };
}

/** A message the chat refused after the server took it: not sent, for the reason the chat gave, with nothing in the outbox to send again. */
export function refusedState(refused: { code: string; message: string }): DeliveryState {
  const human = errorCopy.fromCode(refused, 'host');
  return {
    phase: 'notSent',
    line: notSentLine(human.title.text),
    detail: human.detail,
    upload: null,
    retryable: false,
  };
}

/**
 * The id whose delivery a transcript entry shows: a retry still pending on it (the entry is the sent message it
 * re-runs), else the entry's own id while this device is still sending it or the server holds it.
 */
export function deliveryIdOf(entry: {
  role?: string | undefined;
  localId?: string | undefined;
  seq?: number | undefined;
  queued?: boolean | undefined;
  attempts?: readonly { pending?: true | undefined; localId?: string | undefined }[] | undefined;
}): string | undefined {
  const last = entry.attempts?.at(-1);
  if (last?.pending && last.localId !== undefined) return last.localId;
  return entry.role === 'user' && entry.localId && (entry.seq === undefined || entry.queued)
    ? entry.localId
    : undefined;
}

/** What a message sent to this chat now would wait for, or null when it would go at once. */
export function useHoldLine(row: Pick<ChatRow, 'hostId' | 'chatStatus'>): string | null {
  return holdLine(useStatusLine(row.chatStatus), useHostName(row.hostId));
}

/**
 * The delivery state of one message of a chat, read from the outbox, the link and the chat's server status. `lane` is
 * where the outbox keeps it, when that is not the chat's own; `held` says the server has it and its host does not yet.
 */
export function useDeliveryState(
  chatId: string,
  localId: string,
  { lane = chatId, held = false }: { lane?: string; held?: boolean } = {},
): DeliveryState {
  const v = useOutboxVersion();
  const entry = useMemo(() => outbox.get(lane, localId), [lane, localId, v]);
  const chatStatus = useChatStore((s) => s.chats[chatId]?.chatStatus);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const shown = useChatStore((s) => rowsStateOf(s.timelines[chatId] ?? []).held.byKey.get(localId));
  const status = useStatusLine(chatStatus);
  const hostName = useHostName(hostId);
  const sent = useUploadProgress((s) =>
    entry?.kind === 'turn'
      ? inFlightOf(
          s,
          localId,
          entry.files.filter((f) => !f.ref).map((f) => f.key),
        )
      : 0,
  );
  const above = useMemo(() => outbox.ahead(lane, localId), [lane, localId, v]);
  const [, tick] = useState(0);
  const now = Date.now();
  const first = above[0];
  const blocked =
    first?.kind === 'change' && phaseOf(first, now) === 'notSent'
      ? 'change'
      : above.some(
          (e) =>
            phaseOf(e, now) === 'notSent' ||
            deliveryStateOf(e, false, status, hostName, now).line !== null,
        );
  const due = [entry, ...above].reduce<number | null>((soonest, e) => {
    const at = e ? nextChangeAt(e, now) : null;
    return at !== null && (soonest === null || at < soonest) ? at : soonest;
  }, null);
  // A message says Sending… a second after it was handed over and turns to not sent at its hour, as does the one
  // it may wait for, so it is drawn again then.
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, due - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [due]);
  if (!entry && shown?.refused) return refusedState(shown.refused);
  return deliveryStateOf(
    entry,
    shown?.queued === true || held,
    status,
    hostName,
    now,
    blocked,
    sent,
  );
}
