// Linked chats (spec/04 § Provider switches, § Moving to another host).
//
//   POST /api/chats/:id/continue  {model?, hostId?, folder?}
//   POST /api/chats/:id/move      {hostId, folder}
//
// A chat keeps its provider and its host for its whole life. Switching
// provider, moving to another host, or carrying on after the provider's
// session is gone all start a NEW chat linked to the old one. These routes
// draft it: a server-owned new-chat draft (spec/14 § New chat drafts) naming
// the chat it continues, whose text is the drafted first message
// (`linked-chat.ts`). The surface opens it on the new-chat screen; the user
// reads, edits and sends it, and that send spawns the chat (`POST /api/chats`
// with `continuedFrom`), which is when the two are linked. Nothing is copied
// between hosts and no provider session is carried.
//
// This file also answers a host's start-up inventory (`folders.list`) with
// `host.reconciled`.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { Roster } from './roster.js';
import type { RecordStore } from './record-store.js';
import type { HostLink } from './host-link.js';
import type { Registry } from './registry.js';
import type { NewChatDraftStore, NewChatDraft } from './new-chat-drafts.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { draftLinkedMessage } from './linked-chat.js';
import { authed, called } from './http/authed.js';
import { mayChange, refuseChange } from './chat-routes/shared.js';
import type { ReachGate } from './reach-gate.js';

export interface ChatContinueRoutesDeps {
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  roster: Roster;
  /** What an agent may reach: the same answer for a chat on any host. */
  gate: Pick<ReachGate, 'mayReach'>;
  /** The source the first message is drafted from. */
  records: RecordStore;
  newChatDrafts: NewChatDraftStore;
  idGenerator: () => string;
}

/** The draft quotes the last request and reply and what is still unanswered: the chat's tail says all of it. */
const DRAFT_MESSAGES = 50;
const SERVER_SURFACE = '_server';

type Body = { model?: unknown; hostId?: unknown; folder?: unknown };
type Reply = { status: number; body: object };

export function registerChatContinueRoutes(
  app: FastifyInstance,
  deps: ChatContinueRoutesDeps,
): void {
  /** Draft the linked chat for `chatId`, or say why not. */
  async function draftFor(
    chatId: string,
    body: Body,
    opts: { requireTarget: boolean },
  ): Promise<Reply | { draft: NewChatDraft }> {
    const chat = await deps.roster.get(chatId);
    if (!chat) {
      return { status: 404, body: { error: 'chat_not_found', message: `no chat ${chatId}` } };
    }
    if (chat.continuedIn !== undefined) {
      return {
        status: 409,
        body: {
          error: 'already_continued',
          message: 'This chat already continues in a newer chat; carry on from that one',
          continuedIn: chat.continuedIn,
        },
      };
    }
    const { model, hostId, folder } = body;
    if (opts.requireTarget && (typeof hostId !== 'string' || hostId.length === 0)) {
      return {
        status: 400,
        body: { error: 'hostId_required', message: 'name the host to move it to' },
      };
    }
    if (hostId !== undefined && (typeof hostId !== 'string' || hostId.length === 0)) {
      return { status: 400, body: { error: 'invalid_host', message: 'hostId must be a host id' } };
    }
    if (
      (opts.requireTarget || folder !== undefined) &&
      (typeof folder !== 'string' || !folder.startsWith('/'))
    ) {
      return {
        status: 400,
        body: {
          error: 'folder_required',
          message: 'name the absolute folder it will run in on that host',
        },
      };
    }
    if (model !== undefined && (typeof model !== 'string' || model.length === 0)) {
      return { status: 400, body: { error: 'invalid_model', message: 'model must be a model id' } };
    }
    const target = (hostId as string | undefined) ?? chat.hostId;
    const targetFolder = (folder as string | undefined) ?? chat.folder;
    if (target !== chat.hostId) {
      const unknownHost = checkRegisteredHost(deps.registry, target);
      if (unknownHost) return { status: UNKNOWN_HOST_STATUS, body: unknownHost };
    }
    if (opts.requireTarget && target === chat.hostId && targetFolder === chat.folder) {
      return {
        status: 400,
        body: { error: 'same_folder', message: `this chat already runs in ${targetFolder}` },
      };
    }
    const targetModel = (model as string | undefined) ?? chat.model ?? undefined;
    const text = draftLinkedMessage({
      name: chat.name,
      folder: chat.folder,
      hostName: deps.registry.hostLabel(chat.hostId),
      model: chat.model,
      events: await deps.records.latest(chatId, { types: ['chat.message'], limit: DRAFT_MESSAGES }),
    });
    const id = `draft-linked-${deps.idGenerator()}`;
    deps.newChatDrafts.set({
      id,
      hostId: target,
      folder: targetFolder,
      text,
      ...(targetModel !== undefined ? { model: targetModel } : {}),
      continuedFrom: chatId,
    });
    const draft = deps.newChatDrafts.list().find((d) => d.id === id);
    /* v8 ignore next 3 -- set() of a non-blank draft always stores it. */
    if (!draft) {
      return { status: 500, body: { error: 'internal', message: 'the draft was not stored' } };
    }
    deps.logger.info(
      { chatId, draftId: id, hostId: target, folder: targetFolder, model: targetModel ?? null },
      'linked chat drafted',
    );
    return { draft };
  }

  async function route(
    req: FastifyRequest<{ Params: { id: string }; Body: Body }>,
    reply: FastifyReply,
    requireTarget: boolean,
  ): Promise<FastifyReply> {
    const res = await draftFor(req.params.id, req.body ?? {}, { requireTarget });
    if ('draft' in res) return reply.code(201).send({ draft: res.draft });
    return reply.code(res.status).send(res.body);
  }

  app.post(
    '/api/chats/:id/continue',
    authed<{ Params: { id: string }; Body: Body }>(deps.registry, (req, reply) =>
      route(req, reply, false),
    ),
  );
  app.post(
    '/api/chats/:id/move',
    called<{ Params: { id: string }; Body: Body }>(async (req, reply, caller) => {
      const chat = await deps.roster.get(req.params.id);
      if (chat && !(await mayChange(deps.gate, caller, chat))) {
        return refuseChange(req, reply, req.params.id);
      }
      return route(req, reply, true);
    }),
  );

  // The end of a host's start-up inventory. It holds its start-up work until it hears this.
  deps.hostLink.onEvent((event: WireEvent) => {
    if (event.type !== 'folders.list') return;
    deps.hostLink.sendTo(event.hostId, SERVER_SURFACE, {
      type: 'host.reconciled',
      hostId: event.hostId,
    });
  });
}
