// What an artifact's page keeps in `localStorage` (spec/14 § Artifacts — Storage). The page works on
// the copy it was served with (`http/content-shim.ts`) and sends each change here, where the
// changes of every device that has the page open meet.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { refusalCode, type ArtifactLinks, type LinkQuery } from './artifact-links.js';
import type { ArtifactLive } from './artifact-live.js';
import { pageCors } from './http/page-cors.js';

/** Ceiling on one artifact's stored key-value state (serialised JSON). */
const MAX_STORAGE_BYTES = 512 * 1024;

const Stored = z.record(z.string());
type Stored = z.infer<typeof Stored>;
/** The keys one device changed: null for one it removed. */
const Changes = z.record(z.string().nullable());

export interface ArtifactStorageDeps {
  artifactsDir: string;
  links: Pick<ArtifactLinks, 'access'>;
  live: Pick<ArtifactLive, 'tell'>;
  published: (chatId: string, artifactId: string) => boolean;
}

const storageFile = (dir: string, chatId: string, artifactId: string): string =>
  join(dir, chatId, `${artifactId}.storage.json`);

/** What a page has saved, `{}` when nothing. A malformed store is a loud failure, not an empty
 * page: serving `{}` would let the next write overwrite the user's saved state. */
export function readArtifactStorage(dir: string, chatId: string, artifactId: string): Stored {
  const f = storageFile(dir, chatId, artifactId);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Stored) : {};
}

function merge(stored: Stored, changes: z.infer<typeof Changes>): Stored {
  const merged = Object.entries({ ...stored, ...changes });
  return Object.fromEntries(merged.filter((e): e is [string, string] => e[1] !== null));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function registerArtifactStorageRoutes(
  app: FastifyInstance,
  deps: ArtifactStorageDeps,
): void {
  const path = '/api/chats/:chatId/artifact/:artifactId/storage';
  type StorageReq = FastifyRequest<{
    Params: { chatId: string; artifactId: string };
    Querystring: LinkQuery;
  }>;

  const read = async (req: StorageReq, reply: FastifyReply): Promise<FastifyReply> => {
    pageCors(reply);
    const { chatId, artifactId } = req.params;
    if (!deps.published(chatId, artifactId)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    const access = deps.links.access(req, chatId, artifactId);
    if ('refused' in access) return reply.code(401).send({ error: refusalCode(access.refused) });
    return reply.code(200).send(readArtifactStorage(deps.artifactsDir, chatId, artifactId));
  };

  const save =
    <T>(body: z.ZodType<T>, next: (stored: Stored, sent: T) => Stored) =>
    async (req: StorageReq, reply: FastifyReply): Promise<FastifyReply> => {
      pageCors(reply);
      const { chatId, artifactId } = req.params;
      if (!deps.published(chatId, artifactId)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const access = deps.links.access(req, chatId, artifactId);
      if ('refused' in access) return reply.code(401).send({ error: refusalCode(access.refused) });
      if (access.scope === 'read') return reply.code(403).send({ error: 'link_read_only' });
      const sent = body.safeParse(typeof req.body === 'string' ? parseJson(req.body) : req.body);
      if (!sent.success) {
        return reply.code(400).send({ error: 'body must be a JSON object of strings' });
      }
      const stored = readArtifactStorage(deps.artifactsDir, chatId, artifactId);
      const json = JSON.stringify(next(stored, sent.data));
      if (Buffer.byteLength(json, 'utf8') > MAX_STORAGE_BYTES) {
        return reply.code(413).send({ error: 'artifact storage too large' });
      }
      const file = storageFile(deps.artifactsDir, chatId, artifactId);
      writeFileSync(`${file}.tmp`, json, 'utf8');
      renameSync(`${file}.tmp`, file);
      deps.live.tell(chatId, artifactId, 'saved');
      return reply.code(204).send();
    };

  // `text/plain` keeps the page's saves free of a preflight; Fastify gets it as a string.
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });
  const saving = { logLevel: 'warn', bodyLimit: MAX_STORAGE_BYTES + 1024 } as const;

  app.options(path, { logLevel: 'warn' }, async (_req, reply) => {
    pageCors(reply);
    return reply.code(204).send();
  });
  app.get(path, { logLevel: 'warn' }, read);
  app.post(path, saving, save(Changes, merge));
  // A page opened before pages sent only their changes sends everything it holds.
  app.put(
    path,
    saving,
    save(Stored, (_stored, sent) => sent),
  );
}
