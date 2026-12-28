import type { FastifyReply } from 'fastify';
import type { ChatSummary } from '@patch/wire';
import type { Caller } from '../caller/caller.js';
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

/** The chats of a listing the caller may be shown: every one, or for an agent the ones it reaches. */
export async function seenBy(
  gate: Pick<ReachGate, 'sees'>,
  caller: Caller,
): Promise<(row: ChatSummary) => boolean> {
  return caller.kind === 'agent' ? gate.sees(caller.chatId, caller.hostId) : () => true;
}
