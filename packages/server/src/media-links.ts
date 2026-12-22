// Links for the files a surface shows with an element that cannot send a header:
// an image, a video, a download (spec/01 § Links). A surface asks for them with
// its credential; each one opens one path, to read, until it expires.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MIN_SURFACE_PROTOCOL } from '@patch/wire';
import type { ArtifactLinks } from './artifact-links.js';
import { authed, authenticate } from './http/authed.js';
import { createLinks } from './links.js';
import type { Registry } from './registry.js';

export const MEDIA_LINK_WINDOW_MS = 12 * 60 * 60 * 1000;
const MAX_PATHS = 200;

/**
 * Surfaces below protocol 21 load a file by its bare address (an attachment) or
 * by `?sig=` (an artifact), so both stay open while one of them may connect.
 */
export const oldFileAddresses = (): boolean => MIN_SURFACE_PROTOCOL < 21;

/** The files a link is made for. */
const FILE_PATH_RES = [
  /^\/api\/chats\/[^/?#]+\/attachment\/[^/?#]+$/,
  /^\/api\/new-chat-drafts\/[^/?#]+\/attachment\/[^/?#]+$/,
  /^\/api\/chats\/[^/?#]+\/blob\/[0-9a-f]{64}$/,
];
const ARTIFACT_PATH_RE = /^\/api\/chats\/([^/?#]+)\/artifact\/([^/?#]+)$/;

const Body = z.object({ paths: z.array(z.string().max(1024)).min(1).max(MAX_PATHS) });

export type MayRead = 'ok' | 'unauthenticated' | 'expired';

export interface MediaLinks {
  /** A surface credential, or a `?link=` made for exactly this request's path; also a bare
   * address while `oldFileAddresses()`. */
  mayRead(req: FastifyRequest): Promise<MayRead>;
  registerRoutes(app: FastifyInstance, artifacts: ArtifactLinks): void;
}

export function createMediaLinks(secret: Buffer, registry: Registry): MediaLinks {
  const links = createLinks(secret);
  const resource = (path: string): string => `media|${path}`;

  return {
    async mayRead(req) {
      if (req.headers.authorization !== undefined) {
        const auth = await authenticate(req, registry);
        if (auth === 'expired') return 'expired';
        return auth === null ? 'unauthenticated' : 'ok';
      }
      const { link } = req.query as { link?: unknown };
      // A link that does not open is refused; only an address with none is the old form.
      if (link === undefined && oldFileAddresses()) return 'ok';
      if (typeof link !== 'string') return 'unauthenticated';
      const verdict = links.check(link, resource(req.url.split('?')[0]!), 0, Date.now());
      if ('scope' in verdict) return 'ok';
      return verdict.refused === 'expired' ? 'expired' : 'unauthenticated';
    },

    registerRoutes(app, artifacts) {
      app.post(
        '/api/media/links',
        authed(registry, (req, reply) => {
          const parsed = Body.safeParse(req.body);
          if (!parsed.success) return reply.code(400).send({ error: 'invalid body' });
          // The end of the window after this one, so a path keeps one address
          // for hours and the browser's copy of the file stays usable.
          const expiresAt =
            (Math.floor(Date.now() / MEDIA_LINK_WINDOW_MS) + 2) * MEDIA_LINK_WINDOW_MS;
          const out: Record<string, string> = {};
          for (const path of parsed.data.paths) {
            const artifact = ARTIFACT_PATH_RE.exec(path);
            if (artifact) {
              out[path] = artifacts.readUrl(artifact[1]!, artifact[2]!, expiresAt);
            } else if (FILE_PATH_RES.some((re) => re.test(path))) {
              const token = links.mint({
                resource: resource(path),
                scope: 'read',
                expiresAt,
                rev: 0,
              });
              out[path] = `${path}?link=${token}`;
            } else {
              return reply.code(400).send({ error: 'not_a_file_path', path });
            }
          }
          return reply.send({ links: out, expiresAt });
        }),
      );
    },
  };
}
