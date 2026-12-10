import { encode } from '@patch/wire';
import type { ChatRegistry } from '../../chat-registry.js';
import type { ChatHistory } from '../history.js';
import { sendControlError, type FrameTable } from './table.js';

export interface FeedFrameDeps {
  chatRegistry: Pick<ChatRegistry, 'feedPosition' | 'changedSince' | 'stateEventFor'>;
  history: Pick<ChatHistory, 'watch' | 'follow'>;
}

/** A surface reading chat records and following chats on the account feed (spec/03 § Account feed). */
export function feedFrames(deps: FeedFrameDeps): FrameTable {
  return {
    'chat.history_request': (event, conn) => {
      if (event.after !== undefined && event.before !== undefined) {
        sendControlError(
          conn,
          'invalid_frame',
          'chat.history_request: at most one of after and before',
          event.chatId,
        );
        return;
      }
      deps.history.watch(conn, event);
    },
    'feed.resume': (event, conn) => {
      const registry = deps.chatRegistry;
      const latest = registry.feedPosition();
      if (event.after === undefined || event.after > latest) {
        // Nothing to continue from: the device reloads the chat index.
        conn.socket.send(encode({ type: 'feed.reset', feedPos: latest }));
      } else {
        for (const row of registry.changedSince(event.after)) {
          const state = registry.stateEventFor(row.chatId);
          if (state) conn.socket.send(encode(state));
        }
      }
      conn.followedChats = new Set(event.follow.map((f) => f.chatId));
      deps.history.follow(conn, event.follow);
    },
    'feed.follow': (event, conn) => {
      const before = conn.followedChats ?? new Set<string>();
      const now = new Set(event.follow.map((f) => f.chatId));
      conn.followedChats = now;
      for (const chatId of [...conn.watchedChats])
        if (!now.has(chatId)) conn.watchedChats.delete(chatId);
      // Every chat newly followed is caught up from the position the device holds,
      // even one this socket already watched: watching sends only what happens
      // next, never what the device has not got.
      deps.history.follow(
        conn,
        event.follow.filter((f) => !before.has(f.chatId)),
      );
    },
  };
}
