// Who may open an artifact (spec/14 § Artifacts — Serving, Sharing).
//
// A page loads in a frame or a browser tab that cannot attach a bearer, so access
// rides in the query string:
//   - `?link=`: a link from `links.ts`. Whoever `maySave` allows is given one that
//     may also save the page's state, but not act for the user; anyone else, and
//     "anyone with the link" sharing, one that may only read.
// The bare address carries neither, so it needs sign-in: a surface asks for a
// link with its credential before it loads one.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { TEMPLATES } from './artifact-library.js';
import type { Caller } from './caller/caller.js';
import { createLinks, type LinkRefusal, type LinkScope } from './links.js';
import type { SealedStore } from './sealed-store.js';
import { ARTIFACT_LINK_SECRET } from './server-secrets.js';

/** The page can read its own link, so a leaked one is good for a day; an open page is given the next (`liveShim`). */
const VIEW_TTL_MS = 24 * 3600 * 1000;
const SHARE_TTL_MS = 30 * 24 * 3600 * 1000;
/** A `.share` file that holds a bare token: the `?share=<token>` form of share link. */
const OLD_SHARE_RE = /^[0-9a-f]{64}$/;

export type LinkQuery = { link?: string; share?: string };

export type ArtifactAccess =
  | { scope: LinkScope }
  | { refused: 'unauthenticated' | Exclude<LinkRefusal, 'invalid'> };

/** Kept beside the artifact as `<id>.share`. */
interface ShareState {
  /** Moves when sharing is turned off, which ends every link made before. */
  rev: number;
  /** When the share link stops; null while the artifact is not shared. */
  exp: number | null;
  /** Set when the file holds a bare token. */
  oldToken?: string;
}

/** The link-signing secret, made the first time it is asked for. A sealed
 * value that is not one is an error: a new secret would kill every link already issued. */
export function loadLinkSecret(secrets: SealedStore): Buffer {
  const secret = Buffer.from(
    secrets.getOrCreate(ARTIFACT_LINK_SECRET, () => randomBytes(32).toString('hex')),
    'hex',
  );
  if (secret.length !== 32) throw new Error(`the sealed "${ARTIFACT_LINK_SECRET}" is malformed`);
  return secret;
}

export function refusalCode(
  refused: Extract<ArtifactAccess, { refused: string }>['refused'],
): string {
  return refused === 'unauthenticated' ? refused : `link_${refused}`;
}

export function artifactPath(chatId: string, artifactId: string): string {
  return `/api/chats/${encodeURIComponent(chatId)}/artifact/${encodeURIComponent(artifactId)}`;
}

/** The artifact's tab in the web app (`TAB_KINDS.artifact` in `web/src/layout/tabKinds.tsx`). */
export function artifactTabPath(chatId: string, artifactId: string): string {
  return `/app/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}`;
}

export interface ArtifactLinks {
  /** The address with a read link on it, for a surface's image, video or download. */
  readUrl(chatId: string, artifactId: string, expiresAt: number): string;
  /**
   * What the request may do: a signed-in caller may write, a link has its own scope, and a template
   * is only ever read. A credential that is presented must be good: a link does not rescue it.
   */
  access(
    req: FastifyRequest<{ Querystring: LinkQuery }>,
    chatId: string,
    artifactId: string,
  ): ArtifactAccess;
  /** The `?link=` a `?share=<token>` address stands for, if this request holds the stored token. */
  movedShare(
    req: FastifyRequest<{ Querystring: LinkQuery }>,
    chatId: string,
    artifactId: string,
  ): string | null;
  /** `POST .../view` and `GET`/`PUT`/`DELETE .../share`. */
  registerRoutes(
    app: FastifyInstance,
    exists: (chatId: string, artifactId: string) => boolean,
    maySave: (caller: Caller) => boolean,
  ): void;
}

export function createArtifactLinks(artifactsDir: string, secret: Buffer): ArtifactLinks {
  const links = createLinks(secret);
  const same = (a: string, b: string): boolean => {
    // Lengths in BYTES: `timingSafeEqual` throws on unequal buffers, and 64
    // multi-byte characters are 64 long but not 64 bytes.
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  const resource = (chatId: string, artifactId: string): string =>
    `artifact|${chatId}|${artifactId}`;

  const shareFile = (chatId: string, artifactId: string): string =>
    join(artifactsDir, chatId, `${artifactId}.share`);
  /** A state that cannot be read is a loud failure, not "not shared". */
  const readShare = (chatId: string, artifactId: string): ShareState => {
    const f = shareFile(chatId, artifactId);
    if (!existsSync(f)) return { rev: 0, exp: null };
    const text = readFileSync(f, 'utf8').trim();
    if (OLD_SHARE_RE.test(text)) {
      return { rev: 0, exp: Math.floor(statSync(f).mtimeMs) + SHARE_TTL_MS, oldToken: text };
    }
    try {
      const state = JSON.parse(text) as ShareState;
      if (
        Number.isSafeInteger(state.rev) &&
        (state.exp === null || Number.isSafeInteger(state.exp))
      )
        return state;
    } catch {
      // Reported below with the file's name.
    }
    throw new Error(`artifact share state is unreadable (${f}); stop sharing to reset it`);
  };
  const writeShare = (chatId: string, artifactId: string, state: ShareState): void => {
    const f = shareFile(chatId, artifactId);
    writeFileSync(`${f}.tmp`, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    renameSync(`${f}.tmp`, f);
  };
  const linkUrl = (
    chatId: string,
    artifactId: string,
    scope: LinkScope,
    expiresAt: number,
    rev: number,
  ): string =>
    `${artifactPath(chatId, artifactId)}?link=${links.mint({ resource: resource(chatId, artifactId), scope, expiresAt, rev })}`;
  const shareUrl = (chatId: string, artifactId: string, state: ShareState): string | null =>
    state.exp === null || state.exp <= Date.now()
      ? null
      : linkUrl(chatId, artifactId, 'read', state.exp, state.rev);

  function access(
    req: FastifyRequest<{ Querystring: LinkQuery }>,
    chatId: string,
    artifactId: string,
  ): ArtifactAccess {
    if (req.headers.authorization !== undefined) {
      return req.caller.scopes.includes('account')
        ? { scope: chatId === TEMPLATES ? 'read' : 'write' }
        : { refused: 'unauthenticated' };
    }
    const { link } = req.query;
    if (typeof link !== 'string') return { refused: 'unauthenticated' };
    const verdict = links.check(
      link,
      resource(chatId, artifactId),
      readShare(chatId, artifactId).rev,
      Date.now(),
    );
    if ('scope' in verdict) return chatId === TEMPLATES ? { scope: 'read' } : verdict;
    return { refused: verdict.refused === 'invalid' ? 'unauthenticated' : verdict.refused };
  }

  function movedShare(
    req: FastifyRequest<{ Querystring: LinkQuery }>,
    chatId: string,
    artifactId: string,
  ): string | null {
    if (typeof req.query.share !== 'string') return null;
    const state = readShare(chatId, artifactId);
    if (state.oldToken === undefined || state.exp === null) return null;
    if (!same(req.query.share, state.oldToken)) return null;
    return linkUrl(chatId, artifactId, 'read', state.exp, state.rev);
  }

  function registerRoutes(
    app: FastifyInstance,
    exists: (chatId: string, artifactId: string) => boolean,
    maySave: (caller: Caller) => boolean,
  ): void {
    type Req = FastifyRequest<{ Params: { chatId: string; artifactId: string } }>;
    /** A real artifact, or the reply already sent. */
    const guard = (req: Req, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      if (!exists(req.params.chatId, req.params.artifactId)) {
        reply.code(404).send({ error: 'artifact not found' });
        return false;
      }
      return true;
    };

    app.post<{ Params: { chatId: string; artifactId: string } }>(
      '/api/chats/:chatId/artifact/:artifactId/view',
      async (req, reply) => {
        if (!guard(req, reply)) return reply;
        const { chatId, artifactId } = req.params;
        const { rev } = readShare(chatId, artifactId);
        const scope = maySave(req.caller) ? 'save' : 'read';
        return reply.send({
          url: linkUrl(chatId, artifactId, scope, Date.now() + VIEW_TTL_MS, rev),
        });
      },
    );

    const sharePath = '/api/chats/:chatId/artifact/:artifactId/share';
    app.get<{ Params: { chatId: string; artifactId: string } }>(sharePath, async (req, reply) => {
      if (!guard(req, reply)) return reply;
      const { chatId, artifactId } = req.params;
      return reply.send({ url: shareUrl(chatId, artifactId, readShare(chatId, artifactId)) });
    });
    // Turning sharing on again keeps a link already handed out, for as long as it has left.
    app.put<{ Params: { chatId: string; artifactId: string } }>(sharePath, async (req, reply) => {
      if (!guard(req, reply)) return reply;
      const { chatId, artifactId } = req.params;
      let state = readShare(chatId, artifactId);
      if (shareUrl(chatId, artifactId, state) === null) {
        state = { rev: state.rev, exp: Date.now() + SHARE_TTL_MS };
        writeShare(chatId, artifactId, state);
      }
      return reply.send({ url: shareUrl(chatId, artifactId, state) });
    });
    // The new counter is the time, so a state too torn to read can still be reset.
    app.delete<{ Params: { chatId: string; artifactId: string } }>(
      sharePath,
      async (req, reply) => {
        if (!guard(req, reply)) return reply;
        writeShare(req.params.chatId, req.params.artifactId, { rev: Date.now(), exp: null });
        return reply.send({ url: null });
      },
    );
  }

  return {
    readUrl: (chatId, artifactId, expiresAt) =>
      linkUrl(chatId, artifactId, 'read', expiresAt, readShare(chatId, artifactId).rev),
    access,
    movedShare,
    registerRoutes,
  };
}
