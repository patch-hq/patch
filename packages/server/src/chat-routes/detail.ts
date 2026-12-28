import type { FastifyInstance } from 'fastify';
import { SPECIAL_THREAD_IDS, voiceAppChatRow, type WireEvent } from '@patch/wire';
import { replyForbidden } from '../caller/authority.js';
import { isHostSide, isVoiceOnly } from '../caller/caller.js';
import { authed, called } from '../http/authed.js';
import { chatToChange, knownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const HISTORY_PAGE_MAX = 200;

const wholeNumber = (
  raw: string | undefined,
  min: number,
  max = Infinity,
): number | undefined | 'bad' => {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : 'bad';
};

const lastSeq = (events: readonly WireEvent[]): number =>
  events.reduce(
    (seq, e) =>
      typeof (e as { seq?: unknown }).seq === 'number' ? (e as { seq: number }).seq : seq,
    -1,
  );

export function registerDetailRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  // The folders of every non-deleted chat, archived included: O(folders), so a chat list that leaves the archive
  // out can still offer the project of a chat that was archived.
  app.get(
    '/api/chats/folders',
    authed(deps.registry, async (_req, reply) =>
      reply.code(200).send({ folders: await deps.roster.folders() }),
    ),
  );

  app.get(
    '/api/chats/:id',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      // Of single chats, a host reads the Manager's row and no other.
      if (isHostSide(caller) && req.params.id !== SPECIAL_THREAD_IDS.manager) {
        return replyForbidden(req, reply);
      }
      // An agent reads it only where it reaches the Manager, as `patch_peek` does.
      const row = await chatToChange(deps, req, reply, caller, req.params.id);
      if (!row) return reply;
      // A voice-only app is shown what its chat list draws and no more (spec/07).
      if (isVoiceOnly(caller)) return reply.code(200).send(voiceAppChatRow(row));
      return reply.code(200).send(deps.chatState.withReadSeq(row));
    }),
  );

  // A page of the chat's record from `since`, from the server's record whether or not its host is online
  // (spec/03 § Chat history). `branchId` reads that branch's own track instead of the active one (spec/04).
  app.get(
    '/api/chats/:id/history',
    authed<{
      Params: { id: string };
      Querystring: { since?: string; limit?: string; branchId?: string };
    }>(deps.registry, async (req, reply) => {
      const row = await knownChat(deps, reply, req.params.id);
      if (!row) return reply;
      const since = wholeNumber(req.query?.since, 0);
      if (since === 'bad') {
        return reply
          .code(400)
          .send({ error: 'since must be a non-negative integer', got: req.query.since });
      }
      const limit = wholeNumber(req.query?.limit, 1, HISTORY_PAGE_MAX);
      if (limit === 'bad') {
        return reply
          .code(400)
          .send({ error: 'limit must be an integer 1..200', got: req.query.limit });
      }
      const branchId = req.query?.branchId || row.activeBranchId;
      const page = await deps.records.page(req.params.id, {
        after: (since ?? 0) - 1,
        limit: limit ?? HISTORY_PAGE_MAX,
        track: { branches: row.branches, branchId },
      });
      if (!page.more) return reply.code(200).send({ events: page.entries });
      return reply.code(200).send({ events: page.entries, nextFromSeq: lastSeq(page.entries) + 1 });
    }),
  );
}
