// Which chats a chat may reach (spec/03 § Cross-chat tools): itself and its lineage, or any chat once the
// account turns on `agentsControlChats`. Every cross-chat action and read asks here and nowhere else.

import { HOST_CALLER_ID, agentsControlChatsOff, type ChatSummary } from '@patch/wire';
import type { ChatState } from './chat-state.js';

type Row = Pick<ChatSummary, 'chatId' | 'parentChatId' | 'subagentOf'>;

const startedBy = (row: Row): string | undefined => row.parentChatId ?? row.subagentOf;

const inLineage = (source: Row, target: Row): boolean =>
  target.chatId === source.chatId ||
  startedBy(source) === target.chatId ||
  startedBy(target) === source.chatId;

export const switchOff = (action: string): { code: 'forbidden'; message: string } => ({
  code: 'forbidden',
  message: agentsControlChatsOff(action),
});

export type ReachGate = ReturnType<typeof reachGate>;

export function reachGate(chatState: Pick<ChatState, 'open'>, switchOn: () => boolean) {
  /** The source's row while it is held to its lineage; a chat the server holds no row for has no lineage. */
  const confined = async (sourceChatId: string): Promise<Row | undefined> =>
    switchOn() || sourceChatId === HOST_CALLER_ID
      ? undefined
      : ((await chatState.open(sourceChatId)) ?? { chatId: sourceChatId });

  return {
    confined,

    /** A target the server holds no chat for is nothing to reach: the action itself reports it missing. */
    async mayReach(sourceChatId: string, targetChatId: string): Promise<boolean> {
      const source = await confined(sourceChatId);
      if (!source) return true;
      const target = await chatState.open(targetChatId);
      return !target || inLineage(source, target);
    },

    /** The rows of a listing the source may be shown. */
    async sees(sourceChatId: string): Promise<(row: Row) => boolean> {
      const source = await confined(sourceChatId);
      return (row) => !source || inLineage(source, row);
    },
  };
}
