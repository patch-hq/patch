// Artifacts — the server half of Patch's own Artifact tool (spec/14
// § Artifacts, spec/01 § Endpoints).
//
// Two pieces:
//   1. A host-link bridge for `patch.artifact.publish_request` (mirrors
//      jobs/rpc-bridge.ts): write the page under `<artifactsDir>/<chatId>/`,
//      reply `patch.artifact.publish_response` with the URL it is now served
//      from. The host only stamps the chat card AFTER this reply, so a
//      failure here never produces a URL that 404s.
//   2. `GET /api/chats/:chatId/artifact/:artifactId` — serves the stored page.
//      Who may open it is `artifact-links.ts`'s call; `serveContent` sandboxes
//      it into an opaque origin.
//   3. Per-artifact key-value storage. An opaque origin makes `localStorage`
//      throw, so the served page gets a shim (`http/content-shim.ts`) that replaces
//      `localStorage` with a synchronous in-page map, hydrated from the state
//      the server inlines at serve time and written back through
//      `PUT .../storage` (same query the page was opened with).
//   4. A page's live side (`artifact-live.ts`): `GET .../live` tells an open page what
//      changed, `POST .../ui` keeps its state, and `POST .../action` takes what was done on it
//      from the surface that shows it, never from the page.

import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { PatchArtifactPublishRequestEvent, type WireEvent } from '@patch/wire';
import {
  artifactPath,
  artifactTabPath,
  createArtifactLinks,
  type LinkQuery,
} from './artifact-links.js';
import { TEMPLATES, type ArtifactLibrary } from './artifact-library.js';
import { registerLibraryRoutes } from './artifact-library-routes.js';
import { safeChatId } from './chat-id.js';
import type { HostLink } from './host-link.js';
import type { PresenceTracker } from './presence.js';
import type { Roster } from './roster.js';
import { isDeclaredAction } from './page-actions.js';
import {
  PageAction,
  PageRequest,
  MAX_REQUEST_BYTES,
  TooManyMessagesError,
  type ArtifactLive,
  type LiveEvent,
} from './artifact-live.js';
import { serveContent } from './http/content.js';
import { injectIntoHead, liveShim, storageShim } from './http/content-shim.js';
import { LINK_REFUSAL_TEXT } from './links.js';
import { createMediaLinks } from './media-links.js';
import { SIGNIN_PAGE_CSP, signInPage, wantsHtml } from './signin-page.js';
import { isResizable, parseThumbWidth, resizeImage } from './image-thumb.js';

const BRIDGE_SURFACE_ID = 'artifact-bridge';
/** Ids are daemon-minted hex digests; charset-validate before touching the fs. */
const ID_RE = /^[0-9a-f]{2,64}$/;
/** Mirrors the host-side ceiling (spec/14 § Artifacts), post-wrapping. */
const MAX_ARTIFACT_BYTES = 3 * 1024 * 1024;
/** Raw bodies (images, PDFs, videos, files) are base64 of up to 50 MB of source
 * (the host's video/file cap), so they get their own ceiling: 50 MB * 4/3, rounded up. */
const MAX_RAW_ARTIFACT_BYTES = 70 * 1024 * 1024;
/** A `raw`-published artifact's sidecar: what content-type to serve `<id>.bin`
 * back with. Its mere presence (checked before `<id>.html`) is what tells the
 * GET route which of the two this id is — see `registerArtifactRoutes` below. */
interface RawArtifactSidecar {
  contentType: string;
  /** Present for a downloadable file: served as an attachment under this name. */
  filename?: string;
}

export interface ArtifactRoutesDeps {
  logger: Logger;
  hostLink: HostLink;
  /** Root artifacts are written under: `<dir>/<chatId>/<artifactId>.html`. */
  artifactsDir: string;
  /** Signs in-app and view links (artifact-links.ts). */
  linkSecret: Buffer;
  live: ArtifactLive;
  library: ArtifactLibrary;
  roster: Pick<Roster, 'get'>;
  presence: Pick<PresenceTracker, 'protocolOf'>;
}

/** Ceiling on one artifact's stored key-value state (serialised JSON). */
const MAX_STORAGE_BYTES = 512 * 1024;

/** Keeps a quiet stream open through a proxy, and is when a link that has ended since is noticed. */
const LIVE_BEAT_MS = 25_000;

/** What the artifact pane asks of the page it frames: links open outside,
 * and Back/Forward, find and scroll position travel as messages. */
const ARTIFACT_CHROME = `<script>(function(){
addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||e.defaultPrevented)return;var h=a.getAttribute('href');if(!h||h.charAt(0)==='#'||!/^(https?:|mailto:|tel:)/i.test(a.href))return;e.preventDefault();window.open(a.href,'_blank','noopener')});
function nav(){parent.postMessage({type:'patch:artifact-nav',canGoBack:navigation.canGoBack,canGoForward:navigation.canGoForward},'*')}
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-go')return;if(d.dir==='back')history.back();else if(d.dir==='forward')history.forward()});
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-find')return;var ok=false;if(d.query===''){getSelection().removeAllRanges()}else{ok=find(d.query,false,d.backwards===true,true)}parent.postMessage({type:'patch:artifact-find-result',found:ok},'*')});
addEventListener('keydown',function(e){if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='f'){e.preventDefault();parent.postMessage({type:'patch:artifact-find-open'},'*')}});
var st=null;addEventListener('scroll',function(){if(st===null)st=setTimeout(function(){st=null;parent.postMessage({type:'patch:artifact-scroll',x:scrollX,y:scrollY},'*')},100)},{passive:true});
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-restore-scroll')return;var n=0;(function t(){scrollTo(d.x,d.y);if(n++<20&&Math.abs(scrollY-d.y)>1)setTimeout(t,50)})()});
if(window.navigation){nav();navigation.addEventListener('navigatesuccess',nav)}
})();</script>`;

function refusalCode(refused: 'unauthenticated' | 'expired' | 'revoked'): string {
  return refused === 'unauthenticated' ? refused : `link_${refused}`;
}

const storageFileIn = (dir: string, chatId: string, artifactId: string): string =>
  join(dir, chatId, `${artifactId}.storage.json`);

/** What a page has saved, `{}` when nothing. A malformed store is a loud failure, not an empty
 * page: serving `{}` would let the next write overwrite the user's saved state. */
export function readArtifactStorage(
  dir: string,
  chatId: string,
  artifactId: string,
): Record<string, string> {
  const f = storageFileIn(dir, chatId, artifactId);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Record<string, string>) : {};
}

/** Whether the server holds a page or file under this id. */
export const artifactPublished = (dir: string, chatId: string, artifactId: string): boolean =>
  existsSync(join(dir, chatId, `${artifactId}.html`)) ||
  existsSync(join(dir, chatId, `${artifactId}.meta.json`));

export function registerArtifactRoutes(app: FastifyInstance, deps: ArtifactRoutesDeps): () => void {
  const links = createArtifactLinks(deps.artifactsDir, deps.linkSecret, deps.presence);

  const storageFile = (chatId: string, artifactId: string): string =>
    storageFileIn(deps.artifactsDir, chatId, artifactId);
  const readStorage = (chatId: string, artifactId: string): Record<string, string> =>
    readArtifactStorage(deps.artifactsDir, chatId, artifactId);

  const artifactExists = (chatId: string, artifactId: string): boolean =>
    artifactPublished(deps.artifactsDir, chatId, artifactId);
  createMediaLinks(deps.linkSecret).registerRoutes(app, links);
  registerLibraryRoutes(app, { ...deps, links });
  links.registerRoutes(
    app,
    (chatId, artifactId) =>
      safeChatId(chatId) && ID_RE.test(artifactId) && artifactExists(chatId, artifactId),
  );

  const unsub = deps.hostLink.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (event.type !== 'patch.artifact.publish_request') return;
    const parsed = PatchArtifactPublishRequestEvent.safeParse(event);
    // Answer the host that asked. `send()` would route by the chat's registry
    // entry or the Manager host — a chat the server has not mapped yet,
    // or one on a non-Manager host, never got its answer and the host sat out its
    // timeout (`502 view_file_publish_failed: artifact publish timed out`).
    const reply = (out: WireEvent): void => {
      if (fromHostId !== null) deps.hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, out);
      else deps.hostLink.send(BRIDGE_SURFACE_ID, out);
    };
    if (!parsed.success) {
      reply({
        type: 'patch.artifact.publish_response',
        requestId: event.requestId,
        ok: false,
        error: { code: 'invalid_data', message: parsed.error.message },
      });
      return;
    }
    const { requestId, chatId, artifactId, html, raw } = parsed.data;
    if (!safeChatId(chatId) || !ID_RE.test(artifactId)) {
      reply({
        type: 'patch.artifact.publish_response',
        requestId,
        ok: false,
        error: { code: 'invalid_data', message: 'invalid chatId or artifactId' },
      });
      return;
    }
    if ((html === undefined) === (raw === undefined)) {
      reply({
        type: 'patch.artifact.publish_response',
        requestId,
        ok: false,
        error: { code: 'invalid_data', message: 'exactly one of html/raw must be set' },
      });
      return;
    }
    const limit = raw !== undefined ? MAX_RAW_ARTIFACT_BYTES : MAX_ARTIFACT_BYTES;
    if (Buffer.byteLength(html ?? raw!.base64, 'utf8') > limit) {
      reply({
        type: 'patch.artifact.publish_response',
        requestId,
        ok: false,
        error: { code: 'invalid_data', message: 'artifact too large' },
      });
      return;
    }
    try {
      const dir = join(deps.artifactsDir, chatId);
      mkdirSync(dir, { recursive: true });
      // Republish overwrites in place — same id, same URL (spec/14).
      if (raw !== undefined) {
        writeFileSync(join(dir, `${artifactId}.bin`), Buffer.from(raw.base64, 'base64'));
        writeFileSync(
          join(dir, `${artifactId}.meta.json`),
          JSON.stringify({
            contentType: raw.contentType,
            ...(raw.filename !== undefined ? { filename: raw.filename } : {}),
          } satisfies RawArtifactSidecar),
          'utf8',
        );
      } else {
        writeFileSync(join(dir, `${artifactId}.html`), html!, 'utf8');
      }
    } catch (err) {
      deps.logger.error(
        { chatId, artifactId, err: (err as Error).message },
        'artifact: store failed',
      );
      reply({
        type: 'patch.artifact.publish_response',
        requestId,
        ok: false,
        error: { code: 'internal', message: (err as Error).message },
      });
      return;
    }
    reply({
      type: 'patch.artifact.publish_response',
      requestId,
      ok: true,
      url: artifactPath(chatId, artifactId),
    });
  });

  app.get<{
    Params: { chatId: string; artifactId: string };
    Querystring: LinkQuery & { w?: string };
  }>('/api/chats/:chatId/artifact/:artifactId', { logLevel: 'warn' }, async (req, reply) => {
    const { chatId, artifactId } = req.params;
    if (!safeChatId(chatId) || !ID_RE.test(artifactId)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    const moved = links.movedShare(req, chatId, artifactId);
    if (moved !== null) return reply.redirect(moved, 302);
    const access = links.access(req, chatId, artifactId);
    if ('refused' in access) {
      if (wantsHtml(req.headers.accept)) {
        return reply
          .code(401)
          .header('content-type', 'text/html; charset=utf-8')
          .header('content-security-policy', SIGNIN_PAGE_CSP)
          .header('cache-control', 'no-store')
          .send(
            signInPage(
              artifactPath(chatId, artifactId),
              artifactTabPath(chatId, artifactId),
              access.refused === 'unauthenticated' ? undefined : LINK_REFUSAL_TEXT[access.refused],
            ),
          );
      }
      return reply.code(401).send({ error: refusalCode(access.refused) });
    }
    const dir = join(deps.artifactsDir, chatId);
    // A `raw` publish leaves a sidecar next to its `.bin`; its presence, checked
    // first, is what tells apart the two kinds an id can be.
    const metaFile = join(dir, `${artifactId}.meta.json`);
    if (existsSync(metaFile)) {
      const binFile = join(dir, `${artifactId}.bin`);
      if (!existsSync(binFile)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as RawArtifactSidecar;
      const raw = (body: Buffer | Readable, status?: number): FastifyReply =>
        serveContent(reply, {
          body,
          type: meta.contentType,
          cacheControl: 'private, no-cache',
          ...(meta.filename !== undefined ? { filename: meta.filename } : {}),
          ...(status !== undefined ? { status } : {}),
        });
      // `?w=` — a display-size copy of a still image (see image-thumb.ts).
      const thumb = parseThumbWidth(req.query.w);
      if (!thumb.ok) return reply.code(400).send({ error: 'bad_width', message: thumb.message });
      if (thumb.width !== undefined && isResizable(meta.contentType)) {
        const resized = await resizeImage(
          () => readFileSync(binFile),
          meta.contentType,
          thumb.width,
        );
        return raw(resized);
      }
      // Stream from disk: a video can be 50 MB and a <video> issues many Range
      // requests, so never load the whole file on the event loop.
      const size = statSync(binFile).size;
      // A <video> seeks with byte-range requests; without a 206 it can only
      // play from the start.
      if (meta.contentType.startsWith('video/')) {
        reply.header('accept-ranges', 'bytes');
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
        // `bytes=-` (no numbers) is malformed: ignore it and serve the whole file.
        if (m && (m[1] !== '' || m[2] !== '')) {
          const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
          const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
          if (start > end || start >= size) {
            return reply.code(416).header('content-range', `bytes */${size}`).send();
          }
          reply
            .header('content-range', `bytes ${start}-${end}/${size}`)
            .header('content-length', end - start + 1);
          return raw(createReadStream(binFile, { start, end }), 206);
        }
      }
      reply.header('content-length', size);
      return raw(createReadStream(binFile));
    }
    const file = join(dir, `${artifactId}.html`);
    if (!existsSync(file)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    // A template is looked at, not used: nothing done on it is kept or sent.
    const writes = access.scope !== 'read' && chatId !== TEMPLATES;
    const shim =
      storageShim({
        state: readStorage(chatId, artifactId),
        url: writes ? `${artifactPath(chatId, artifactId)}/storage` : null,
      }) +
      liveShim({
        ...deps.live.data(chatId, artifactId),
        base: artifactPath(chatId, artifactId),
        acts: !writes ? 'none' : access.scope === 'write' ? 'self' : 'surface',
      }) +
      ARTIFACT_CHROME;
    return serveContent(reply, {
      body: injectIntoHead(readFileSync(file, 'utf8'), shim),
      type: 'text/html; charset=utf-8',
      // A republished page keeps its URL, so a reload must never be answered from cache.
      cacheControl: 'no-store',
    });
  });

  // The page runs in an opaque origin, so its fetches are cross-origin: answer
  // the (unauthenticated-by-origin, signed-by-query) calls with open CORS.
  const storageCors = (reply: { header: (k: string, v: string) => unknown }): void => {
    reply.header('access-control-allow-origin', '*');
    reply.header('access-control-allow-methods', 'GET, PUT, POST, OPTIONS');
    reply.header('access-control-allow-headers', 'content-type');
  };
  const storagePath = '/api/chats/:chatId/artifact/:artifactId/storage';
  type StorageReq = FastifyRequest<{
    Params: { chatId: string; artifactId: string };
    Querystring: LinkQuery;
  }>;
  app.options(storagePath, { logLevel: 'warn' }, async (_req, reply) => {
    storageCors(reply);
    return reply.code(204).send();
  });
  app.get(storagePath, { logLevel: 'warn' }, async (req: StorageReq, reply) => {
    storageCors(reply);
    const { chatId, artifactId } = req.params;
    if (!safeChatId(chatId) || !ID_RE.test(artifactId) || !artifactExists(chatId, artifactId)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    const access = links.access(req, chatId, artifactId);
    if ('refused' in access) return reply.code(401).send({ error: refusalCode(access.refused) });
    return reply.code(200).send(readStorage(chatId, artifactId));
  });
  // Body is the whole key-value map as JSON. `text/plain` keeps the page's
  // PUT free of a preflight; Fastify gets it as a string.
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });
  app.put(
    storagePath,
    { logLevel: 'warn', bodyLimit: MAX_STORAGE_BYTES + 1024 },
    async (req: StorageReq, reply) => {
      storageCors(reply);
      const { chatId, artifactId } = req.params;
      if (!safeChatId(chatId) || !ID_RE.test(artifactId) || !artifactExists(chatId, artifactId)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const access = links.access(req, chatId, artifactId);
      if ('refused' in access) return reply.code(401).send({ error: refusalCode(access.refused) });
      if (access.scope === 'read') return reply.code(403).send({ error: 'link_read_only' });
      const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return reply.code(400).send({ error: 'body must be a JSON object of strings' });
      }
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        !Object.values(parsed).every((v) => typeof v === 'string')
      ) {
        return reply.code(400).send({ error: 'body must be a JSON object of strings' });
      }
      if (Buffer.byteLength(raw, 'utf8') > MAX_STORAGE_BYTES) {
        return reply.code(413).send({ error: 'artifact storage too large' });
      }
      const file = storageFile(chatId, artifactId);
      writeFileSync(`${file}.tmp`, raw, 'utf8');
      renameSync(`${file}.tmp`, file);
      deps.live.tell(chatId, artifactId, 'saved');
      return reply.code(204).send();
    },
  );

  const livePath = '/api/chats/:chatId/artifact/:artifactId/live';
  type LiveReq = FastifyRequest<{
    Params: { chatId: string; artifactId: string };
    Querystring: LinkQuery & { rev?: string };
  }>;
  app.get(livePath, { logLevel: 'warn' }, async (req: LiveReq, reply) => {
    storageCors(reply);
    const { chatId, artifactId } = req.params;
    if (!safeChatId(chatId) || !ID_RE.test(artifactId) || !artifactExists(chatId, artifactId)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    const access = links.access(req, chatId, artifactId);
    if ('refused' in access) return reply.code(401).send({ error: refusalCode(access.refused) });
    const stream = new PassThrough();
    const tell = (e: LiveEvent): void => {
      if (stream.writableEnded) return;
      const said = e === 'data' ? deps.live.data(chatId, artifactId) : {};
      stream.write(`event: ${e}\ndata: ${JSON.stringify(said)}\n\n`);
    };
    const off = deps.live.listen(chatId, artifactId, tell);
    const beat = setInterval(() => {
      if ('refused' in links.access(req, chatId, artifactId)) stream.end();
      else stream.write(':\n\n');
    }, LIVE_BEAT_MS);
    beat.unref();
    reply.raw.once('close', () => {
      off();
      clearInterval(beat);
      stream.destroy();
    });
    stream.write(':\n\n');
    // What changed while the page was not listening.
    if (deps.live.data(chatId, artifactId).rev !== Number(req.query.rev)) tell('data');
    if (access.scope !== 'read') tell('saved');
    return reply
      .header('content-type', 'text/event-stream')
      .header('cache-control', 'no-store')
      .header('x-accel-buffering', 'no')
      .send(stream);
  });

  /** Takes an action for the agent, if the page as published declares it. */
  const act = (
    chatId: string,
    artifactId: string,
    action: PageAction,
    reply: FastifyReply,
  ): FastifyReply => {
    const file = join(deps.artifactsDir, chatId, `${artifactId}.html`);
    if (!existsSync(file)) return reply.code(404).send({ error: 'artifact not found' });
    if (!isDeclaredAction(readFileSync(file, 'utf8'), action.text)) {
      return reply.code(403).send({ error: 'action_not_declared' });
    }
    try {
      deps.live.takeAction(chatId, artifactId, action);
    } catch (err) {
      if (!(err instanceof TooManyMessagesError)) throw err;
      return reply.code(429).send({ error: err.message });
    }
    return reply.code(204).send();
  };

  const uiPath = '/api/chats/:chatId/artifact/:artifactId/ui';
  app.options(uiPath, { logLevel: 'warn' }, async (_req, reply) => {
    storageCors(reply);
    return reply.code(204).send();
  });
  app.post(
    uiPath,
    { logLevel: 'warn', bodyLimit: MAX_REQUEST_BYTES },
    async (req: StorageReq, reply) => {
      storageCors(reply);
      const { chatId, artifactId } = req.params;
      if (!safeChatId(chatId) || !ID_RE.test(artifactId) || !artifactExists(chatId, artifactId)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const access = links.access(req, chatId, artifactId);
      if ('refused' in access) return reply.code(401).send({ error: refusalCode(access.refused) });
      if (access.scope === 'read') return reply.code(403).send({ error: 'link_read_only' });
      let body: unknown = req.body;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          return reply.code(400).send({ error: 'body must be JSON' });
        }
      }
      const parsed = PageRequest.safeParse(body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid request', issues: parsed.error.issues });
      }
      const { data } = parsed;
      if (data.method === 'ui/update-model-context') {
        deps.live.keepContext(chatId, artifactId, data.params.structuredContent);
        return reply.code(204).send();
      }
      if (access.scope !== 'write') return reply.code(403).send({ error: 'surface_must_send' });
      const { content, _meta } = data.params;
      return act(chatId, artifactId, { id: data.id, at: _meta.at, text: content[0]!.text }, reply);
    },
  );

  // An action wakes the agent, so it takes the surface's credential: the surface has shown the
  // user the text and they have pressed Send, on a control the page cannot reach.
  app.post<{ Params: { chatId: string; artifactId: string } }>(
    '/api/chats/:chatId/artifact/:artifactId/action',
    { bodyLimit: MAX_REQUEST_BYTES },
    async (req, reply) => {
      const { chatId, artifactId } = req.params;
      if (!safeChatId(chatId) || !ID_RE.test(artifactId)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const parsed = PageAction.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid request', issues: parsed.error.issues });
      }
      return act(chatId, artifactId, parsed.data, reply);
    },
  );

  return unsub;
}
