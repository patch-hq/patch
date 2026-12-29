// Which chats a chat always reaches (spec/10 § Callers): itself, the chat that started it and the
// chats it started. A subagent only reads the chat it works for. The server and every host read this one rule.

import type { ChatSummary } from './chat-summary.js';

/** A chat and the chat that started it: its parent, or the chat a subagent belongs to. */
export interface Lineage {
  chatId: string;
  startedBy?: string | undefined;
  /** Set on a subagent: the chat it works for. */
  subagentOf?: string | undefined;
}

export const lineageOf = (
  row: Pick<ChatSummary, 'chatId' | 'parentChatId' | 'subagentOf'>,
): Lineage => ({
  chatId: row.chatId,
  startedBy: row.parentChatId ?? row.subagentOf,
  subagentOf: row.subagentOf,
});

export const inLineage = (source: Lineage, target: Lineage): boolean =>
  target.chatId === source.chatId ||
  source.startedBy === target.chatId ||
  target.startedBy === source.chatId;

/** Whether being in the lineage is reason enough for `source` to do `action` to `target`. */
export const mayUnasked = (source: Lineage, target: Lineage, action: string): boolean =>
  inLineage(source, target) && (action === 'chat.read' || source.subagentOf !== target.chatId);

/** The `sourceChatId` a host sends for a person at its command line, who is no chat and has no lineage. */
export const HOST_CALLER_ID = 'cli';
