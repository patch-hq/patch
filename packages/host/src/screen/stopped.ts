// The chats a person stopped using the screen, kept on each chat's own record so a host restart
// does not let one back in (spec/02 § Screen control).

import type { MetaStore } from '../meta.js';
import type { StoppedChats } from './session.js';

export function stoppedChats(meta: MetaStore): StoppedChats {
  const set = (chatId: string, screenStopped: boolean): void =>
    void meta.update(chatId, (m) => ({ ...m, screenStopped }));
  return {
    has: (chatId) => meta.read(chatId)?.screenStopped === true,
    add(chatId) {
      set(chatId, true);
      return this as Set<string>;
    },
    delete(chatId) {
      set(chatId, false);
      return true;
    },
  };
}
