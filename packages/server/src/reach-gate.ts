// Which chats a chat may reach (spec/03 § Cross-chat tools): itself and its lineage, or any chat once the
// account turns on `agentsControlChats`. Every cross-chat action and read asks here and nowhere else.

import { HOST_CALLER_ID, agentsControlChatsOff, type ChatSummary } from '@patch/wire';
import type { ChatState } from './chat-state.js';

type Row = Pick<ChatSummary, 'chatId' | 'hostId' | 'parentChatId' | 'subagentOf'>;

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
  /**
   * What `fromHostId`, asking as `sourceChatId`, may be shown. With the switch off the id is only
   * the host's word, so it counts for a chat that host holds. `HOST_CALLER_ID` is a person at
   * that host's command line, which the server cannot tell from the host itself: it gets that
   * host's own chats.
   */
  const sees = async (sourceChatId: string, fromHostId: string): Promise<(row: Row) => boolean> => {
    if (switchOn()) return () => true;
    if (sourceChatId === HOST_CALLER_ID) return (row) => row.hostId === fromHostId;
    const source = await chatState.open(sourceChatId);
    if (source?.hostId !== fromHostId) return () => false;
    return (row) => inLineage(source, row);
  };

  return {
    /** The rows of a listing the source may be shown. */
    sees,
    switchOn,

    /** A target the server holds no chat for is nothing to reach: the action itself reports it missing. */
    async mayReach(
      sourceChatId: string,
      fromHostId: string,
      targetChatId: string,
    ): Promise<boolean> {
      const shown = await sees(sourceChatId, fromHostId);
      const target = await chatState.open(targetChatId);
      return !target || shown(target);
    },
  };
}
