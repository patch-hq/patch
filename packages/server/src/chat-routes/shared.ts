import type { FastifyReply } from 'fastify';
import type { ChatInputSource, ChatSummary } from '@patch/wire';
import type { AuthedCaller } from '../caller/caller.js';
import { unknownChatReply } from '../unknown-chat.js';
import type { ChatRoutesDeps } from './index.js';

export const sendUnknownChat = (reply: FastifyReply, chatId: string): FastifyReply => {
  const { status, body } = unknownChatReply(chatId);
  return reply.code(status).send(body);
};

/** The chat whose agent asks, as the message it sends or the chat it starts carries it; undefined for a person. */
export async function askingSource(
  deps: Pick<ChatRoutesDeps, 'roster'>,
  caller: AuthedCaller,
): Promise<Extract<ChatInputSource, { kind: 'chat' }> | undefined> {
  if (caller.kind !== 'allowed-agent') return undefined;
  const title = (await deps.roster.get(caller.chatId))?.name ?? null;
  return { kind: 'chat', chatId: caller.chatId, title };
}

/** The chat's row, or undefined after answering 404 for it. */
export async function knownChat(
  deps: Pick<ChatRoutesDeps, 'chatState'>,
  reply: FastifyReply,
  chatId: string,
): Promise<ChatSummary | undefined> {
  const row = await deps.chatState.open(chatId);
  if (!row) sendUnknownChat(reply, chatId);
  return row;
}
