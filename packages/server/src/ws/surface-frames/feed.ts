import { encode, type FeedFollow } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface } from '../../areas/connections.js';
import type { ChatState } from '../../chat-state.js';
import type { Roster } from '../../roster.js';
import type { SurfaceCalls } from '../../voice/surface-calls.js';
import type { ChatHistory } from '../history.js';
import { sendControlError, type FrameTable } from './table.js';

/** A device that missed more chat changes than this reloads the chat index instead of being sent each. */
export const FEED_RESUME_MAX = 500;

export interface FeedFrameDeps {
  roster: Pick<Roster, 'feedPosition' | 'changedSince'>;
  chatState: Pick<ChatState, 'open' | 'stateEventFor'>;
  history: Pick<ChatHistory, 'watch' | 'follow'>;
  surfaceCalls: Pick<SurfaceCalls, 'chatsHeldBy'>;
}

/**
 * What a surface may follow. A voice-app surface follows only the chat of a call
 * it holds (spec/07 § What its credential can do); any other chat it names is
 * dropped from the list, and logged. Every other surface follows what it asks.
 */
function followable(
  deps: FeedFrameDeps,
  conn: ConnectedSurface,
  asked: readonly FeedFollow[],
  log: Logger,
): readonly FeedFollow[] {
  if (conn.surfaceKind !== 'voice-app') return asked;
  conn.wantedFollow = asked;
  const held = deps.surfaceCalls.chatsHeldBy(conn.surfaceId);
  const dropped = asked.filter((f) => !held.has(f.chatId));
  if (dropped.length > 0) {
    log.warn(
      { surfaceId: conn.surfaceId, chatIds: dropped.map((f) => f.chatId) },
      'voice-only app refused: follow of a chat it holds no call on',
    );
  }
  return asked.filter((f) => held.has(f.chatId));
}

/**
 * A voice-app surface's calls changed: follow the chats it had asked for that it now
 * holds a call on, from where it said it held them, and no longer one it has left.
 */
export function refollowVoiceApp(deps: FeedFrameDeps, conn: ConnectedSurface): void {
  if (conn.wantedFollow === undefined || conn.followedChats === undefined) return;
  const held = deps.surfaceCalls.chatsHeldBy(conn.surfaceId);
  const followed = conn.followedChats;
  for (const chatId of followed) if (!held.has(chatId)) followed.delete(chatId);
  const added = conn.wantedFollow.filter((f) => held.has(f.chatId) && !followed.has(f.chatId));
  if (added.length === 0) return;
  for (const f of added) followed.add(f.chatId);
  deps.history.follow(conn, added);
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
    'feed.resume': async (event, conn, log) => {
      const latest = await deps.roster.feedPosition();
      const missed =
        event.after !== undefined && event.after <= latest
          ? await deps.roster.changedSince(event.after, FEED_RESUME_MAX + 1)
          : null;
      if (missed === null || missed.length > FEED_RESUME_MAX) {
        // Nothing to continue from: the device reloads the chat index.
        conn.socket.send(encode({ type: 'feed.reset', feedPos: latest }));
      } else {
        for (const row of missed) {
          await deps.chatState.open(row.chatId);
          const state = deps.chatState.stateEventFor(row.chatId);
          if (state) conn.socket.send(encode(state));
        }
      }
      const follow = followable(deps, conn, event.follow, log);
      conn.followedChats = new Set(follow.map((f) => f.chatId));
      deps.history.follow(conn, follow);
    },
    'feed.follow': (event, conn, log) => {
      const before = conn.followedChats ?? new Set<string>();
      const follow = followable(deps, conn, event.follow, log);
      const now = new Set(follow.map((f) => f.chatId));
      conn.followedChats = now;
      for (const chatId of [...conn.watchedChats])
        if (!now.has(chatId)) conn.watchedChats.delete(chatId);
      // Every chat newly followed is caught up from the position the device holds,
      // even one this socket already watched: watching sends only what happens
      // next, never what the device has not got.
      deps.history.follow(
        conn,
        follow.filter((f) => !before.has(f.chatId)),
      );
    },
  };
}
