import type { FastifyInstance } from 'fastify';
import { voiceAppChatRow, type WireEvent } from '@patch/wire';
import { authed } from '../http/authed.js';
import { knownChat, sendUnknownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const HISTORY_PAGE_MAX = 200;
const DELEGATE_PAGE = 50;
/** Events read to find a page of a delegate's messages: its tool calls sit between them. */
const DELEGATE_SCAN = 4 * HISTORY_PAGE_MAX;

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
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
      const row = await knownChat(deps, reply, req.params.id);
      if (!row) return reply;
      // A voice-only app is shown what its chat list draws and no more (spec/07).
      if (auth.surfaceKind === 'voice-app') return reply.code(200).send(voiceAppChatRow(row));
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
      const branchId = req.query?.branchId || (row.activeBranchId ?? undefined);
      const page = await deps.records.page(req.params.id, {
        after: (since ?? 0) - 1,
        limit: limit ?? HISTORY_PAGE_MAX,
        ...(branchId !== undefined ? { track: { branches: row.branches, branchId } } : {}),
      });
      if (!page.more) return reply.code(200).send({ events: page.entries });
      return reply.code(200).send({ events: page.entries, nextFromSeq: lastSeq(page.entries) + 1 });
    }),
  );

  // The parent tool row's read-only transcript of a delegated agent: its messages only, oldest first. A subagent
  // has no row of its own (spec/02), so this gates on the parent being a known chat and on the record naming it.
  app.get(
    '/api/chats/:parentId/delegates/:id/history',
    authed<{ Params: { parentId: string; id: string }; Querystring: { since?: string } }>(
      deps.registry,
      async (req, reply) => {
        if (!(await deps.roster.get(req.params.parentId))) {
          return sendUnknownChat(reply, req.params.parentId);
        }
        const since = wholeNumber(req.query?.since, 0);
        if (since === 'bad') {
          return reply
            .code(400)
            .send({ error: 'since must be a non-negative integer', got: req.query.since });
        }
        const { parent } = await deps.records.facts(req.params.id);
        if (parent !== req.params.parentId) {
          return reply.code(404).send({
            error: 'not_a_delegate',
            message: `${req.params.id} is not a delegate of ${req.params.parentId}`,
          });
        }
        const page = await deps.records.since(req.params.id, (since ?? 0) - 1, DELEGATE_SCAN);
        const messages = page.entries.filter(
          (e): e is Extract<WireEvent, { type: 'chat.message' }> => e.type === 'chat.message',
        );
        const events = messages.slice(0, DELEGATE_PAGE);
        const resumeAfter =
          messages.length > DELEGATE_PAGE
            ? events[DELEGATE_PAGE - 1]!.seq
            : page.more
              ? lastSeq(page.entries)
              : null;
        return reply
          .code(200)
          .send({ events, ...(resumeAfter === null ? {} : { nextFromSeq: resumeAfter + 1 }) });
      },
    ),
  );
}
