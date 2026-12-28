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
// NO FALLBACK (mirrors host-files-routes.ts): an offline host is refused up
// front with a 503 rather than left to time out, a timeout is a 504, and
// every host refusal keeps its own status. A missing blob is a 404 and can
// never read as an empty tool result.

import type { RefuseAway } from './host-away-refusal.js';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { HostLink } from './host-link.js';
import { serveContent } from './http/content.js';
import { AUTH_CLOSE_REASONS } from '@patch/wire';
import type { MediaLinks } from './media-links.js';
import type { RecordStore } from './record-store.js';
import type { Roster } from './roster.js';
import { isResizable, parseThumbWidth, resizeImage } from './image-thumb.js';

export interface BlobRoutesDeps {
  refuseAway: RefuseAway;
  logger: Logger;
  roster: Pick<Roster, 'get'>;
  hostLink: HostLink;
  /** The server's own log: a big result it stored is served from here, with no host involved. */
  records: Pick<RecordStore, 'readBlob'>;
  idGenerator: () => string;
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

type Response = Extract<WireEvent, { type: 'patch.blob.response' }>;
type ErrorCode = NonNullable<Response['error']>['code'];

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  not_found: 404,
  too_large: 413,
  internal: 502,
};

/** Asks the host that owns a chat for one blob, and waits for its answer. */
export interface HostBlobRelay {
  request(ask: {
    hostId: string;
    chatId: string;
    sha: string;
    kind?: 'context';
  }): Promise<Response | 'timeout'>;
}

/**
 * The request/response pairing for `patch.blob.request`. One per server: each makes its own
 * listener, so the routes that need a host's blob share this one.
 */
export function createHostBlobRelay(
  deps: Pick<BlobRoutesDeps, 'hostLink' | 'logger' | 'idGenerator'>,
): HostBlobRelay {
  const pending = new Map<
    string,
    { resolve: (ev: Response) => void; timeout: NodeJS.Timeout; hostId: string }
  >();

  deps.hostLink.onEvent((event: WireEvent, from) => {
    if (event.type !== 'patch.blob.response') return;
    const w = pending.get(event.requestId);
    if (!w) return;
    // Only the host that was asked may answer — a reply naming another
    // host is a routing bug, not an answer.
    if (event.hostId !== w.hostId || (from !== null && from !== w.hostId)) {
      deps.logger.warn(
        { requestId: event.requestId, asked: w.hostId, answered: event.hostId, from },
        'blob: response from a host that was not asked; ignoring',
      );
      return;
    }
    pending.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });

  return {
    request: ({ hostId, chatId, sha, kind }) => {
      const requestId = deps.idGenerator();
      return new Promise<Response | 'timeout'>((resolve) => {
        const timeout = setTimeout(() => {
          pending.delete(requestId);
          resolve('timeout');
        }, BLOB_TIMEOUT_MS);
        pending.set(requestId, { resolve, timeout, hostId });
        deps.hostLink.sendTo(hostId, BRIDGE_SURFACE_ID, {
          type: 'patch.blob.request',
          requestId,
          hostId,
          chatId,
          sha,
          ...(kind !== undefined ? { kind } : {}),
        });
      });
    },
  };
}

export function registerBlobRoutes(
  app: FastifyInstance,
  deps: BlobServeDeps,
  relay: HostBlobRelay = createHostBlobRelay(deps),
): void {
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
      const thumb = parseThumbWidth(req.query.w);
      if (!thumb.ok) return reply.code(400).send({ error: 'bad_width', message: thumb.message });
      // `?w=` serves a display-size copy of a still image; the sha stays the
      // content, and (sha, w) the copy, so it is just as immutable.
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
      const hostId = chat.hostId;
      if (!deps.hostLink.isOnline(hostId)) {
        return reply.code(503).send(deps.refuseAway(hostId));
      }

      const result = await relay.request({ hostId, chatId, sha });

      if (result === 'timeout') {
        deps.logger.warn({ chatId, sha, hostId }, 'blob: host did not answer in time');
        return reply
          .code(504)
          .send({ error: 'host_timeout', message: `${hostId} did not answer in time` });
      }
      if (!result.ok || result.data === undefined) {
        const code = result.error?.code ?? 'internal';
        return reply
          .code(STATUS_BY_CODE[code])
          .send({ error: code, message: result.error?.message ?? 'blob fetch failed' });
      }

      const mime = result.mime ?? 'application/octet-stream';
      const bytes = Buffer.from(result.data, 'base64');
      return serveContent(reply, {
        body:
          thumb.width !== undefined && isResizable(mime)
            ? await resizeImage(() => bytes, mime, thumb.width)
            : bytes,
        type: mime,
        cacheControl: IMMUTABLE,
      });
    },
  );
}
