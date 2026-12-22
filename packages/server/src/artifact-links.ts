// Who may open an artifact (spec/14 § Artifacts — Serving, Sharing).
//
// A page loads in a frame or a browser tab that cannot attach a bearer, so access
// rides in the query string. There are three kinds of link:
//   - in-app (`?sig=`): signed over (chat, artifact); what the chat card carries.
//   - view (`?exp=&sig=`): minted for a signed-in browser that opened the bare
//     address (the sign-in page), signed over its expiry.
//   - shared (`?share=`): the artifact's "anyone with the link" token, stored next
//     to it; turning sharing off deletes it, which kills the link.
// The bare address carries none of them, so it needs sign-in.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { verifySurfaceCredential } from '@patch/auth';
import type { Registry } from './registry.js';

const VIEW_TTL_MS = 7 * 24 * 3600 * 1000;
const TOKEN_RE = /^[0-9a-f]{64}$/;

export type LinkQuery = { sig?: string; exp?: string; share?: string };

/** The signing secret outlives restarts (links in transcripts must keep working)
 * and is created once. A malformed file is a loud failure: regenerating it
 * would silently kill every link already issued. */
export function loadLinkSecret(artifactsDir: string): Buffer {
  mkdirSync(artifactsDir, { recursive: true });
  const file = join(artifactsDir, '.link-secret');
  if (!existsSync(file)) {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, randomBytes(32).toString('hex'), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  }
  const secret = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
  if (secret.length !== 32) throw new Error(`artifact link secret ${file} is malformed`);
  return secret;
}

export function artifactPath(chatId: string, artifactId: string): string {
  return `/api/chats/${chatId}/artifact/${artifactId}`;
}

export interface ArtifactLinks {
  /** The in-app link handed back at publish. */
  appUrl(chatId: string, artifactId: string): string;
  hasBearer(req: FastifyRequest): Promise<boolean | 'invalid'>;
  /** Bearer, in-app link, unexpired view link, or the current share link. */
  authorised(
    req: FastifyRequest<{ Querystring: LinkQuery }>,
    chatId: string,
    artifactId: string,
  ): Promise<boolean>;
  /** `POST .../view` and `GET`/`PUT`/`DELETE .../share`. */
  registerRoutes(
    app: FastifyInstance,
    exists: (chatId: string, artifactId: string) => boolean,
  ): void;
}

export function createArtifactLinks(artifactsDir: string, registry: Registry): ArtifactLinks {
  const secret = loadLinkSecret(artifactsDir);
  const sign = (...parts: (string | number)[]): string =>
    createHmac('sha256', secret).update(parts.join('|')).digest('hex');
  const same = (a: string, b: string): boolean => {
    // Lengths in BYTES: `timingSafeEqual` throws on unequal buffers, and 64
    // multi-byte characters are 64 long but not 64 bytes.
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  const appSig = (chatId: string, artifactId: string): string => sign('app', chatId, artifactId);
  const viewSig = (chatId: string, artifactId: string, exp: number): string =>
    sign('view', chatId, artifactId, exp);

  const tokenFile = (chatId: string, artifactId: string): string =>
    join(artifactsDir, chatId, `${artifactId}.share`);
  /** A token that cannot be read is a loud failure, not "not shared". */
  const readToken = (chatId: string, artifactId: string): string | null => {
    const f = tokenFile(chatId, artifactId);
    if (!existsSync(f)) return null;
    const token = readFileSync(f, 'utf8').trim();
    if (!TOKEN_RE.test(token)) {
      throw new Error(`artifact share token is unreadable (${f}); stop sharing to reset it`);
    }
    return token;
  };
  const shareUrl = (chatId: string, artifactId: string, token: string): string =>
    `${artifactPath(chatId, artifactId)}?share=${token}`;

  async function hasBearer(req: FastifyRequest): Promise<boolean | 'invalid'> {
    const header = req.headers.authorization;
    if (!header) return false;
    const account = registry.getAccount();
    if (!account || !header.startsWith('Bearer ')) return 'invalid';
    try {
      const claims = await verifySurfaceCredential(header.slice('Bearer '.length).trim(), {
        userPublicKey: account.userPublicKey,
      });
      return registry.isRevoked(claims.surface_id) ? 'invalid' : true;
    } catch {
      return 'invalid';
    }
  }

  async function authorised(
    req: FastifyRequest<{ Querystring: LinkQuery }>,
    chatId: string,
    artifactId: string,
  ): Promise<boolean> {
    const bearer = await hasBearer(req);
    if (bearer === true) return true;
    if (bearer !== false) return false;
    const { sig, exp, share } = req.query;
    if (typeof share === 'string') {
      const token = readToken(chatId, artifactId);
      return token !== null && same(share, token);
    }
    if (typeof sig !== 'string') return false;
    if (exp === undefined) return same(sig, appSig(chatId, artifactId));
    const expMs = Number(exp);
    return (
      Number.isInteger(expMs) && expMs > Date.now() && same(sig, viewSig(chatId, artifactId, expMs))
    );
  }

  function registerRoutes(
    app: FastifyInstance,
    exists: (chatId: string, artifactId: string) => boolean,
  ): void {
    type Req = FastifyRequest<{ Params: { chatId: string; artifactId: string } }>;
    /** Signed-in caller and a real artifact, or the reply already sent. */
    const guard = async (
      req: Req,
      reply: { code: (n: number) => { send: (b: unknown) => unknown } },
    ) => {
      if ((await hasBearer(req)) !== true) {
        reply.code(401).send({ error: 'unauthenticated' });
        return false;
      }
      if (!exists(req.params.chatId, req.params.artifactId)) {
        reply.code(404).send({ error: 'artifact not found' });
        return false;
      }
      return true;
    };

    app.post<{ Params: { chatId: string; artifactId: string } }>(
      '/api/chats/:chatId/artifact/:artifactId/view',
      async (req, reply) => {
        if (!(await guard(req, reply))) return reply;
        const { chatId, artifactId } = req.params;
        const exp = Date.now() + VIEW_TTL_MS;
        return reply.send({
          url: `${artifactPath(chatId, artifactId)}?exp=${exp}&sig=${viewSig(chatId, artifactId, exp)}`,
        });
      },
    );

    const sharePath = '/api/chats/:chatId/artifact/:artifactId/share';
    app.get<{ Params: { chatId: string; artifactId: string } }>(sharePath, async (req, reply) => {
      if (!(await guard(req, reply))) return reply;
      const { chatId, artifactId } = req.params;
      const token = readToken(chatId, artifactId);
      return reply.send({ url: token === null ? null : shareUrl(chatId, artifactId, token) });
    });
    // Turning sharing on again keeps the link already handed out.
    app.put<{ Params: { chatId: string; artifactId: string } }>(sharePath, async (req, reply) => {
      if (!(await guard(req, reply))) return reply;
      const { chatId, artifactId } = req.params;
      let token = readToken(chatId, artifactId);
      if (token === null) {
        token = randomBytes(32).toString('hex');
        const f = tokenFile(chatId, artifactId);
        writeFileSync(`${f}.tmp`, token, { encoding: 'utf8', mode: 0o600 });
        renameSync(`${f}.tmp`, f);
      }
      return reply.send({ url: shareUrl(chatId, artifactId, token) });
    });
    app.delete<{ Params: { chatId: string; artifactId: string } }>(
      sharePath,
      async (req, reply) => {
        if (!(await guard(req, reply))) return reply;
        rmSync(tokenFile(req.params.chatId, req.params.artifactId), { force: true });
        return reply.send({ url: null });
      },
    );
  }

  return {
    appUrl: (chatId, artifactId) =>
      `${artifactPath(chatId, artifactId)}?sig=${appSig(chatId, artifactId)}`,
    hasBearer,
    authorised,
    registerRoutes,
  };
}
