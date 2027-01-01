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
//   3. Per-artifact key-value storage (`artifact-storage.ts`), which stands in for the page's
//      `localStorage`.
//   4. A page's live side (`artifact-live.ts`): `GET .../live` tells an open page what
//      changed, `POST .../ui` keeps its state, and `POST .../action` and `.../auto` take what
//      was done on it from the surface that shows it, never from the page.

import { randomBytes } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { PatchArtifactPublishRequestEvent, type PageAskFirst, type WireEvent } from '@patch/wire';
import { SCREEN_UNTRUSTED } from '@patch/wire/audio';
import {
  artifactPath,
  artifactTabPath,
  createArtifactLinks,
  refusalCode,
  type LinkQuery,
} from './artifact-links.js';
import type { ArtifactLibrary } from './artifact-library.js';
import { registerLibraryRoutes } from './artifact-library-routes.js';
import { speaksForOwner, type Caller } from './caller/caller.js';
import { safeChatId } from './chat-id.js';
import type { HostLink } from './host-link.js';
import type { Roster } from './roster.js';
import {
  PageAction,
  MAX_ACTION_BYTES,
  type ArtifactLive,
  type LiveEvent,
} from './artifact-live.js';
import { readArtifactStorage, registerArtifactStorageRoutes } from './artifact-storage.js';
import { serveContent, type Content } from './http/content.js';
import { injectIntoHead, liveShim, storageShim } from './http/content-shim.js';
import { SCROLL_SHIM } from './http/scroll-shim.js';
import { pageCors } from './http/page-cors.js';
import { LINK_REFUSAL_TEXT } from './links.js';
import { createMediaLinks } from './media-links.js';
import { signInPage, signInPageCsp, wantsHtml } from './signin-page.js';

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

const SendsBody = z.discriminatedUnion('on', [
  z.object({ on: z.literal(true), version: z.string() }).strict(),
  z.object({ on: z.literal(false) }).strict(),
]);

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
  /** The screens the owner has said trust everyone. */
  voiceTrustedDevices: () => readonly string[];
}

/** Keeps a quiet stream open through a proxy, and is when a link that has ended since is noticed. */
const LIVE_BEAT_MS = 25_000;

/** What the artifact pane asks of the page it frames: links open outside (by the app where the frame
 * may open nothing, as in the desktop app), and Back/Forward and find travel as messages. */
const ARTIFACT_CHROME = `<script>(function(){
var open=window.open;window.open=function(u){try{parent.postMessage({type:'patch:open-link',url:new URL(u,location.href).href},'*')}catch(_){}return open.apply(window,arguments)};
addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||e.defaultPrevented)return;var h=a.getAttribute('href');if(!h||h.charAt(0)==='#'||!/^(https?:|mailto:|tel:)/i.test(a.href))return;e.preventDefault();window.open(a.href,'_blank','noopener')});
function nav(){parent.postMessage({type:'patch:artifact-nav',canGoBack:navigation.canGoBack,canGoForward:navigation.canGoForward},'*')}
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-go')return;if(d.dir==='back')history.back();else if(d.dir==='forward')history.forward()});
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-find')return;var ok=false;if(d.query===''){getSelection().removeAllRanges()}else{ok=find(d.query,false,d.backwards===true,true)}parent.postMessage({type:'patch:artifact-find-result',found:ok},'*')});
addEventListener('keydown',function(e){if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='f'){e.preventDefault();parent.postMessage({type:'patch:artifact-find-open'},'*')}});
if(window.navigation){nav();navigation.addEventListener('navigatesuccess',nav)}
})();</script>`;

/** Whether the server holds a page or file under this id. */
export const artifactPublished = (dir: string, chatId: string, artifactId: string): boolean =>
  ['html', 'meta.json'].some((kind) => existsSync(join(dir, chatId, `${artifactId}.${kind}`))) &&
  // A disk that ignores case finds the folder by other spellings; what may be done in one goes by its name.
  basename(realpathSync.native(join(dir, chatId))) === chatId;

export function registerArtifactRoutes(app: FastifyInstance, deps: ArtifactRoutesDeps): () => void {
  const links = createArtifactLinks(deps.artifactsDir, deps.linkSecret);

  const published = (chatId: string, artifactId: string): boolean =>
    ID_RE.test(artifactId) && artifactPublished(deps.artifactsDir, chatId, artifactId);
  const isPage = (chatId: string, artifactId: string): boolean =>
    existsSync(join(deps.artifactsDir, chatId, `${artifactId}.html`));
  createMediaLinks(deps.linkSecret).registerRoutes(app, links);
  registerLibraryRoutes(app, { ...deps, links });
  const forOwner = (caller: Caller): boolean =>
    !('surfaceId' in caller) || speaksForOwner(caller, deps.voiceTrustedDevices());
  links.registerRoutes(app, published, forOwner);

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
    const { requestId, chatId, artifactId, html, raw, vouched } = parsed.data;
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
        if (vouched) deps.library.published(chatId, artifactId);
        deps.live.tell(chatId, artifactId, 'republished');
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
    if (!ID_RE.test(artifactId)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    const moved = links.movedShare(req, chatId, artifactId);
    if (moved !== null) return reply.redirect(moved, 302);
    const access = links.access(req, chatId, artifactId);
    if ('refused' in access) {
      if (wantsHtml(req.headers.accept)) {
        const nonce = randomBytes(16).toString('base64');
        return reply
          .code(401)
          .header('content-type', 'text/html; charset=utf-8')
          .header('content-security-policy', signInPageCsp(nonce))
          .header('cache-control', 'no-store')
          .send(
            signInPage(
              artifactPath(chatId, artifactId),
              artifactTabPath(chatId, artifactId),
              nonce,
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
      const raw = (content: Pick<Content, 'body' | 'status' | 'width'>) =>
        serveContent(reply, {
          ...content,
          type: meta.contentType,
          cacheControl: 'private, no-cache',
          filename: meta.filename,
        });
      // A <video> seeks with byte-range requests; without a 206 it can only
      // play from the start.
      if (meta.contentType.startsWith('video/')) {
        const { size } = statSync(binFile);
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
          return raw({ body: createReadStream(binFile, { start, end }), status: 206 });
        }
      }
      return raw({ body: { file: binFile }, width: req.query.w });
    }
    const file = join(dir, `${artifactId}.html`);
    if (!existsSync(file)) {
      return reply.code(404).send({ error: 'artifact not found' });
    }
    const writes = access.scope !== 'read';
    const shim =
      storageShim({
        state: readArtifactStorage(deps.artifactsDir, chatId, artifactId),
        url: writes ? `${artifactPath(chatId, artifactId)}/storage` : null,
      }) +
      liveShim({
        ...deps.live.data(chatId, artifactId),
        version: deps.library.standing(chatId, artifactId).version,
        base: artifactPath(chatId, artifactId),
        acts: writes,
      }) +
      SCROLL_SHIM +
      ARTIFACT_CHROME;
    return serveContent(reply, {
      body: injectIntoHead(readFileSync(file, 'utf8'), shim),
      type: 'text/html; charset=utf-8',
      // A republished page keeps its URL, so a reload must never be answered from cache.
      cacheControl: 'no-store',
    });
  });

  registerArtifactStorageRoutes(app, { ...deps, links, published });

  const livePath = '/api/chats/:chatId/artifact/:artifactId/live';
  type LiveReq = FastifyRequest<{
    Params: { chatId: string; artifactId: string };
    Querystring: LinkQuery & { rev?: string; version?: string };
  }>;
  app.get(livePath, { logLevel: 'warn' }, async (req: LiveReq, reply) => {
    pageCors(reply);
    const { chatId, artifactId } = req.params;
    if (!published(chatId, artifactId)) {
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
    const { version } = req.query;
    if (
      version !== undefined &&
      isPage(chatId, artifactId) &&
      deps.library.standing(chatId, artifactId).version !== version
    ) {
      tell('republished');
    }
    if (deps.live.data(chatId, artifactId).rev !== Number(req.query.rev)) tell('data');
    if (access.scope !== 'read') tell('saved');
    return reply
      .header('content-type', 'text/event-stream')
      .header('cache-control', 'no-store')
      .header('x-accel-buffering', 'no')
      .send(stream);
  });

  // An action wakes the agent, so it takes the surface's credential, which the page cannot reach:
  // `/action` once the user has been shown the text and pressed Send, `/auto` for a page that may
  // send by itself, which is judged here on the page as it is now.
  for (const by of ['user', 'page'] as const) {
    app.post<{ Params: { chatId: string; artifactId: string } }>(
      `/api/chats/:chatId/artifact/:artifactId/${by === 'user' ? 'action' : 'auto'}`,
      { bodyLimit: MAX_ACTION_BYTES },
      async (req, reply) => {
        const { chatId, artifactId } = req.params;
        if (!published(chatId, artifactId)) {
          return reply.code(404).send({ error: 'artifact not found' });
        }
        const parsed = PageAction.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'invalid request', issues: parsed.error.issues });
        }
        if (!forOwner(req.caller)) {
          return reply.code(403).send({ error: 'speaker_not_trusted', message: SCREEN_UNTRUSTED });
        }
        if (by === 'page') {
          if (!isPage(chatId, artifactId)) {
            return reply.code(404).send({ error: 'artifact not found' });
          }
          const { why, version } = deps.library.standing(chatId, artifactId);
          if (why !== null) {
            return reply
              .code(403)
              .send({ error: 'ask_first', why, version } satisfies PageAskFirst);
          }
        }
        await deps.live.send(chatId, artifactId, parsed.data, by);
        return reply.code(204).send();
      },
    );
  }

  // The user's word on whether a page may send by itself.
  app.put<{ Params: { chatId: string; artifactId: string } }>(
    '/api/chats/:chatId/artifact/:artifactId/auto',
    async (req, reply) => {
      const { chatId, artifactId } = req.params;
      if (!published(chatId, artifactId) || !isPage(chatId, artifactId)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const parsed = SendsBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid request', issues: parsed.error.issues });
      }
      const { version } = deps.library.standing(chatId, artifactId);
      if (parsed.data.on && parsed.data.version !== version) {
        return reply
          .code(409)
          .send({ error: 'page_changed', message: 'The page has changed since. Try again.' });
      }
      deps.library.setSends(chatId, artifactId, parsed.data.on);
      return reply.code(204).send();
    },
  );

  return unsub;
}
