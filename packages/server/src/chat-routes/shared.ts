import type { FastifyReply, FastifyRequest } from 'fastify';
import { SPECIAL_THREAD_IDS, type ChatSummary } from '@patch/wire';
import { replyForbidden } from '../caller/authority.js';
import { namesAnotherHost, type Caller } from '../caller/caller.js';
import { unknownChatReply } from '../unknown-chat.js';
import type { ChatRoutesDeps } from './index.js';

export const sendUnknownChat = (reply: FastifyReply, chatId: string): FastifyReply => {
  const { status, body } = unknownChatReply(chatId);
  return reply.code(status).send(body);
};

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

/**
 * A host changes its own chats, and the Manager's host any: managing every chat
 * is the Manager's job.
 */
export async function mayChange(
  find: (chatId: string) => Promise<ChatSummary | null | undefined>,
  caller: Caller,
  row: ChatSummary,
): Promise<boolean> {
  if (!namesAnotherHost(caller, row.hostId)) return true;
  const manager = await find(SPECIAL_THREAD_IDS.manager);
  return !!manager && !namesAnotherHost(caller, manager.hostId);
}

/** The chat's row for a request that changes the chat, or undefined after answering. */
export async function chatToChange(
  deps: Pick<ChatRoutesDeps, 'chatState'>,
  req: FastifyRequest,
  reply: FastifyReply,
  caller: Caller,
  chatId: string,
): Promise<ChatSummary | undefined> {
  const row = await knownChat(deps, reply, chatId);
  if (!row || (await mayChange((id) => deps.chatState.open(id), caller, row))) return row;
  replyForbidden(req, reply);
  return undefined;
}
