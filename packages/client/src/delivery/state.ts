import { rowsStateOf } from '@patch/wire/rows';
import { DELIVERY_WORDS, deliveryHostWords } from '@patch/wire';
import { expiresAt, notSentDetail, notSentReason, phaseOf, type QueueEntry } from '@patch/outbox';
import { useEffect, useMemo, useState } from 'react';
import { useChatStore } from '../chat/store.js';
import { useOutboxVersion } from '../changes/hooks.js';
import { useStatusLine, type StatusLine } from '../lib/link.js';
import { useHostName } from '../stores/presenceStore.js';
import { outbox } from './outbox.js';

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
  /** Files out of the total are on the server; `failed` is the upload that did not make it. */
  upload: { done: number; total: number; failed: boolean } | null;
}

const NONE = { line: null, detail: null, upload: null } as const;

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
 * server holding it behind a running turn or an away host. Pure; the hook feeds it.
 */
export function deliveryStateOf(
  entry: QueueEntry | undefined,
  queued: boolean,
  status: StatusLine | null,
  hostName: string | null,
  now: number,
): DeliveryState {
  if (entry?.kind === 'turn') {
    const done = entry.files.filter((f) => f.ref).length;
    const upload = { done, total: entry.files.length, failed: entry.failure?.stage === 'upload' };
    const phase = phaseOf(entry, now);
    if (phase === 'notSent') {
      return {
        phase,
        line: notSentReason(entry, now),
        detail: notSentDetail(entry),
        upload: upload.failed ? upload : null,
      };
    }
    if (phase === 'uploading') return { phase, ...NONE, upload };
  } else if (!queued) {
    return { phase: 'delivered', ...NONE };
  }
  const line = holdLine(status, hostName);
  return line === null
    ? { phase: entry ? 'sending' : 'delivered', ...NONE }
    : { phase: 'waiting', ...NONE, line };
}

/** The delivery state of one message in a chat's transcript, read from the outbox, the link and the chat's server status. */
export function useDeliveryState(chatId: string, localId: string): DeliveryState {
  const v = useOutboxVersion();
  const entry = useMemo(() => outbox.get(chatId, localId), [chatId, localId, v]);
  const chatStatus = useChatStore((s) => s.chats[chatId]?.chatStatus);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const queued = useChatStore(
    (s) => rowsStateOf(s.timelines[chatId] ?? []).held.byKey.get(localId)?.queued === true,
  );
  const status = useStatusLine(chatStatus);
  const hostName = useHostName(hostId);
  const [, tick] = useState(0);
  const expiry = entry && entry.attempts === 0 && !entry.failure ? expiresAt(entry) : null;
  // A message that has not been handed over turns to not sent at its hour, so it is drawn again then.
  useEffect(() => {
    if (expiry === null) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, expiry - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [expiry]);
  return deliveryStateOf(entry, queued, status, hostName, Date.now());
}
