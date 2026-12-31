// POST /api/chats starts a chat (`chat-starter.ts`). A confirmed spawn is 202, a refusal 400, and silence 503.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isReservedSpecialThread, START_TOOLS_OFF_PROTOCOL } from '@patch/wire';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from '../host-addressing.js';
import { senderOf } from '../caller/caller.js';
import { authed } from '../http/authed.js';
import { NOT_A_CHAT_ID, safeChatId } from '../chat-id.js';
import { askingSource } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const SpawnBody = z
  .object({
    hostId: z.string().min(1),
    folder: z.string().min(1),
    prompt: z.string().optional(),
    name: z.string().optional(),
    parentChatId: z.string().min(1).optional(),
    /** The id the device chose for the chat; a spawn that omits it gets one from the server. */
    chatId: z.string().refine(safeChatId, NOT_A_CHAT_ID).optional(),
    /** Idempotency: a repeat of a spawn that named this id is answered with the chat the first one made. */
    localId: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    permissionMode: z
      .enum(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])
      .optional(),
    preferredAccountId: z.string().min(1).optional(),
    /** The chat this one continues; once the spawn is confirmed the server links the two. */
    continuedFrom: z.string().min(1).optional(),
  })
  .strict();

export function registerSpawnRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  app.post(
    '/api/chats',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = SpawnBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { hostId, folder, localId, continuedFrom } = parsed.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) {
        deps.logger.warn({ hostId, folder }, 'POST /api/chats rejected: unregistered hostId');
        return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      }
      // What the person switched off in the chat this one continues stays off in it.
      let toolsOff: string[] = [];
      if (continuedFrom !== undefined) {
        const old = await deps.roster.get(continuedFrom);
        if (!old) {
          return reply
            .code(404)
            .send({ error: 'chat_not_found', message: `no chat ${continuedFrom} to continue` });
        }
        if (old.continuedIn !== undefined) {
          return reply.code(409).send({
            error: 'already_continued',
            message: 'That chat already continues in a newer chat; carry on from that one',
            continuedIn: old.continuedIn,
          });
        }
        toolsOff = old.disabledTools ?? [];
        // The row moves before the host hears of it, so a host that would drop the list is refused
        // here. A new chat's spawn is refused where it leaves for the host.
        if (
          isReservedSpecialThread(continuedFrom) &&
          old.hostId !== hostId &&
          toolsOff.length > 0 &&
          (deps.hostLink.protocolOf(hostId) ?? 0) < START_TOOLS_OFF_PROTOCOL
        ) {
          return reply.code(409).send({
            error: 'capability_unsupported',
            message: `${deps.registry.hostLabel(hostId)} is offline or too old to keep this chat's switched-off tools off. Bring it online and update it. Nothing was moved.`,
          });
        }
      }
      const source = await askingSource(deps, auth);
      if (continuedFrom !== undefined && isReservedSpecialThread(continuedFrom)) {
        // A chat with a fixed id keeps it: the draft's host and folder are where it lives from now on.
        await deps.rehome({
          chatId: continuedFrom,
          toHostId: hostId,
          folder,
          ...(parsed.data.prompt ? { message: parsed.data.prompt } : {}),
          source,
        });
        return reply.code(202).send({ chatId: continuedFrom, folder, status: 'pending' });
      }
      // The host's own dedupe confirms nothing, so forwarding a repeat would only time out.
      const existing =
        localId === undefined ? undefined : await deps.roster.bySpawnLocalId(localId);
      if (existing) {
        return reply
          .code(202)
          .send({ chatId: existing.chatId, folder: existing.folder, status: 'pending' });
      }

      // And what was switched off in the chat whose agent asks for this one.
      if (auth.kind === 'allowed-agent') {
        const off = (await deps.roster.get(auth.chatId))?.disabledTools ?? [];
        toolsOff = [...new Set([...toolsOff, ...off])];
      }

      const chatId = parsed.data.chatId ?? deps.idGenerator();
      const { prompt, name, parentChatId, model, permissionMode, preferredAccountId } = parsed.data;
      const result = await deps.chatStarter.start(
        senderOf(auth),
        {
          hostId,
          folder,
          chatId,
          ...(source !== undefined ? { source } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(name !== undefined ? { name } : {}),
          ...(parentChatId !== undefined ? { parentChatId } : {}),
          ...(localId !== undefined ? { localId } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
          ...(toolsOff.length > 0 ? { disabledTools: toolsOff } : {}),
        },
        continuedFrom,
      );
      if (result === 'held') return reply.code(202).send({ chatId, folder, status: 'pending' });
      if (result === 'timeout') {
        return reply.code(503).send({
          error: 'daemon_timeout',
          message: 'The host did not confirm the new chat. Try again.',
        });
      }
      if (result !== 'spawned') {
        // No `chatId`: the spawn made no chat. `retractChatId` is the id the refusal was broadcast under, which
        // surfaces drew a "New chat" row for and only this caller knows to retract (spec/04 § Spawn).
        return reply
          .code(400)
          .send({ error: result.code, message: result.message, retractChatId: result.wireChatId });
      }
      if (continuedFrom !== undefined) {
        // The chat exists whatever happens here, so a link that cannot be made is reported on the reply.
        try {
          for (const state of await deps.chatState.linkContinuation(chatId, continuedFrom)) {
            deps.broadcastChatState?.(state);
          }
        } catch (err) {
          const linkError = (err as Error).message;
          deps.logger.error({ chatId, continuedFrom, err: linkError }, 'spawned, but not linked');
          return reply.code(202).send({ chatId, folder, status: 'pending', linkError });
        }
      }
      return reply.code(202).send({
        chatId,
        folder,
        status: 'pending',
        ...(continuedFrom !== undefined ? { continuedFrom } : {}),
      });
    }),
  );
}
