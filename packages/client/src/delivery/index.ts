// Delivery owns redelivery: what the outbox holds is sent again when the server greets us, and what is held for
// one host goes when that host returns.

import type { Connection } from '../connection/connection.js';
import { hostReturned } from '../events/presence.js';
import { useChatStore } from '../chat/store.js';
import { changeFrames } from '../changes/frames.js';
import { outbox } from './outbox.js';

export * from './outbox.js';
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
      changeFrames.ordersDrafts(ok.draftEditTimes === true);
      outbox.reconnected();
    },
    // A change waiting on an answer will not get one from a socket that has closed, or that another has taken the place
    // of; it goes again with the next. The close of one already replaced can come long after, on a dead link, and says
    // nothing of what its successor is waiting for.
    opened: () => changeFrames.dropped(),
    closed: ({ current }) => {
      if (current) changeFrames.dropped();
    },
  });
  // Only what is held for that host goes; what is in flight is waiting for its answer.
  conn.listen(hostReturned, (hostId) => {
    const here = onHost(hostId);
    outbox.hostReturned(here);
    // An answer the host never echoed may have gone down with it; it is sent again, and the host echoes a repeat.
    changeFrames.hostBack((chatId) => chatId === undefined || here(chatId));
  });
}
