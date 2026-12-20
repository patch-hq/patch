// Delivery owns redelivery: what was sent and not yet acknowledged is sent again when the link comes up, and, for what
// belongs to one host, when that host returns. Each held thing keeps its own timers; this decides when they go.

import type { Connection } from '../connection/connection.js';
import { hostReturned } from '../events/presence.js';
import { useChatStore } from '../chat/store.js';
import { callCommands } from './callCommands.js';
import { outbox } from './outbox.js';
import { permissionResponses } from './permissionResponses.js';

export * from './callCommands.js';
export * from './outbox.js';
export * from './permissionResponses.js';
export * from './retransmit.js';

/** Whether a chat belongs to `hostId`. A chat the roster does not hold yet is sent again: the host dedups. */
const onHost = (hostId: string) => (chatId: string) => {
  const row = useChatStore.getState().chats[chatId];
  return row === undefined || row.hostId === hostId;
};

export function registerDelivery(conn: Connection): void {
  conn.onLink({
    // The server's surface-to-host buffer is gone across a restart, so everything still held is sent again.
    authenticated: () => {
      outbox.reconnected();
      permissionResponses.redeliver();
      callCommands.redeliver();
    },
    // The turns outlive the socket in the outbox; only the delivery timers are dropped.
    stopped: () => {
      permissionResponses.reset();
      callCommands.reset();
    },
  });
  // A copy lost to a flap when the host's buffer flushed would never arrive.
  conn.listen(hostReturned, (hostId) => {
    const here = onHost(hostId);
    outbox.reconnected(here);
    permissionResponses.redeliver((event) => event.chatId === undefined || here(event.chatId));
    callCommands.redeliver();
  });
}
