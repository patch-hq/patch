// Setting the account's read mark (spec/05 § Chat status):
//
//   POST /api/chats/read    {target} → {done, skipped[]} | 409 {total}
//   POST /api/chats/unread  {target}
//
// `target` is the bulk target of `POST /api/chats/bulk`: chats by id, or every
// chat a query matches. `done` counts the chats whose mark moved; a chat already
// there is not an error. Reading a chat also reads its entries in the bell.
import type { FastifyInstance } from 'fastify';
import { ReadMarkRequest, type BulkResponse } from '@patch/wire';
import type { Registry } from './registry.js';
import { authed } from './http/authed.js';
import { senderOf } from './caller/caller.js';
import { resolveTarget } from './chat-bulk.js';
import type { QueryDeps } from './chat-query-run.js';
import type { NotificationLog } from './notifications/log.js';
import type { ReadMarkStore } from './read-marks.js';

export type ReadMarkRoutesDeps = QueryDeps & {
  registry: Registry;
  readMarks: ReadMarkStore;
  notificationLog: NotificationLog;
};

export function registerReadMarkRoutes(app: FastifyInstance, deps: ReadMarkRoutesDeps): void {
  for (const read of [true, false]) {
    app.post(
      read ? '/api/chats/read' : '/api/chats/unread',
      authed(deps.registry, async (req, reply, auth) => {
        const parsed = ReadMarkRequest.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
        }
        const resolved = await resolveTarget(deps, parsed.data.target);
        if ('mismatch' in resolved) return reply.code(409).send(resolved.mismatch);
        if ('tooMany' in resolved) return reply.code(400).send(resolved.tooMany);
        const found = await Promise.all(resolved.ids.map((id) => deps.store.roster.get(id)));
        const known = found.filter((row) => row !== undefined);
        const moved = read
          ? deps.readMarks.markRead(known, senderOf(auth))
          : deps.readMarks.markUnread(known, senderOf(auth));
        if (read) deps.notificationLog.markRead({ chatIds: known.map((c) => c.chatId) });
        const body: BulkResponse = {
          done: moved.length,
          skipped: resolved.ids
            .filter((_, i) => found[i] === undefined)
            .map((chatId) => ({ chatId, reason: 'unknown_chat' as const })),
        };
        return reply.code(200).send(body);
      }),
    );
  }
}
