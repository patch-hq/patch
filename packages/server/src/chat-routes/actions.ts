// The actions that are more than a relay: the lifecycle of a chat, the Manager's rotate and disable, and the
// answers a surface gives a chat that is waiting on it.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  DecisionAction,
  decisionAnswerProblem,
  isReservedSpecialThread,
  NOT_FOUND_CODE,
  SPECIAL_THREAD_IDS,
  type ChatInputEvent,
} from '@patch/wire';
import { replyForbidden } from '../caller/authority.js';
import { isHostSide, senderOf, type AuthedCaller } from '../caller/caller.js';
import { archiveChat, deleteChat, hideChat, restoreChat, type Refusal } from '../chat-lifecycle.js';
import { authed, called } from '../http/authed.js';
import { archiveCancelled } from '../pending-work.js';
import { askingSource, knownChat, sendUnknownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const ArchiveBody = z.object({ archived: z.boolean() }).strict();
const DisableBody = z.object({ disabled: z.boolean() }).strict();
const HideBody = z.object({ hidden: z.boolean() }).strict();
const SendToBody = z
  .object({
    message: z.string(),
    localId: z.string().min(1).optional(),
  })
  .strict();

/** No host could be named for the message, so nobody holds it. */
const NOT_TAKEN = { error: 'host_offline', message: 'No host took the message' };

/** The answer to a lifecycle action on one chat: 200, or why it was refused. */
function sendRefusal(reply: FastifyReply, chatId: string, refusal: Refusal | null): FastifyReply {
  if (refusal === null) return reply.code(200).send({ ok: true });
  if (refusal.reason === 'unknown_chat') return sendUnknownChat(reply, chatId);
  return reply.code(403).send({ error: refusal.message });
}

export function registerActionRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  /** Only the CLI calls these routes: what it sends is a machine's words, and from a chat, that chat's. */
  const inputFrame = async (
    chatId: string,
    body: z.infer<typeof SendToBody>,
    caller: AuthedCaller,
  ): Promise<ChatInputEvent> => {
    const source = await askingSource(deps, caller);
    return {
      type: 'chat.input',
      chatId,
      message: body.message,
      localId: body.localId ?? deps.idGenerator(),
      origin: 'machine',
      ...(source === undefined ? {} : { source }),
    };
  };

  /** Sends the message and answers with what became of it: a host's refusal reaches whoever sent it. */
  const sendInput = async (
    reply: FastifyReply,
    frame: ChatInputEvent,
    sender: string,
    named: object = {},
  ): Promise<FastifyReply> => {
    const outcome = await deps.outcomeOf(frame, () => deps.hostLink.send(sender, frame));
    if (outcome === null) return reply.code(503).send(NOT_TAKEN);
    if (typeof outcome === 'object') {
      const { code, message } = outcome.refused;
      return reply.code(code === 'chat_not_found' ? 404 : 502).send({ error: code, message });
    }
    return reply.code(200).send({ ok: true, queued: true, ...named, localId: frame.localId });
  };

  // A message into a chat over the host link. An unknown chat is refused, not queued: a misrouted message would
  // be accepted and dropped on the host.
  app.post(
    '/api/chats/:id/send-to',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
      const parsed = SendToBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      const frame = await inputFrame(req.params.id, parsed.data, auth);
      return sendInput(reply, frame, senderOf(auth));
    }),
  );

  app.post(
    '/api/threads/:thread/send-to',
    authed<{ Params: { thread: string } }>(deps.registry, async (req, reply, auth) => {
      const parsed = SendToBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (req.params.thread !== 'manager') {
        return reply
          .code(400)
          .send({ error: `unknown thread: ${req.params.thread} (try manager)` });
      }
      const chatId = `thread_${req.params.thread}`;
      const frame = await inputFrame(chatId, parsed.data, auth);
      return sendInput(reply, frame, senderOf(auth), { chatId });
    }),
  );

  // Continue a failed chat (spec/12 § Continue): `continued: false` when the chat has not failed.
  app.post(
    '/api/chats/:id/continue-turn',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      return reply
        .code(200)
        .send({ ok: true, continued: await deps.continueChat(req.params.id, senderOf(caller)) });
    }),
  );

  // The Manager's session rotation, the one ThreadRotator runs on a schedule (spec/06): only reserved special
  // threads have one. `{carry: false}` is Clear, with no carry-over.
  app.post(
    '/api/chats/:id/rotate',
    authed<{ Params: { id: string }; Body: { carry?: unknown } | undefined }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!isReservedSpecialThread(req.params.id)) {
          return reply
            .code(403)
            .send({ error: `cannot rotate a non-special thread: ${req.params.id}` });
        }
        const row = await deps.roster.get(req.params.id);
        if (!row)
          return reply
            .code(404)
            .send({ error: `chat not found: ${req.params.id}`, code: NOT_FOUND_CODE });
        const carry = req.body?.carry;
        if (carry !== undefined && typeof carry !== 'boolean') {
          return reply.code(400).send({ error: 'carry must be true or false' });
        }
        // The host refuses a thread mid-turn and answers nothing, so the refusal is made here where it is seen.
        const working = row.chatStatus?.state;
        if (working === 'running' || working === 'waiting_for_user') {
          const action = carry === false ? 'clear' : 'rotate';
          return reply.code(409).send({
            error: `Cannot ${action} the Manager while it is working. Try again when the turn has finished.`,
          });
        }
        deps.hostLink.send(senderOf(auth), {
          type: 'chat.rotate_request',
          chatId: req.params.id,
          ...(carry === false ? { carry: false } : {}),
        });
        return reply.code(200).send({ ok: true });
      },
    ),
  );

  app.delete(
    '/api/chats/:id',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) =>
      sendRefusal(reply, req.params.id, await deleteChat(deps, senderOf(auth), req.params.id)),
    ),
  );

  app.post(
    '/api/chats/:id/restore',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) =>
      sendRefusal(reply, req.params.id, await restoreChat(deps, senderOf(auth), req.params.id)),
    ),
  );

  // Archive always works: whatever the chat had in flight is stopped with it, and the answer says what.
  app.post(
    '/api/chats/:id/archive',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      const parsed = ArchiveBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const row = await knownChat(deps, reply, req.params.id);
      if (!row) return reply;
      const cancelled = parsed.data.archived ? archiveCancelled(row) : null;
      const refusal = await archiveChat(
        deps,
        senderOf(caller),
        req.params.id,
        parsed.data.archived,
      );
      if (refusal === null && cancelled) return reply.code(200).send({ ok: true, cancelled });
      return sendRefusal(reply, req.params.id, refusal);
    }),
  );

  // `hidden: false` is the Hidden section's Show. The host owns the rules for special threads and archived chats.
  app.post(
    '/api/chats/:id/hide',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      const parsed = HideBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      const refusal = await hideChat(deps, senderOf(caller), req.params.id, parsed.data.hidden);
      if (refusal?.reason === 'unknown_chat') return sendUnknownChat(reply, req.params.id);
      if (refusal?.reason === 'reserved_special_thread') {
        return reply.code(403).send({ error: refusal.message });
      }
      if (refusal) return reply.code(409).send({ error: refusal.message });
      return reply.code(200).send({ ok: true });
    }),
  );

  // The real "off" switch for the Manager: archive is refused for special threads (spec/06 § Disabled).
  app.post(
    '/api/chats/:id/disable',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      // A host switches the Manager on or off and no other special thread.
      if (isHostSide(caller) && req.params.id !== SPECIAL_THREAD_IDS.manager) {
        return replyForbidden(req, reply);
      }
      const parsed = DisableBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!isReservedSpecialThread(req.params.id)) {
        return reply
          .code(403)
          .send({ error: `not a special thread, use archive instead: ${req.params.id}` });
      }
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      deps.hostLink.send(senderOf(caller), {
        type: 'chat.disable_request',
        chatId: req.params.id,
        disabled: parsed.data.disabled,
      });
      return reply.code(200).send({ ok: true });
    }),
  );

  // The user settled an open decision card (spec/09 § `patch_decide`). A card settled elsewhere is refused here,
  // and an answer that does not fit while the surface is still waiting on this reply: the host's refusal reaches no one.
  app.post(
    '/api/chats/:id/decisions/:decisionId',
    authed<{ Params: { id: string; decisionId: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        const parsed = DecisionAction.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
        }
        const chat = await knownChat(deps, reply, req.params.id);
        if (!chat) return reply;
        const card = chat.decisions.find((d) => d.id === req.params.decisionId);
        if (!card) {
          return reply
            .code(409)
            .send({ error: 'decision_not_open', message: 'That decision is no longer open.' });
        }
        const problem =
          parsed.data.draft !== undefined && card.draft === undefined
            ? 'this card has no draft to edit'
            : decisionAnswerProblem(card, parsed.data);
        if (problem !== null) {
          return reply.code(400).send({ error: 'decision_answer_invalid', message: problem });
        }
        const from = await askingSource(deps, auth);
        deps.hostLink.send(senderOf(auth), {
          type: 'chat.decision_request',
          chatId: req.params.id,
          decisionId: req.params.decisionId,
          ...(from ? { from: { chatId: from.chatId, title: from.title } } : {}),
          ...parsed.data,
        });
        return reply.code(200).send({ ok: true });
      },
    ),
  );
}
