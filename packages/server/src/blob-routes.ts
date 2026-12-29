// Serving one blob's bytes (spec/04 § History — blobs, spec/01 § Endpoints).
//
//   GET /api/chats/:chatId/blob/:sha
//
// Replay sends tool output as a REFERENCE, never a body, because tool output
// is 85-99% of a long chat's bytes and every one of those rows draws
// collapsed. This is where a body comes from once someone actually opens a
// row, and where an `<img>` goes for a picture.
//
// Read with a surface credential, or with a `?link=` made for this path, since
// an `<img src>` cannot attach a header (media-links.ts, which also says when a
// bare address still opens). The chatId has to name a chat this account has, and
// only the host that owns that chat is asked.
//
// NO FALLBACK (mirrors host-files-routes.ts): an offline host is a 503, a
// timeout a 504, and
// every host refusal keeps its own status. A missing blob is a 404 and can
// never read as an empty tool result.

import type { FastifyInstance } from 'fastify';
import type { Refused } from './caller/caller.js';
import type { HostAsks } from './host-asks.js';
import { serveContent } from './http/content.js';
import { AUTH_CLOSE_REASONS } from '@patch/wire';
import type { MediaLinks } from './media-links.js';
import type { RecordStore } from './record-store.js';
import type { Roster } from './roster.js';

export interface BlobRoutesDeps {
  roster: Pick<Roster, 'get'>;
  hostAsks: HostAsks;
  /** The server's own log: a big result it stored is served from here, with no host involved. */
  records: Pick<RecordStore, 'readBlob'>;
}

export type BlobServeDeps = BlobRoutesDeps & { media: Pick<MediaLinks, 'mayRead'> };

/** The surface id the bridge speaks as — mirrors the artifact bridge. */
const BRIDGE_SURFACE_ID = 'blob-bridge';
/** Generous for a few megabytes off a host's disk; still bounded. */
export const BLOB_TIMEOUT_MS = 15_000;
/** A content hash, charset-checked before it is used for anything. */
const SHA_RE = /^[0-9a-f]{64}$/;

/** The sha IS the content: a blob can never change under a reader, so a
 * surface that has fetched one never asks again, across reopens and restarts. */
const IMMUTABLE = 'private, max-age=31536000, immutable';

/**
 * One blob (or, with `kind: 'context'`, one captured text) from the host that owns a chat: its bytes and
 * type, or the refusal to send. An answer that says ok with no data is a refusal, never an empty body.
 */
export async function askBlob(
  hostAsks: HostAsks,
  a: { hostId: string; chatId: string; sha: string; kind?: 'context' },
  what: string,
): Promise<{ data: Buffer; mime: string | undefined } | Refused> {
  const { hostId, chatId, sha, kind } = a;
  const out = hostAsks.unwrap(
    await hostAsks.ask({
      peerId: hostId,
      surfaceId: BRIDGE_SURFACE_ID,
      timeoutMs: BLOB_TIMEOUT_MS,
      frame: (requestId) => ({
        type: 'patch.blob.request',
        requestId,
        hostId,
        chatId,
        sha,
        ...(kind !== undefined ? { kind } : {}),
      }),
    }),
    { what, statuses: { not_found: 404, too_large: 413 } },
  );
  if (!('answer' in out)) return out;
  const { data, mime } = out.answer;
  if (data === undefined) return { status: 502, refusal: { error: 'internal', message: what } };
  return { data: Buffer.from(data, 'base64'), mime };
}

export function registerBlobRoutes(app: FastifyInstance, deps: BlobServeDeps): void {
  app.get<{ Params: { chatId: string; sha: string }; Querystring: { w?: string } }>(
    '/api/chats/:chatId/blob/:sha',
    async (req, reply) => {
      const may = deps.media.mayRead(req);
      if (may !== 'ok') {
        const error = may === 'expired' ? AUTH_CLOSE_REASONS.expired : 'unauthenticated';
        return reply.code(401).send({ error });
      }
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
      // A result the server kept itself needs no host at all, online or not.
      const held = await deps.records.readBlob(chatId, sha);
      if (held) {
        return serveContent(reply, {
          body: held,
          type: 'application/json',
          cacheControl: IMMUTABLE,
        });
      }
      const blob = await askBlob(
        deps.hostAsks,
        { hostId: chat.hostId, chatId, sha },
        'blob fetch failed',
      );
      if ('refusal' in blob) return reply.code(blob.status).send(blob.refusal);
      return serveContent(reply, {
        body: blob.data,
        type: blob.mime ?? 'application/octet-stream',
        cacheControl: IMMUTABLE,
        width: req.query.w,
      });
    },
  );
}
