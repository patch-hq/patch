// What a chat's agent was handed (BUILD-PLAN § 2), read from the server.
//
//   GET /api/chats/:chatId/context[?atSeq=N]
//       The manifest in force at `atSeq` (default: now) and the list of captures, so a surface can
//       offer "Now" and "At turn N", and the goal judge's rulings (`judgeRulings`). Manifests are `chat.context` events in the chat's log; the
//       server keeps them like the rest of the history. Carries no text.
//   GET /api/chats/:chatId/context/blob/:sha
//       The text behind one manifest item (a CLAUDE.md, a memory file), asked of the host that
//       owns the chat and relayed. The server does not store it: file contents behave like chat
//       blobs, and a host that is offline says so (503). Authenticated, unlike a chat blob: this
//       is the user's own files, not a picture a page embeds. Only a hash that one of this chat's
//       manifests names is served, so the route cannot be used to ask a host for anything else.
//
// NO FALLBACK: a chat with no capture is `context: null`, never an empty manifest; a refused or
// slow host keeps its own status.

import type { FastifyInstance } from 'fastify';
import type { ChatContextEvent, ChatJudgeRulingEvent } from '@patch/wire';
import type { RecordStore } from './record-store.js';
import type { Roster } from './roster.js';
import type { HostLink } from './host-link.js';
import type { Registry } from './registry.js';
import { authed } from './http/authed.js';
import type { HostBlobRelay } from './blob-routes.js';

export interface ContextRoutesDeps {
  registry: Registry;
  roster: Pick<Roster, 'get'>;
  records: Pick<RecordStore, 'latest'>;
  hostLink: Pick<HostLink, 'isOnline'>;
  relay: HostBlobRelay;
}

const SHA_RE = /^[0-9a-f]{64}$/;

const STATUS_BY_CODE = { not_found: 404, too_large: 413, internal: 502 } as const;

/** The captures and rulings a surface is offered: the newest, so a chat of any age answers in one read. */
const LISTED = 200;

const ofType = <E>(
  records: ContextRoutesDeps['records'],
  chatId: string,
  type: string,
  opts: { limit: number; before?: number },
) => records.latest(chatId, { types: [type], ...opts }) as Promise<E[]>;

export function registerContextRoutes(app: FastifyInstance, deps: ContextRoutesDeps): void {
  type ContextRoute = { Params: { chatId: string }; Querystring: { atSeq?: string } };
  type BlobRoute = { Params: { chatId: string; sha: string } };
  app.get<ContextRoute>(
    '/api/chats/:chatId/context',
    authed<ContextRoute>(deps.registry, async (req, reply) => {
      const { chatId } = req.params;
      if (!(await deps.roster.get(chatId))) {
        return reply
          .code(404)
          .send({ error: 'chat_not_found', message: `chat not found: ${chatId}` });
      }
      let atSeq = Number.POSITIVE_INFINITY;
      if (req.query.atSeq !== undefined) {
        atSeq = Number(req.query.atSeq);
        if (!Number.isInteger(atSeq) || atSeq < 0) {
          return reply
            .code(400)
            .send({ error: 'bad_seq', message: 'atSeq must be a non-negative integer' });
        }
      }
      const [all, [inForce = null], judgeRulings] = await Promise.all([
        ofType<ChatContextEvent>(deps.records, chatId, 'chat.context', { limit: LISTED }),
        ofType<ChatContextEvent>(deps.records, chatId, 'chat.context', {
          limit: 1,
          ...(Number.isFinite(atSeq) ? { before: atSeq + 1 } : {}),
        }),
        ofType<ChatJudgeRulingEvent>(deps.records, chatId, 'chat.judge_ruling', { limit: LISTED }),
      ]);
      return reply.code(200).send({
        chatId,
        context: inForce && { seq: inForce.seq, hash: inForce.hash, manifest: inForce.manifest },
        captures: all.map((c) => ({
          seq: c.seq,
          hash: c.hash,
          capturedAt: c.manifest.capturedAt,
        })),
        // What each goal judge ruling was asked, newest last; the goal rows link by `seq`.
        judgeRulings: judgeRulings.map(({ type: _type, ...r }) => r),
      });
    }),
  );

  app.get<BlobRoute>(
    '/api/chats/:chatId/context/blob/:sha',
    authed<BlobRoute>(deps.registry, async (req, reply) => {
      const { chatId, sha } = req.params;
      if (!SHA_RE.test(sha)) {
        return reply.code(400).send({ error: 'bad_sha', message: 'sha must be 64 hex characters' });
      }
      const chat = await deps.roster.get(chatId);
      if (!chat) {
        return reply
          .code(404)
          .send({ error: 'chat_not_found', message: `chat not found: ${chatId}` });
      }
      const [captures, rulings] = await Promise.all([
        ofType<ChatContextEvent>(deps.records, chatId, 'chat.context', { limit: LISTED }),
        ofType<ChatJudgeRulingEvent>(deps.records, chatId, 'chat.judge_ruling', { limit: LISTED }),
      ]);
      const named =
        captures.some((c) => c.manifest.items.some((item) => item.hash === sha)) ||
        rulings.some((r) => r.promptHash === sha);
      if (!named) {
        return reply
          .code(404)
          .send({ error: 'not_in_context', message: 'no capture of this chat names that text' });
      }
      const hostId = chat.hostId;
      if (!deps.hostLink.isOnline(hostId)) {
        return reply
          .code(503)
          .send({ error: 'host_offline', message: `${hostId} is offline`, hostId });
      }
      const result = await deps.relay.request({ hostId, chatId, sha, kind: 'context' });
      if (result === 'timeout') {
        return reply
          .code(504)
          .send({ error: 'host_timeout', message: `${hostId} did not answer in time` });
      }
      if (!result.ok || result.data === undefined) {
        const code = result.error?.code ?? 'internal';
        return reply
          .code(STATUS_BY_CODE[code])
          .send({ error: code, message: result.error?.message ?? 'context fetch failed' });
      }
      const bytes = Buffer.from(result.data, 'base64');
      return (
        reply
          .code(200)
          .header('content-type', result.mime ?? 'text/plain; charset=utf-8')
          .header('content-length', String(bytes.byteLength))
          // The hash is the content, so it never goes stale, but it is the user's own file.
          .header('cache-control', 'private, max-age=31536000, immutable')
          .send(bytes)
      );
    }),
  );
}
