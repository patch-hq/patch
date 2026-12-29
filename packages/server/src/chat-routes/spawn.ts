// POST /api/chats allocates a ULID, forwards a `chat.spawn_request` to the host and waits for the matching
// `chat.spawned` or `chat.error`. A confirmed spawn is 202, a refusal 400, and silence 503: claiming success on a
// timeout once handed a client a chatId the host had never received.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  backendIdForModel,
  backendUsable,
  isReservedSpecialThread,
  pickAvailableModel,
  START_TOOLS_OFF_PROTOCOL,
  type ChatErrorCode,
  type ChatSpawnRequestEvent,
  type Open,
  type WireEvent,
} from '@patch/wire';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from '../host-addressing.js';
import { senderOf } from '../caller/caller.js';
import { authed } from '../http/authed.js';
import { NOT_A_CHAT_ID, safeChatId } from '../chat-id.js';
import { draftRefused } from '../held-refusal.js';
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

/** The host re-reads its backend credential before it creates the chat, so a cold host can take well over 5s. */
const SPAWN_ERROR_WAIT_MS = 20_000;

/** What a host answers a spawn with when it will not make the chat. */
const SPAWN_REFUSALS: ReadonlySet<string> = new Set([
  'no_model_catalogue',
  'account_not_found',
  'folder_not_found',
]);

interface SpawnFailure {
  code: Open<ChatErrorCode>;
  message: string;
  /** The id the refusal went out to every surface under; the caller retracts the row a surface drew for it. */
  wireChatId: string;
}

interface Waiter {
  resolve: (result: SpawnFailure | 'spawned') => void;
  timer: NodeJS.Timeout;
}

export function registerSpawnRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  const waiting = new Map<string, Waiter>();

  const settle = (chatId: string, result: SpawnFailure | 'spawned'): boolean => {
    const w = waiting.get(chatId);
    if (!w) return false;
    waiting.delete(chatId);
    deps.hostLink.forgetSpawn(chatId);
    clearTimeout(w.timer);
    w.resolve(result);
    return true;
  };

  deps.hostLink.onEvent((event: WireEvent, fromHostId: string | null) => {
    // Only a host's answer decides a spawn: a notice the server made itself (no host) is about some other frame.
    if (fromHostId === null) return;
    if (event.type === 'chat.spawned') {
      settle(event.chatId, 'spawned');
      deps.heldRefusal.spawns.forget(event.chatId);
    }
    if (event.type !== 'chat.error') return;
    const answered = settle(event.chatId, {
      code: event.error.code,
      message: event.error.message,
      wireChatId: event.chatId,
    });
    // No request is waiting: the spawn was held for a host that was away, and this is its answer on its return.
    if (!answered && SPAWN_REFUSALS.has(event.error.code)) {
      void recordHeldRefusal(event, fromHostId);
    }
  });

  /** The chat says why it could not start, the way a held message that ran out does: kept, told to every device. */
  async function recordHeldRefusal(
    event: Extract<WireEvent, { type: 'chat.error' }>,
    fromHostId: string,
  ): Promise<void> {
    try {
      const row = await deps.roster.get(event.chatId);
      // Only the chat's own host can refuse its spawn, and only while the server is holding it.
      if (row?.spawnHeld !== true || row.hostId !== fromHostId) return;
      // What the person wrote cannot reach a chat that does not exist. It is written whole into a synced new-chat
      // draft first, and only then taken off the queue, so a failure on the way leaves it where it was.
      const drafted = draftRefused(deps.heldRefusal, {
        chatId: event.chatId,
        hostId: row.hostId,
        folder: row.folder,
        messages: deps.heldMessages(event.chatId),
        logger: deps.logger,
      });
      deps.dropHeld(event.chatId);
      const why = event.error.message.replace(/[.\s]+$/, '');
      const where =
        drafted.kind === 'drafted' && drafted.draftId !== null
          ? ' What you wrote is in a new-chat draft.'
          : '';
      const lost =
        drafted.kind === 'drafted' && drafted.lost.length > 0
          ? ` Not kept: ${drafted.lost.join(', ')}.`
          : '';
      const state = await deps.chatState.refuseHeldSpawn(
        event.chatId,
        `The host could not start this chat: ${why}.${where}${lost}`,
      );
      if (state) deps.broadcastChatState?.(state);
    } catch (err) {
      deps.logger.error(
        { err, chatId: event.chatId },
        'a held spawn was refused but its chat could not be told',
      );
    }
  }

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

      const model = parsed.data.model ?? (await availableDefault(hostId));
      const chatId = parsed.data.chatId ?? deps.idGenerator();
      const frame: ChatSpawnRequestEvent = {
        type: 'chat.spawn_request',
        hostId,
        folder,
        chatId,
        ...(source !== undefined ? { source } : {}),
        ...(parsed.data.prompt !== undefined ? { prompt: parsed.data.prompt } : {}),
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.parentChatId !== undefined
          ? { parentChatId: parsed.data.parentChatId }
          : {}),
        ...(localId !== undefined ? { localId } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(parsed.data.permissionMode !== undefined
          ? { permissionMode: parsed.data.permissionMode }
          : {}),
        ...(parsed.data.preferredAccountId !== undefined
          ? { preferredAccountId: parsed.data.preferredAccountId }
          : {}),
        ...(toolsOff.length > 0 ? { disabledTools: toolsOff } : {}),
      };

      if (!deps.hostLink.isOnline(hostId)) {
        // The inbox holds the spawn on disk for the host; the chat exists meanwhile, as a row only the host's return fills in.
        deps.hostLink.send(senderOf(auth), frame);
        deps.heldRefusal.spawns.put(chatId, {
          ...(parsed.data.prompt !== undefined ? { prompt: parsed.data.prompt } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(continuedFrom !== undefined ? { continuedFrom } : {}),
        });
        deps.broadcastChatState?.(
          await deps.chatState.holdSpawn({ chatId, hostId, folder, localId }),
        );
        deps.logger.info({ chatId, hostId, folder }, 'spawn held for an offline host');
        return reply.code(202).send({ chatId, folder, status: 'pending' });
      }

      // The waiter is registered before the frame goes out so a fast reply is never missed.
      const outcome = new Promise<SpawnFailure | 'spawned' | 'timeout'>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(chatId);
          deps.hostLink.forgetSpawn(chatId);
          resolve('timeout');
        }, deps.spawnErrorWaitMs ?? SPAWN_ERROR_WAIT_MS);
        waiting.set(chatId, { resolve, timer });
      });
      deps.hostLink.expectSpawn(chatId, hostId);
      deps.hostLink.send(senderOf(auth), frame);
      deps.logger.info({ chatId, folder, surfaceId: senderOf(auth) }, 'spawn forwarded to host');

      const result = await outcome;
      if (result === 'timeout') {
        deps.logger.warn({ chatId }, 'POST /api/chats: host did not confirm spawn');
        return reply.code(503).send({
          error: 'daemon_timeout',
          message: 'The host did not confirm the new chat. Try again.',
        });
      }
      if (result !== 'spawned') {
        deps.logger.warn({ chatId, ...result }, 'POST /api/chats: synchronous spawn failure');
        const message =
          result.code === 'folder_not_found'
            ? `folder does not exist on the host: ${folder}. Note: paths are checked on the host container/host, not the caller's host.`
            : result.message;
        // No `chatId`: the spawn made no chat. `retractChatId` is the id the refusal was broadcast under, which
        // surfaces drew a "New chat" row for and only this caller knows to retract (spec/04 § Spawn).
        return reply
          .code(400)
          .send({ error: result.code, message, retractChatId: result.wireChatId });
      }

      if (localId !== undefined) await deps.chatState.recordSpawnLocalId(chatId, localId);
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

  /** The account default, moved to the first model with an account that can run it on this host. */
  async function availableDefault(hostId: string): Promise<string | undefined> {
    const preferred = deps.defaultModel?.();
    if (preferred === undefined || !deps.accountReport) return preferred;
    const reportFor = (backendId: string) => deps.accountReport!(hostId, backendId);
    if (backendUsable(reportFor(backendIdForModel(preferred)))) return preferred;
    const catalogue = await deps.modelCatalogues.read(hostId);
    if (catalogue === 'unanswered') {
      deps.logger.warn(
        { hostId, preferred },
        'catalogue did not answer; keeping the default model',
      );
      return preferred;
    }
    return pickAvailableModel({
      preferred,
      catalogue: catalogue.models.map((m) => m.id),
      reportFor,
    });
  }
}
