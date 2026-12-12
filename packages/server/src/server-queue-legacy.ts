// The queue's rules for a host that does not take a message straight in (older than SESSION_HOST_PROTOCOL;
// spec/04 § Message queueing). Such a host cannot hold work of its own, so the server holds it: the host asks for
// it at a tool boundary (`patch.queue_pull.request`), and otherwise it is handed over one message at a time when the
// chat goes idle. A host that takes messages straight in uses none of this.

import { ownsTurn, type ChatInputEvent } from '@patch/wire';
import type { QueueItem } from './server-queue.js';

/** What these rules need of the queue they run on. */
export interface LegacyQueueView {
  queues: Map<string, QueueItem[]>;
  /** Send-now watermark per chat: the `queueSeq` of the last message a person pressed ↑ on. */
  sendNow: Map<string, number>;
  hand(host: string, chatId: string, item: QueueItem): boolean;
  save(): void;
  noteDelivered(chatId: string, localIds: string[]): void;
  refresh(chatId: string): void;
}

/** The host asked, at a tool boundary: everything waiting for this chat, oldest first. */
export function pullWaiting(q: LegacyQueueView, chatId: string): ChatInputEvent[] {
  const items = q.queues.get(chatId);
  if (!items) return [];
  // The leading run of plain messages, in order: a turn that needs its own run
  // stops it, so nothing is delivered ahead of one queued before it.
  const waiting: QueueItem[] = [];
  for (const item of items) {
    if (item.sent) continue;
    if (ownsTurn(item.event)) break;
    waiting.push(item);
  }
  if (waiting.length === 0) return [];
  const rest = items.filter((i) => !waiting.includes(i));
  if (rest.length === 0) q.queues.delete(chatId);
  else q.queues.set(chatId, rest);
  q.noteDelivered(
    chatId,
    waiting.map((i) => i.localId),
  );
  q.save();
  q.refresh(chatId);
  return waiting.map((i) => i.event);
}

/**
 * The chat can take a message: a send now (↑) hands over everything up to the one pressed, in order;
 * otherwise the queue goes one message at a time.
 */
export function releaseOneAtATime(
  q: LegacyQueueView,
  chatId: string,
  host: string,
  item: QueueItem,
): void {
  const mark = q.sendNow.get(chatId);
  if (mark !== undefined && item.queueSeq <= mark) {
    for (const next of q.queues.get(chatId) ?? []) {
      if (next.sent) continue;
      if (next.queueSeq > mark || !q.hand(host, chatId, next)) break;
    }
    q.sendNow.delete(chatId);
    q.save();
    return;
  }
  if (q.hand(host, chatId, item)) q.save();
}
