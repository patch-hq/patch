// Delivery owns redelivery: what was sent and not yet acknowledged is sent again when the server greets us, and what is held for
// one host goes when that host returns. Each held thing keeps its own timers; this decides when they go.

import type { Connection } from '../connection/connection.js';
import { hostReturned } from '../events/presence.js';
import { useChatStore } from '../chat/store.js';
import { changeFrames } from '../changes/frames.js';
import { callCommands } from './callCommands.js';
import { outbox } from './outbox.js';
import { permissionResponses } from './permissionResponses.js';

export * from './callCommands.js';
export * from './outbox.js';
export * from './permissionResponses.js';
export * from './retransmit.js';
export * from './state.js';
export * from './uploadProgress.js';

/** Whether a chat belongs to `hostId`: its row says, or for a new chat the host its spawn names. A chat with neither is tried again; the host dedups. */
function onHost(hostId: string): (chatId: string) => boolean {
  const spawned = new Map<string, string>();
  for (const e of outbox.list()) {
    if (e.kind === 'change' && e.name === 'chat.spawn') {
      spawned.set(e.lane, (e.body as { hostId: string }).hostId);
    }
  }
  const { chats } = useChatStore.getState();
  return (chatId) => {
    const host = chats[chatId]?.hostId ?? spawned.get(chatId);
    return host === undefined || host === hostId;
  };
}

export function registerDelivery(conn: Connection): void {
  conn.own('change.result', (event) => changeFrames.result(event));
  conn.onLink({
    // The server's surface-to-host buffer is gone across a restart, so everything still held is sent again.
    authenticated: (ok) => {
      changeFrames.takesChanges(ok.changes === true);
      outbox.reconnected();
      permissionResponses.redeliver();
      callCommands.redeliver();
    },
    // A change waiting on an answer will not get one from a socket that has closed; it goes again with the next.
    closed: () => changeFrames.dropped(),
    // The turns outlive the socket in the outbox; only the delivery timers are dropped.
    stopped: () => {
      permissionResponses.reset();
      callCommands.reset();
    },
  });
  // Only what is held for that host goes; what is in flight is waiting for its answer.
  conn.listen(hostReturned, (hostId) => {
    const here = onHost(hostId);
    outbox.hostReturned(here);
    permissionResponses.redeliver((event) => event.chatId === undefined || here(event.chatId));
    callCommands.redeliver();
  });
}
