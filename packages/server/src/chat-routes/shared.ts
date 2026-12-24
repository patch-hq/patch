import type { FastifyReply, FastifyRequest } from 'fastify';
import { agentsControlChatsOff, type ChatSummary } from '@patch/wire';
import type { Caller } from '../caller/caller.js';
import { routeOf } from '../logging.js';
import type { ReachGate } from '../reach-gate.js';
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
 * Who may change a chat: a person, or a host, any chat of the account; an agent the chats it reaches
 * (`reach-gate.ts`), wherever they are.
 */
export async function mayChange(
  gate: Pick<ReachGate, 'mayReach'>,
  caller: Caller,
  row: ChatSummary,
): Promise<boolean> {
  return caller.kind !== 'agent' || gate.mayReach(caller.chatId, caller.hostId, row.chatId);
}

/** The chat's row for a request that changes the chat, or undefined after answering. */
export async function chatToChange(
  deps: Pick<ChatRoutesDeps, 'chatState' | 'gate'>,
  req: FastifyRequest,
  reply: FastifyReply,
  caller: Caller,
  chatId: string,
): Promise<ChatSummary | undefined> {
  const row = await knownChat(deps, reply, chatId);
  if (!row || (await mayChange(deps.gate, caller, row))) return row;
  refuseChange(req, reply, chatId);
  return undefined;
}

/** The answer to an agent asking to change a chat it does not reach. */
export const refuseChange = (
  req: FastifyRequest,
  reply: FastifyReply,
  chatId: string,
): FastifyReply =>
  reply.code(403).send({
    error: 'forbidden',
    message: agentsControlChatsOff(`${req.method} ${routeOf(req)} on chat ${chatId}`),
  });
