import { rehomeChat, type ChatMove } from '../chat-rehome.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';

/** Moves a chat to another host. */
export function buildRehome(
  core: CoreArea,
  deps: { hub: WsHub },
): (move: ChatMove) => Promise<void> {
  return async (move) => {
    await rehomeChat(
      {
        chatState: core.chatState,
        records: core.store.records,
        ingest: core.hostIngest,
        hostLink: core.hostLink,
        broadcast: (event) => deps.hub.broadcastChatState(event),
        idGenerator: core.idGenerator,
      },
      move,
    );
  };
}
