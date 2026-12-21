import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { rehomeChat, type ChatMove } from '../chat-rehome.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';

/** Moves a chat to another host; the Manager's folder setting follows the folder it is moved to. */
export function buildRehome(
  core: CoreArea,
  deps: { hub: WsHub; settings: SharedSettingsService },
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
    if (move.chatId === SPECIAL_THREAD_IDS.manager && move.folder !== undefined) {
      deps.settings.update({ managerFolder: move.folder });
    }
  };
}
