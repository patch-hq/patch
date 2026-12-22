// A host answers a lifecycle request for a chat it no longer has with `chat_not_found`. Nothing on the host can
// apply the change then, so the server, which holds the row, applies it itself instead of leaving it undone.

import type { ChatStateEvent, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatState } from './chat-state.js';

/** How long a request stays open to the host's answer; a `chat_not_found` later than this is about something else. */
export const ORPHAN_WINDOW_MS = 5 * 60_000;

type Lifecycle = Extract<
  WireEvent,
  { type: 'chat.archive_request' | 'chat.delete_request' | 'chat.hide_request' }
>;

const isLifecycle = (e: WireEvent): e is Lifecycle =>
  e.type === 'chat.archive_request' ||
  e.type === 'chat.delete_request' ||
  e.type === 'chat.hide_request';

export class OrphanLifecycle {
  /** Per chat and request type, the latest request and the host it went to. */
  private readonly asked = new Map<string, { hostId: string; event: Lifecycle; at: number }>();

  constructor(
    private readonly t: {
      chatState: Pick<ChatState, 'held' | 'changeByPerson'>;
      broadcast: (state: ChatStateEvent) => void;
      logger: Pick<Logger, 'warn' | 'error'>;
      now: () => number;
    },
  ) {}

  /** A person's request went to `hostId`. */
  requested(hostId: string, event: WireEvent): void {
    if (!isLifecycle(event)) return;
    this.asked.set(`${event.chatId}\0${event.type}`, { hostId, event, at: this.t.now() });
  }

  /** A frame from `from`: a `chat_not_found` from the chat's owner settles the requests that host could not apply. */
  async heard(event: WireEvent, from: string | null): Promise<void> {
    if (event.type !== 'chat.error' || event.error.code !== 'chat_not_found') return;
    const { chatId } = event;
    const owner = this.t.chatState.held(chatId)?.hostId;
    if (from === null || owner !== from) return;
    for (const type of ['chat.archive_request', 'chat.delete_request', 'chat.hide_request']) {
      const key = `${chatId}\0${type}`;
      const ask = this.asked.get(key);
      if (!ask) continue;
      this.asked.delete(key);
      if (ask.hostId !== from || this.t.now() - ask.at > ORPHAN_WINDOW_MS) continue;
      this.t.logger.warn(
        { chatId, hostId: from, type },
        'host no longer has the chat (chat_not_found): the server applies the change itself',
      );
      try {
        const state = await this.t.chatState.changeByPerson(chatId, ask.event);
        if (state) this.t.broadcast(state);
      } catch (err) {
        this.t.logger.error({ err, chatId, type }, 'orphan lifecycle change not applied');
      }
    }
  }
}
