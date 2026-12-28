// What a chat id may look like. Ids are ULIDs, provider session UUIDs, `thread_manager`,
// `jobchat-<job>[-<key>]` and the artifact store's `_templates`. One from an address becomes a
// folder name and part of links, so nothing a path or a URL parser gives a meaning to is an id:
// not in an address, not on a new chat a surface asks for, not on one a host announces.

import type { FastifyInstance, FastifyRequest } from 'fastify';

const CHAT_ID_RE = /^[A-Za-z0-9_-]+$/;

export const NOT_A_CHAT_ID = 'a chat id is letters, digits, _ and -';

export function safeChatId(chatId: string): boolean {
  return CHAT_ID_RE.test(chatId);
}

/** The chat a request's address names, if its route takes one. */
export function chatInAddress(req: FastifyRequest): string | undefined {
  const params = req.params as { chatId?: string; id?: string };
  return req.routeOptions.url?.startsWith('/api/chats/:id') ? params.id : params.chatId;
}

/** Answers 404 for any route given something that is not a chat id where its address names a chat. */
export function registerChatIdCheck(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const chatId = chatInAddress(req);
    if (chatId === undefined || safeChatId(chatId)) return;
    return reply.code(404).send({ error: 'chat_not_found', message: NOT_A_CHAT_ID });
  });
}
