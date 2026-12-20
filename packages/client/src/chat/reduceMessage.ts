import { headCodePoints, isRecoveryNotice } from '@patch/wire';
import { lineOf, stripVoicePrefix } from '@patch/wire/rows';
import { bump } from './draft.js';
import type { Handlers } from './draft.js';

/** What a chat's row takes from a message; the transcript itself is built from the same events. */
export const messageHandlers: Handlers = {
  'chat.message_delta': (d, e) => {
    bump(d, e.chatId, e.messageSeq);
  },

  'chat.message': (d, e) => {
    const prev = d.chats[e.chatId];
    const content =
      e.role === 'user' || e.role === 'assistant' ? stripVoicePrefix(e.content) : e.content;
    // The agent's reply is what a list card shows, not a failure, a divider or a notice the host wrote itself.
    const said =
      e.role === 'assistant' &&
      !e.error &&
      !e.synthetic &&
      !isRecoveryNotice(e) &&
      lineOf(e) === null;
    bump(d, e.chatId, e.seq, {
      ...(said ? { lastReply: headCodePoints(content, 140) } : {}),
      // Only a real agent message makes a chat unread.
      ...(e.role === 'assistant' && !e.error && e.content.trim() !== ''
        ? { lastMessageSeq: Math.max(prev?.lastMessageSeq ?? -1, e.seq) }
        : {}),
      // The preview is the first user message, seeded once.
      ...(e.role === 'user' && prev?.preview == null
        ? { preview: headCodePoints(content, 140) }
        : {}),
      // A user turn ends any call before it; a cancelled call never gets a result.
      ...(e.role === 'user' && e.retryOfSeq === undefined ? { openCallIds: [] } : {}),
    });
  },

  'chat.error': (d, e) => {
    if (e.seq !== undefined) bump(d, e.chatId, e.seq);
  },
};
