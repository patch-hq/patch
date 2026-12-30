// What a surface can do to a still-pending queued message (spec/04 ## Message queueing): remove it, run
// it next (interrupting the running turn), or replace its text.

import type { ChatEventEntry } from '../chat/types.js';
import { changeNow } from '../changes/submit.js';
import type { DeliveryState } from '../delivery/state.js';

/**
 * Cancel a queued turn. Nothing is removed here: the message leaves the list when the server's
 * `chat.dequeued` says it has, or stays with an error if it refuses (`chat.queue_refused`).
 */
export function unqueueMessage(chatId: string, localId: string): void {
  changeNow('chat.unqueue', { chatId, localId });
}

/**
 * Whether Send now can do anything: not while the link or the host is away or the host is short of
 * memory. An approval only pauses the running turn, which Send now interrupts.
 */
export function canSendNow(entry: ChatEventEntry, delivery: DeliveryState | null): boolean {
  const held = entry.delivery?.when === 'held' && entry.delivery.reason !== 'approval';
  return !held && delivery?.phase !== 'waiting';
}

/** Interrupt the running turn so the queue starts draining now. Never reorders the queue (spec/04 § Promote). */
export function promoteMessage(chatId: string, localId: string): void {
  changeNow('chat.promote', { chatId, localId });
}

// The text of each edit sent and not yet confirmed, so a refusal can hand it back to the composer.
const sentEdits = new Map<string, string>();

/** The edit text sent for `localId`, once: for a refusal to restore it. */
export function takeSentEdit(localId: string): string | undefined {
  const text = sentEdits.get(localId);
  sentEdits.delete(localId);
  return text;
}

/** Save an edit to a queued message; emptying one (or leaving only whitespace) with no attachments removes it. */
export function editQueuedMessage(chatId: string, entry: ChatEventEntry, text: string): void {
  const localId = entry.localId!;
  if (text.trim().length === 0 && !(entry.attachments && entry.attachments.length > 0)) {
    unqueueMessage(chatId, localId);
    return;
  }
  sentEdits.set(localId, text);
  changeNow('chat.queueEdit', { chatId, localId, message: text });
}
