// Which chats a chat is shown and works on without asking: its lineage (wire `lineage.ts`), from this host's own record.

import type { FastifyRequest } from 'fastify';
import { inLineage, type Lineage } from '@patch/wire';
import type { Daemon } from '../chatRunner.js';
import type { ChatState } from '../chatState.js';
import { callerOf } from '../control/caller.js';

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

/** The chats of this host a listing shows the caller: all of them to a person's own terminal, its lineage to a chat. */
export function shownChats(
  req: FastifyRequest,
  daemon: Pick<Daemon, 'listAll' | 'chatState'>,
): ChatState[] {
  const caller = callerOf(req);
  const all = daemon.listAll();
  return caller.kind === 'host'
    ? all
    : all.filter((c) => isRelated(caller.chatId, c.chatId, daemon));
}
