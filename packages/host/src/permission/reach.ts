// Which chats a chat works on without asking: its lineage (wire `lineage.ts`), from this host's own record.

import { inLineage, type Lineage } from '@patch/wire';
import type { Daemon } from '../chatRunner.js';
import type { ChatState } from '../chatState.js';

type Started = Pick<ChatState, 'chatId' | 'spawnedByChatId' | 'subagent'>;
type Chats = Pick<Daemon, 'chatState'>;

const lineage = (chatId: string, chat: Started | undefined): Lineage => ({
  chatId,
  startedBy: chat?.spawnedByChatId ?? chat?.subagent?.parentChatId,
});

/** A chat this host has no record of is in nobody's lineage here; the server decides about it. */
export const isRelated = (chatId: string, targetChatId: string, { chatState }: Chats): boolean =>
  inLineage(
    lineage(chatId, chatState.get(chatId)),
    lineage(targetChatId, chatState.get(targetChatId)),
  );
