import type { ChatFrameDeps } from './chat.js';
import type { FrameTable } from './table.js';

/**
 * The server's queue holds every waiting message (spec/04 § Message queueing) and
 * answers the controls for them itself. One it no longer holds has already been
 * handed to the host, which has no queue to ask.
 */
export function queueFrames(deps: Pick<ChatFrameDeps, 'serverQueue'>): FrameTable {
  const queue = deps.serverQueue;
  if (!queue) return {};
  return {
    'chat.unqueue_request': (event, conn) => {
      if (!queue.unqueue(event.chatId, event.localId) && !queue.passToHost(event, conn.surfaceId)) {
        queue.refuse('unqueue', event.chatId, event.localId, conn.surfaceId);
      }
    },
    'chat.edit_queued_request': (event, conn) => {
      if (
        !queue.edit(event.chatId, event.localId, event.message) &&
        !queue.passToHost(event, conn.surfaceId)
      ) {
        queue.refuse('edit', event.chatId, event.localId, conn.surfaceId);
      }
    },
    'chat.promote_request': (event, conn) => {
      if (
        !queue.promote(event.chatId, event.localId, conn.surfaceId) &&
        !queue.passToHost(event, conn.surfaceId)
      ) {
        queue.refuse('promote', event.chatId, event.localId, conn.surfaceId);
      }
    },
  };
}
