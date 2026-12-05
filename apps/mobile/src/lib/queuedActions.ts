// spec/04 ## Message queueing — what a surface can do to a still-pending queued
// message: remove it, run it next (interrupting the running turn), or replace
// its text. Mirrors the web ChatRoute handlers, over the same wire frames.

import type { ChatEventEntry } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { getWs } from '../api/ws';
import { type FailedVerb, errorCopy } from '@patch/wire';

function send(what: FailedVerb, event: Parameters<ReturnType<typeof getWs>['send']>[0]): void {
  try {
    getWs().send(event);
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed(what), { detail: (err as Error).message });
  }
}

/**
 * Cancel a queued turn. Nothing is removed here: the message leaves the list when the server's
 * `chat.dequeued` says it has, or stays with an error if it refuses (`chat.queue_refused`).
 */
export function unqueueMessage(chatId: string, localId: string): void {
  send('unqueue', { type: 'chat.unqueue_request', chatId, localId });
}

/**
 * Interrupt the running turn so the queue starts draining now. Never reorders
 * the queue (spec/04 § Promote).
 */
export function promoteMessage(chatId: string, localId: string): void {
  send('promote', { type: 'chat.promote_request', chatId, localId });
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
  send('edit', {
    type: 'chat.edit_queued_request',
    chatId,
    localId,
    message: text,
  });
}
