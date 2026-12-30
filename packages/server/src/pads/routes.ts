// Pads — the server half (spec/14 § Pads, spec/01 § Endpoints).
//
// Three surfaces over one store (`store.ts`):
//   1. `/api/pads…` — Patch's own UI (surface bearer): list, create, rename,
//      delete, add captured screens, the app screen library.
//   2. `/api/padx/:id/:link/…` — the editor and the Pad's files, served to an
//      iframe that cannot attach a bearer header, so the URL carries a link
//      (`links.ts`). The editor's own API (state, changes) lives under the
//      same prefix; Send does not, because it needs a credential.
//   3. A host-link bridge for `patch.pad.request` — the agent's
//      `patch_pad_*` tools (create / update / reply / list / collect).
//
// Send draws a picture of every change, then delivers the batch into the
// owning chat as a user turn over the host link. NO FALLBACK: a picture that
// cannot be drawn or a chat that is gone fails the Send and the changes stay
// pending.
//
// A design is agent-written and never runs in Patch's origin. Everything from a
// Pad's files goes out through `serveContent`, which sandboxes it into an opaque
// origin, and every design page carries its frame half (`public/pad-frame.js`),
// the only code that touches the design's DOM. The editor is Patch's own page:
// it stays in the app's origin (its queue, its worker, its API) and talks to
// the design by messages alone (`public/frame-link.js`). Its assets are served
// by name from a fixed list (`sendEditorAsset`), never from a Pad's files.

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import type { Logger } from 'pino';
import type { CaptureStore } from '../captures.js';
import { cspHeader } from '@patch/wire/app-csp';
import {
  inLineage,
  lineageOf,
  PatchPadRequestEvent,
  type PadView,
  type WireEvent,
} from '@patch/wire';
import type { HostLink } from '../host-link.js';
import type { Registry } from '../registry.js';
import type { Roster } from '../roster.js';
import {
  createLinks,
  LINK_REFUSAL_TEXT,
  withoutLinks,
  type LinkRefusal,
  type LinkScope,
} from '../links.js';
import { wantsHtml } from '../signin-page.js';
import { batchMessage, type PicturePlan } from './format.js';
import { DrawingQueue, renderChangePictures, renderThumbnails } from './pictures.js';
import { ScreensError, screensFor, type Screen } from './screens.js';
import {
  PadError,
  PadStore,
  slugify,
  SHARE_TTL_MS,
  deviceId,
  typedMessage,
  validId,
  type Batch,
  type Device,
  type PadRecord,
} from './store.js';
import { isAgents, isPerson, type AuthedCaller } from '../caller/caller.js';
import { authed, refuseUnsigned } from '../http/authed.js';
import { serveContent } from '../http/content.js';
import { localOrigin } from '../http/local-origin.js';
import { injectIntoHead, storageShim } from '../http/content-shim.js';
import { count } from '@patch/wire';

const BRIDGE_SURFACE_ID = 'pads-bridge';
const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, 'public');
const MAX_THUMBS = 40;
/** The most one request may carry of a Pad. More screens than fit go in a further request. */
export const PAD_BODY_LIMIT = 64 * 1024 * 1024;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

export interface PadRoutesDeps {
  /** Where `patch_capture_screen` reads the user's captured screens from. */
  captures: CaptureStore;
  logger: Logger;
  hostLink: HostLink;
  registry: Registry;
  roster: Roster;
  /** `<dataDir>/pads` — one folder per Pad. */
  padsDir: string;
  /** The link-signing secret (shared with artifacts). */
  linkSecret: Buffer;
  idGenerator: () => string;
  /**
   * The server's public address, read when an agent collects a Pad: the
   * pictures in the [Pad] message need an absolute URL, and an agent's call
   * has no browser request to take one from. Empty when none is configured.
   */
  publicUrl: () => string;
}

interface FileInput {
  path: string;
  data: Buffer;
}

function safeRel(rel: string): string {
  const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.split('/').some((p) => p === '..' || p === '')) {
    throw new PadError(400, `bad file path "${rel}"`);
  }
  return norm;
}

/** Patch's own pages and scripts for the editor and the shared view: the only files served from `PUBLIC`. */
const EDITOR_ASSETS = [
  'editor.html',
  'shared.html',
  'shared.js',
  'editor.js',
  'editor.css',
  'marks.css',
  'queue.js',
  'dictation.js',
  'message-bar.js',
  'pad-view.js',
  'frame-link.js',
  'icon.svg',
  'sw.js',
] as const;
type EditorAsset = (typeof EDITOR_ASSETS)[number];

const EDITOR_TTL_MS = 12 * 3600 * 1000;
const PICTURE_TTL_MS = 7 * 24 * 3600 * 1000;
const padResource = (id: string): string => `pad|${id}`;
/** The pictures a sent batch names in its chat message. */
const picturesResource = (id: string): string => `pad-pictures|${id}`;
/** The thumbnails Patch's own lists show. */
const thumbsResource = (id: string): string => `pad-thumbs|${id}`;

const REFUSED_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Pad</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif}p{max-width:22rem;padding:2rem;text-align:center}</style>
</head><body><p>{text}</p></body></html>`;

/** Whether a request carries no `Origin` (not a browser page) or its own host's. A sandboxed design's is `null`. */
function fromOwnPage(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (!URL.canParse(origin)) return false;
  const host = new URL(origin).host;
  return host === req.headers.host || host === req.headers['x-forwarded-host'];
}

/**
 * What Patch's own Pad pages may load: this server's files and nothing inline. `frame-src` also
 * keeps the frame a design is held in on this server's pages: a design that sends its own frame
 * elsewhere is refused by the browser. The desktop app frames the editor from its own scheme.
 */
const EDITOR_CSP = cspHeader({
  'default-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'frame-ancestors': ["'self'", 'patch:'],
});

/** Trusted, so it runs in the app's origin: no sandbox. */
function sendEditorAsset(reply: FastifyReply, name: EditorAsset): FastifyReply {
  if (!EDITOR_ASSETS.includes(name)) throw new PadError(404, `no editor file ${name}`);
  return (
    reply
      .code(200)
      .header('content-type', TYPES[extname(name)] as string)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', EDITOR_CSP)
      // The design it frames must not learn this page's address, whose link can write.
      .header('referrer-policy', 'no-referrer')
      .header('cache-control', 'no-store')
      .send(readFileSync(join(PUBLIC, name)))
  );
}

/**
 * What every design page starts with: `localStorage` that works in an opaque
 * origin, then the frame half, called with the stylesheet of the marks it draws.
 */
function frameHalf(): string {
  const script = readFileSync(join(PUBLIC, 'pad-frame.js'), 'utf8');
  const css = JSON.stringify(readFileSync(join(PUBLIC, 'marks.css'), 'utf8')).replace(
    /</g,
    '\\u003c',
  );
  return `${storageShim(null)}<script>(function(){${script}\npadFrame(${css});})();</script>`;
}

/** A file from a Pad's own folder: agent-written, so sandboxed, and a design page gets its frame half. */
function sendPadFile(reply: FastifyReply, root: string, rel: string): Promise<FastifyReply> {
  const f = serveFileUnder(root, rel);
  return serveContent(reply, {
    body: f.type.startsWith('text/html')
      ? injectIntoHead(f.body.toString('utf8'), frameHalf())
      : f.body,
    type: f.type,
    cacheControl: 'no-store',
    // Reached by its signed or shared address alone, and a design fetches its own files from an opaque origin.
    capabilityUrl: true,
  });
}

function serveFileUnder(root: string, rel: string): { type: string; body: Buffer } {
  const base = resolve(root);
  let p = resolve(base, `.${sep}${rel}`);
  if (p !== base && !p.startsWith(base + sep)) throw new PadError(403, 'outside the pad');
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
  if (!existsSync(p)) throw new PadError(404, `no file ${rel}`);
  return {
    type: TYPES[extname(p).toLowerCase()] ?? 'application/octet-stream',
    body: readFileSync(p),
  };
}

export function registerPadRoutes(app: FastifyInstance, deps: PadRoutesDeps): void {
  const store = new PadStore(deps.padsDir);
  const links = createLinks(deps.linkSecret);
  /** A link's address is the same for a whole window of `ttlMs`, so a surface
   * that asks for a Pad again is given the address it already has open. */
  const windowEnd = (ttlMs: number): number => (Math.floor(Date.now() / ttlMs) + 2) * ttlMs;
  const linkBase = (
    pad: PadRecord,
    scope: LinkScope,
    expiresAt: number,
    resource: (id: string) => string = padResource,
  ): string =>
    `/api/padx/${pad.id}/${links.mint({ resource: resource(pad.id), scope, expiresAt, rev: pad.linkRev ?? 0 })}`;
  /** The editor: what a signed-in surface frames. */
  const editorBase = (pad: PadRecord): string => linkBase(pad, 'write', windowEnd(EDITOR_TTL_MS));
  /** The design alone: what the editor frames, and what the server draws from. */
  const designBase = (pad: PadRecord): string => linkBase(pad, 'read', windowEnd(EDITOR_TTL_MS));
  const sending = new Set<string>();
  const log = deps.logger;

  /**
   * Where a Pad's files are served on this machine, ending in `/`. Pictures and
   * thumbnails are drawn from here, so the renderer gets a design exactly as a
   * browser does: sandboxed, with its frame half.
   */
  function filesUrl(id: string): string {
    return `${localOrigin(app)}${designBase(store.mustGet(id))}/f/`;
  }

  // ---------------------------------------------------------------- core --

  function screensOf(id: string): Screen[] {
    try {
      return screensFor(store.filesDir(id));
    } catch (err) {
      if (err instanceof ScreensError) throw new PadError(400, err.message);
      throw err;
    }
  }

  function thumbUrlFor(pad: PadRecord, screenId: string): string | null {
    return existsSync(join(store.dir(pad.id), 'thumbs', `${screenId}.png`))
      ? `${linkBase(pad, 'read', windowEnd(EDITOR_TTL_MS), thumbsResource)}/thumb/${screenId}.png?r=${pad.thumbRev ?? 0}`
      : null;
  }

  function view(pad: PadRecord): PadView {
    let screens: Screen[] = [];
    let screensError: string | null = null;
    try {
      screens = existsSync(store.filesDir(pad.id)) ? screensFor(store.filesDir(pad.id)) : [];
    } catch (err) {
      if (!(err instanceof ScreensError)) throw err;
      screensError = err.message;
    }
    const pending = pad.changes.filter((c) => c.status === 'pending');
    return {
      id: pad.id,
      name: pad.name,
      app: pad.app,
      chatId: pad.chatId,
      device: pad.device,
      createdAt: pad.createdAt,
      updatedAt: pad.updatedAt,
      pending: pending.length,
      working: pad.batches.some((b) => b.status === 'sent'),
      screens: screens.map((s) => ({
        ...s,
        pending: pending.filter((c) => c.screen === s.id).length,
        thumbUrl: thumbUrlFor(pad, s.id),
      })),
      screensError,
      frameUrl: `${editorBase(pad)}/`,
      share:
        pad.share && pad.share.exp > Date.now()
          ? { mode: pad.share.mode, url: `${linkBase(pad, 'read', pad.share.exp)}/` }
          : null,
      thumbUrl: screens[0] ? thumbUrlFor(pad, screens[0].id) : null,
      thumbError: pad.thumbError ?? null,
    };
  }

  /** A Pad as its agent is told of it. The editor address only reads: what is posted through
   * the other one reaches the chat as the user's turn, so only an app a person drives has it. */
  const agentView = (pad: PadRecord): PadView => ({
    ...view(pad),
    frameUrl: `${linkBase(pad, 'read', windowEnd(EDITOR_TTL_MS))}/`,
  });
  const viewFor = (caller: AuthedCaller, pad: PadRecord): PadView =>
    isPerson(caller) ? view(pad) : agentView(pad);

  /** Replace (or add to) a Pad's files. `replace` removes what is not in `files`. */
  function writeFiles(id: string, files: FileInput[], replace: boolean): void {
    const root = store.filesDir(id);
    // Resolve every destination BEFORE touching the disk: a bad path halfway
    // through must not leave the Pad with its old files gone or half replaced.
    const dests = files.map((f) => {
      const dest = resolve(root, safeRel(f.path));
      if (!dest.startsWith(resolve(root) + sep))
        throw new PadError(400, `bad file path "${f.path}"`);
      return dest;
    });
    if (replace) {
      // Library copies and the screens a chat added by capture live beside the
      // agent's files: a replace by the agent must not take them away.
      for (const entry of existsSync(root) ? readdirSync(root) : []) {
        if (entry.startsWith('lib-') || entry.startsWith('cap-')) continue;
        rmSync(join(root, entry), { recursive: true, force: true });
      }
    }
    files.forEach((f, i) => {
      const dest = dests[i]!;
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.data);
    });
  }

  /**
   * Draw the card thumbnails in the background. Not awaited — a create must not
   * wait on a browser — but never silent: a failure is logged and recorded on
   * the Pad, where the Pads page shows it. However often a Pad waiting its turn
   * changes, it is drawn once, as it then is.
   */
  const thumbs = new DrawingQueue();
  app.addHook('onClose', () => thumbs.close());
  const awaitingThumbs = new Set<string>();
  function refreshThumbs(id: string): void {
    if (awaitingThumbs.has(id)) return;
    awaitingThumbs.add(id);
    void thumbs.add(async (open) => {
      awaitingThumbs.delete(id);
      try {
        const pad = store.mustGet(id);
        const screens = screensOf(id).slice(0, MAX_THUMBS);
        await renderThumbnails({
          open,
          device: pad.device,
          filesUrl: filesUrl(id),
          items: screens.map((s) => ({
            path: s.path,
            out: join(store.dir(id), 'thumbs', `${s.id}.png`),
          })),
        });
        const fresh = store.mustGet(id);
        delete fresh.thumbError;
        fresh.thumbRev = Date.now();
        store.save(fresh);
      } catch (err) {
        const message = (err as Error).message;
        log.error({ padId: id, err: message }, 'pads: thumbnails failed');
        try {
          const fresh = store.mustGet(id);
          fresh.thumbError = message;
          store.save(fresh);
        } catch {
          /* pad deleted meanwhile */
        }
      }
    });
  }

  /** Write captured single-file screens, listing them in pad.json after what is there. */
  function addCaptured(id: string, input: unknown): void {
    // The body is unchecked JSON: check every screen before writing any, so a
    // bad one is a 400 and leaves no half-added capture on disk.
    const ok = (s: unknown): s is { name: string; html: string; width?: unknown } => {
      const v = s as { name?: unknown; html?: unknown } | null;
      return (
        typeof v === 'object' &&
        v !== null &&
        typeof v.name === 'string' &&
        v.name.trim() !== '' &&
        typeof v.html === 'string' &&
        v.html.trim() !== ''
      );
    };
    if (!Array.isArray(input) || !input.every(ok)) {
      throw new PadError(400, 'each screen needs a name and html');
    }
    const root = store.filesDir(id);
    mkdirSync(root, { recursive: true });
    const manifestPath = join(root, 'pad.json');
    const entries = existingScreens(root, manifestPath);
    for (const s of input) {
      let n = slugify(s.name);
      let file = `cap-${n}.html`;
      for (let i = 2; existsSync(join(root, file)); i++) file = `cap-${n}-${i}.html`;
      n = file.slice(0, -5);
      // Two captures of "Chat" are two screens: the id, not the name, tells them apart.
      const used = new Set(entries.map((e) => e.id ?? slugify(e.name)));
      let sid = slugify(s.name);
      for (let i = 2; used.has(sid); i++) sid = `${slugify(s.name)}-${i}`;
      writeFileSync(join(root, file), withoutLinks(s.html));
      entries.push({
        id: sid,
        name: s.name.trim(),
        path: file,
        ...(typeof s.width === 'number' ? { width: s.width } : {}),
      });
    }
    writeFileSync(manifestPath, JSON.stringify({ screens: entries }, null, 2));
  }

  /** Copy a library screen (with its whole pad's files, so its assets resolve) into this Pad. */
  function addFromLibrary(id: string, picks: { padId: string; screenId: string }[]): void {
    const root = store.filesDir(id);
    mkdirSync(root, { recursive: true });
    const manifestPath = join(root, 'pad.json');
    const entries = existingScreens(root, manifestPath);
    const copied = new Set<string>();
    for (const pick of picks) {
      const src = store.get(pick.padId);
      if (!src) throw new PadError(404, `no pad "${pick.padId}" to take a screen from`);
      const screen = screensOf(pick.padId).find((s) => s.id === pick.screenId);
      if (!screen) throw new PadError(404, `pad "${pick.padId}" has no screen "${pick.screenId}"`);
      const prefix = `lib-${pick.padId}`;
      if (!copied.has(prefix)) {
        copyTree(store.filesDir(pick.padId), join(root, prefix));
        copied.add(prefix);
      }
      // Two library screens called "Chat" are two screens: the id tells them apart.
      const used = new Set(entries.map((e) => e.id ?? slugify(e.name)));
      let sid = slugify(screen.name);
      for (let i = 2; used.has(sid); i++) sid = `${slugify(screen.name)}-${i}`;
      entries.push({
        id: sid,
        name: screen.name,
        path: `${prefix}/${screen.path}`,
        ...(screen.width ? { width: screen.width } : {}),
      });
    }
    writeFileSync(manifestPath, JSON.stringify({ screens: entries }, null, 2));
  }

  function decodeFiles(list: { path: string; base64: string }[]): FileInput[] {
    return list.map((f) => ({ path: f.path, data: Buffer.from(f.base64, 'base64') }));
  }

  /**
   * A Pad filed under Patch itself must be built from a capture of the real
   * screen (the design kit's `real.css`) or carry a reference screenshot.
   * Without either it is a lookalike, so say so in the tool result. A flag,
   * not a refusal: the Pad is still made.
   */
  function referenceWarnings(app: string | null | undefined, files: FileInput[]): string[] {
    if (!app || !/^patch$/i.test(app.trim())) return [];
    const has = files.some((f) => {
      const p = f.path.toLowerCase();
      return (
        /(^|\/)real\.css$/.test(p) ||
        /(^|\/)reference[^/]*\.(png|jpe?g|webp)$/.test(p) ||
        /(^|\/)reference\/.+\.(png|jpe?g|webp)$/.test(p)
      );
    });
    return has
      ? []
      : [
          'No real-Patch reference in this design (no real.css captured from the real app, no reference/ screenshot). It is a lookalike: capture the real screen with design/_kit and compare against a real screenshot before showing it.',
        ];
  }

  async function deliver(pad: PadRecord, message: string, byAgent = false): Promise<void> {
    if (!(await deps.roster.get(pad.chatId))) {
      throw new PadError(502, `the chat this Pad belongs to (${pad.chatId}) no longer exists`);
    }
    const sent = deps.hostLink.send(BRIDGE_SURFACE_ID, {
      type: 'chat.input',
      chatId: pad.chatId,
      message,
      localId: deps.idGenerator(),
      source: { kind: 'pad', padId: pad.id, name: pad.name },
      ...(byAgent ? { origin: 'machine' as const } : {}),
    });
    // Not sent, so not marked sent: the changes stay pending for the next Send.
    if (!sent) {
      throw new PadError(503, `no host could take the message for chat ${pad.chatId}; not sent`);
    }
  }

  async function sendBatch(
    id: string,
    origin: string,
    by: 'user' | 'agent',
    {
      batchId,
      message,
      byAgent = false,
    }: { batchId?: string; message?: string; byAgent?: boolean } = {},
  ): Promise<Batch> {
    const already = batchId && store.mustGet(id).batches.find((b) => b.id === batchId);
    if (already) return already;
    if (sending.has(id)) throw new PadError(409, 'a send for this pad is already in progress');
    sending.add(id);
    try {
      const { pad, batch, pending } = store.openBatch(id, { batchId, message });
      // Screen by screen, in the pad's own order: the numbering the chat reads,
      // the pictures' numbers and the batch all use this one order.
      const screens = screensOf(id);
      const order = (c: { screen: string }): number => {
        const i = screens.findIndex((x) => x.id === c.screen);
        return i < 0 ? screens.length : i;
      };
      const ordered = [...pending].sort((a, b) => order(a) - order(b));
      let pictures;
      try {
        pictures = await renderChangePictures({
          changes: ordered,
          screens,
          filesUrl: filesUrl(id),
          outDir: store.picturesDir(id),
          prefix: batch.id,
        });
      } catch (err) {
        throw new PadError(
          500,
          `could not draw the pictures for this batch: ${(err as Error).message}`,
        );
      }
      batch.pictures = pictures
        .filter((p) => p.file)
        .map((p) => ({ name: basename(p.file as string), numbers: [p.n] }));
      const plan: PicturePlan[] = pictures.map((p) =>
        p.file
          ? {
              n: p.n,
              url: `${origin}${linkBase(pad, 'read', Date.now() + PICTURE_TTL_MS, picturesResource)}/pictures/${basename(p.file)}`,
            }
          : { n: p.n, problem: p.problem ?? 'none was drawn' },
      );
      await deliver(
        pad,
        batchMessage({ pad, by, byAgent, message, changes: ordered, screens, pictures: plan }),
        byAgent,
      );
      return store.commitBatch(id, batch);
    } finally {
      sending.delete(id);
    }
  }

  // --------------------------------------------------------------- guards --

  function fail(reply: FastifyReply, err: unknown): FastifyReply {
    if (err instanceof PadError) return reply.code(err.status).send({ error: err.message });
    log.error({ err: (err as Error).message, stack: (err as Error).stack }, 'pads: unhandled');
    return reply.code(500).send({ error: (err as Error).message });
  }

  const originOf = (req: FastifyRequest): string => {
    // The app on this machine asks by a door of its own, which closes with it (spec/10 § Local credentials).
    if (req.peer.here && app.server.address() instanceof Object) return localOrigin(app);
    const proto =
      (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ??
      req.protocol;
    return `${proto}://${req.headers.host}`;
  };

  // ------------------------------------------------- 1. Patch UI (bearer) --

  // Screens arrive as whole pages with their images inline, dozens in one request.
  const big = <R extends RouteGenericInterface>() => ({
    bodyLimit: PAD_BODY_LIMIT,
    onRequest: refuseUnsigned<R>(deps.registry),
  });

  app.get(
    '/api/pads',
    authed(deps.registry, async (_req, _reply, caller) => {
      return { pads: store.list().map((pad) => viewFor(caller, pad)) };
    }),
  );

  // What the New Pad form offers under "Based on": the real screens earlier
  // Pads captured, grouped by the app they were for.
  app.get(
    '/api/pads/library',
    authed(deps.registry, async () => {
      const apps = new Map<
        string,
        { padId: string; screenId: string; name: string; thumbUrl: string | null; device: Device }[]
      >();
      for (const pad of store.list()) {
        if (!pad.app) continue;
        const v = view(pad);
        for (const s of v.screens) {
          const list = apps.get(pad.app) ?? [];
          list.push({
            padId: pad.id,
            screenId: s.id,
            name: s.name,
            thumbUrl: s.thumbUrl,
            device: pad.device,
          });
          apps.set(pad.app, list);
        }
      }
      return { apps: [...apps].map(([app, screens]) => ({ app, screens })) };
    }),
  );

  app.post(
    '/api/pads',
    big<{ Body: Record<string, any> }>(),
    authed<{ Body: Record<string, any> }>(deps.registry, async (req, reply, caller) => {
      try {
        const b = req.body ?? {};
        if (!(await deps.roster.get(String(b['chatId'] ?? '')))) {
          throw new PadError(400, `chatId "${String(b['chatId'])}" is not a chat on this server`);
        }
        const device: Device = b['device'] === 'phone' ? 'phone' : 'desktop';
        // An id the device chose names the pad: the same request again is the pad already made, whatever came of the answer.
        const chosen = b['id'];
        if (chosen !== undefined) {
          if (!validId(chosen)) throw new PadError(400, 'id is not a valid pad id');
          const held = store.get(chosen);
          if (held) {
            if (
              held.name !== String(b['name'] ?? '').trim() ||
              held.chatId !== String(b['chatId'])
            ) {
              throw new PadError(409, `a different pad already has the id "${chosen}"`);
            }
            return viewFor(caller, held);
          }
        }
        const captured = Array.isArray(b['screens']) ? b['screens'] : [];
        const picks = Array.isArray(b['from']) ? b['from'] : [];
        const pad = store.create({
          name: String(b['name'] ?? ''),
          app: typeof b['app'] === 'string' && b['app'] ? b['app'] : null,
          chatId: String(b['chatId']),
          device,
          ...(chosen !== undefined ? { id: chosen } : {}),
        });
        try {
          if (captured.length === 0 && picks.length === 0) {
            // Blank: one empty screen to start designing on.
            addCaptured(pad.id, [{ name: 'Screen 1', html: BLANK_PAGE }]);
          }
          if (captured.length) addCaptured(pad.id, captured);
          if (picks.length) addFromLibrary(pad.id, picks);
          screensOf(pad.id);
        } catch (err) {
          store.remove(pad.id);
          throw err;
        }
        refreshThumbs(pad.id);
        return viewFor(caller, store.mustGet(pad.id));
      } catch (err) {
        return fail(reply, err);
      }
    }),
  );

  // Screens captured from the live app, added to a Pad that exists.
  app.post(
    '/api/pads/:id/screens',
    big<{ Params: { id: string }; Body: { screens?: { name: string; html: string }[] } }>(),
    authed<{ Params: { id: string }; Body: { screens?: { name: string; html: string }[] } }>(
      deps.registry,
      async (req, reply, caller) => {
        try {
          store.mustGet(req.params.id);
          addCaptured(req.params.id, req.body?.screens ?? []);
          screensOf(req.params.id);
          store.touchFiles(req.params.id);
          refreshThumbs(req.params.id);
          return viewFor(caller, store.mustGet(req.params.id));
        } catch (err) {
          return fail(reply, err);
        }
      },
    ),
  );

  app.get(
    '/api/pads/:id',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, caller) => {
      try {
        return viewFor(caller, store.mustGet(req.params.id));
      } catch (err) {
        return fail(reply, err);
      }
    }),
  );

  app.patch(
    '/api/pads/:id',
    authed<{
      Params: { id: string };
      Body: { name?: string; device?: Device; share?: string; rotate?: boolean };
    }>(deps.registry, async (req, reply, caller) => {
      try {
        const pad = store.mustGet(req.params.id);
        if (typeof req.body?.name === 'string' && req.body.name.trim())
          pad.name = req.body.name.trim();
        if (req.body?.device === 'desktop' || req.body?.device === 'phone')
          pad.device = req.body.device;
        const mode = req.body?.share;
        if (mode !== undefined) {
          if (mode !== 'private' && mode !== 'link' && mode !== 'public')
            throw new PadError(400, 'share must be private, link or public');
          const live = pad.share !== undefined && pad.share.exp > Date.now();
          // Only me, or asking for a new link, ends every link to this Pad.
          if (mode === 'private' || req.body?.rotate === true) {
            pad.linkRev = (pad.linkRev ?? 0) + 1;
            delete pad.share;
          }
          if (mode !== 'private') {
            pad.share =
              pad.share && live ? { ...pad.share, mode } : { mode, exp: Date.now() + SHARE_TTL_MS };
          }
        }
        store.save(pad);
        return viewFor(caller, pad);
      } catch (err) {
        return fail(reply, err);
      }
    }),
  );

  // Send is the one Pad write that becomes a chat turn, so it takes the
  // surface's credential: the editor asks the surface that frames it.
  app.post(
    '/api/pads/:id/send',
    authed<{ Params: { id: string }; Body?: { id?: unknown; message?: unknown } }>(
      deps.registry,
      async (req, reply) => {
        try {
          return await sendBatch(req.params.id, originOf(req), 'user', {
            batchId: deviceId(req.body?.id),
            message: typedMessage(req.body?.message),
            byAgent: isAgents(req.caller),
          });
        } catch (err) {
          return fail(reply, err);
        }
      },
    ),
  );

  app.delete(
    '/api/pads/:id',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      try {
        store.remove(req.params.id);
        return reply.code(204).send();
      } catch (err) {
        return fail(reply, err);
      }
    }),
  );

  // ---------------------------------- 2. editor + files (signed, iframe) --

  /** What a link must be to reach a route: its resource, and the least scope. */
  type Needs = readonly [resource: (id: string) => string, scope: LinkScope][];
  const READ: Needs = [[padResource, 'read']];
  const WRITE: Needs = [[padResource, 'write']];

  const refuse = (req: FastifyRequest, reply: FastifyReply, refused: LinkRefusal): FastifyReply => {
    if (!wantsHtml(req.headers.accept)) {
      return reply
        .code(401)
        .send({ error: refused === 'invalid' ? 'unauthenticated' : `link_${refused}` });
    }
    const text =
      refused === 'invalid'
        ? 'This Pad link does not work. Open the Pad in Patch.'
        : LINK_REFUSAL_TEXT[refused];
    return reply
      .code(401)
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
      .header('cache-control', 'no-store')
      .send(REFUSED_PAGE.replace('{text}', text));
  };

  const withPad =
    (
      needs: Needs,
      handler: (req: any, reply: FastifyReply, pad: PadRecord, scope: LinkScope) => unknown,
    ) =>
    async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      const { id, link } = req.params as { id: string; link: string };
      const pad = store.get(id);
      if (!pad) return refuse(req, reply, 'invalid');
      let refused: LinkRefusal = 'invalid';
      let scope: LinkScope | null = null;
      for (const [resource, least] of needs) {
        const verdict = links.check(link, resource(id), pad.linkRev ?? 0, Date.now());
        if ('refused' in verdict) {
          if (verdict.refused !== 'invalid') refused = verdict.refused;
        } else if (least === 'write' && verdict.scope !== 'write') {
          return reply.code(403).send({ error: 'link_read_only' });
        } else {
          scope = verdict.scope;
          break;
        }
      }
      if (scope === null) return refuse(req, reply, refused);
      // The design can post to an address without reading the answer. A browser
      // names the page a write comes from: only the editor's own may write.
      if (req.method !== 'GET' && req.method !== 'HEAD' && !fromOwnPage(req)) {
        return reply.code(403).send({ error: 'writes come from the editor only' });
      }
      try {
        return await handler(req, reply, pad, scope);
      } catch (err) {
        return fail(reply, err);
      }
    };

  const PFX = '/api/padx/:id/:link';

  // One worker for every Pad: its scope is /api/padx/, and it keeps a cache per Pad.
  app.get('/api/padx/sw.js', async (_req, reply) => sendEditorAsset(reply, 'sw.js'));
  app.get(PFX, async (req, reply) => reply.redirect(`${req.url.split('?')[0]}/`, 301));
  // A link that may write opens the editor; one that may only read, the view.
  app.get(
    `${PFX}/`,
    withPad(READ, (_req, reply, _pad, scope) => {
      if (scope === 'write') return sendEditorAsset(reply, 'editor.html');
      // The worker keeps the editor for offline use, and this is not it.
      return sendEditorAsset(reply.header('pad-view', 'shared'), 'shared.html');
    }),
  );
  for (const asset of [
    'editor.js',
    'editor.css',
    'marks.css',
    'queue.js',
    'dictation.js',
    'message-bar.js',
    'pad-view.js',
    'frame-link.js',
    'shared.js',
    'icon.svg',
  ] as const) {
    app.get(
      `${PFX}/${asset}`,
      withPad(READ, (_req, reply) => sendEditorAsset(reply, asset)),
    );
  }
  app.get(
    `${PFX}/f/*`,
    withPad(READ, (req, reply, pad) =>
      // Fastify has already percent-decoded the wildcard: decoding again turns
      // a real `%` in a file name into a 500.
      sendPadFile(reply, store.filesDir(pad.id), req.params['*']),
    ),
  );
  app.get(
    `${PFX}/pictures/:name`,
    withPad([...WRITE, [picturesResource, 'read']], (req, reply, pad) => {
      if (!/^[a-z0-9-]+\.png$/i.test(req.params.name)) throw new PadError(404, 'no such picture');
      return sendPadFile(reply, store.picturesDir(pad.id), req.params.name);
    }),
  );
  app.get(
    `${PFX}/thumb/:name`,
    withPad([...WRITE, [thumbsResource, 'read']], (req, reply, pad) => {
      if (!/^[a-z0-9-]+\.png$/i.test(req.params.name)) throw new PadError(404, 'no such thumbnail');
      return sendPadFile(reply, join(store.dir(pad.id), 'thumbs'), req.params.name);
    }),
  );

  // `/api/shared/<token>/`: the address of a share that has a token.
  for (const address of ['/api/shared/:key', '/api/shared/:key/']) {
    app.get(address, async (req, reply) => {
      const pad = store.findShared((req.params as { key: string }).key);
      if (!pad?.share) return refuse(req, reply, 'invalid');
      return reply.redirect(`${linkBase(pad, 'read', pad.share.exp)}/`, 302);
    });
  }

  // The editor's own API.
  app.get(
    `${PFX}/api`,
    withPad(READ, (_req, reply, pad, scope) => {
      // A link that only reads sees the design, never changes, notes or batches.
      if (scope === 'read') {
        reply.header('pad-view', 'shared');
        return { name: pad.name, device: pad.device, screens: screensOf(pad.id) };
      }
      // The worker replaces its copy of the Pad's state when this changes.
      reply.header('pad-rev', String(pad.filesRev));
      return {
        files: `${designBase(pad)}/f/`,
        design: {
          id: pad.id,
          name: pad.name,
          working: pad.batches.some((b) => b.status === 'sent'),
        },
        rev: pad.filesRev,
        screens: screensOf(pad.id),
        changes: pad.changes,
        batches: pad.batches,
        device: pad.device,
      };
    }),
  );
  // An editor page loaded before Send took the surface's credential still posts
  // by its link; it shows this as why nothing was sent.
  app.post(
    `${PFX}/api/send`,
    withPad(WRITE, (_req, reply) => reply.code(409).send({ error: 'Update Patch to send' })),
  );

  app.post(
    `${PFX}/api/changes`,
    withPad(WRITE, (req, _reply, pad) => {
      const body = (req.body ?? {}) as { screen?: string };
      if (!screensOf(pad.id).some((x) => x.id === body.screen)) {
        throw new PadError(400, `"${String(body.screen)}" is not one of this pad's screens`);
      }
      return store.addChange(pad.id, body);
    }),
  );
  app.patch(
    `${PFX}/api/changes/:change`,
    withPad(WRITE, (req, _reply, pad) =>
      store.updateChange(pad.id, req.params.change, (req.body ?? {}) as Record<string, unknown>),
    ),
  );
  app.delete(
    `${PFX}/api/changes/:change`,
    withPad(WRITE, (req, _reply, pad) => {
      store.removeChange(pad.id, req.params.change);
      return { ok: true };
    }),
  );
  // A blank screen added from the editor itself, named after its place in the list.
  app.post(
    `${PFX}/api/screens`,
    withPad(WRITE, (_req, _reply, pad) => {
      const before = screensOf(pad.id);
      let n = before.length + 1;
      const used = new Set(before.map((x) => x.name));
      while (used.has(`Screen ${n}`)) n++;
      const name = `Screen ${n}`;
      addCaptured(pad.id, [
        { name, html: BLANK_PAGE.replace('<title>Screen 1</title>', `<title>${name}</title>`) },
      ]);
      const screens = screensOf(pad.id);
      store.touchFiles(pad.id);
      refreshThumbs(pad.id);
      return { screen: screens[screens.length - 1], screens };
    }),
  );
  // ------------------------------------------------ 3. agent tools (link) --

  deps.hostLink.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (event.type !== 'patch.pad.request') return;
    const reply = (
      ok: boolean,
      result?: unknown,
      error?: { code: 'invalid_input' | 'not_found' | 'internal'; message: string },
    ): void => {
      const out: WireEvent = ok
        ? { type: 'patch.pad.response', requestId: event.requestId, ok: true, result }
        : {
            type: 'patch.pad.response',
            requestId: event.requestId,
            ok: false,
            error: error ?? { code: 'internal', message: 'unknown' },
          };
      if (fromHostId === null) {
        log.error(
          { requestId: event.requestId },
          'pads bridge: request with no originating host; cannot reply',
        );
        return;
      }
      deps.hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, out);
    };
    const parsed = PatchPadRequestEvent.safeParse(event);
    if (!parsed.success)
      return reply(false, undefined, { code: 'invalid_input', message: parsed.error.message });
    handleAgentOp(parsed.data).then(
      (result) => reply(true, result),
      (err: unknown) => {
        if (err instanceof PadError) {
          reply(false, undefined, {
            code: err.status === 404 ? 'not_found' : 'invalid_input',
            message: err.message,
          });
        } else {
          log.error(
            { err: (err as Error).message, stack: (err as Error).stack },
            'pads bridge: failed',
          );
          reply(false, undefined, { code: 'internal', message: (err as Error).message });
        }
      },
    );
  });

  function owned(padId: string | undefined, chatId: string): PadRecord {
    if (!padId) throw new PadError(400, 'padId is required');
    const pad = store.get(padId);
    if (!pad) {
      throw new PadError(
        404,
        `no pad "${padId}" — create one first with patch_pad_create({ dir, name }), which returns its id`,
      );
    }
    if (pad.chatId !== chatId) {
      throw new PadError(
        400,
        `pad "${padId}" belongs to another chat; only its chat can change it`,
      );
    }
    return pad;
  }

  /** The newest screen captured for this chat or one in its lineage. */
  async function captureFor(chatId: string, surface?: 'web' | 'phone') {
    const own = await deps.roster.get(chatId);
    for (const meta of deps.captures.list()) {
      if (surface !== undefined && meta.surface !== surface) continue;
      const row = meta.chatId === undefined ? undefined : await deps.roster.get(meta.chatId);
      if (own && row && inLineage(lineageOf(own), lineageOf(row))) return deps.captures.read(meta);
    }
    throw new PadError(
      404,
      `no ${surface ? `${surface} ` : ''}capture for this chat yet: ask the user to open this chat, run "Capture this screen" in Patch (web: ⌘⇧K; phone: shake it) and try again`,
    );
  }

  async function handleAgentOp(req: PatchPadRequestEvent): Promise<unknown> {
    switch (req.op) {
      case 'create': {
        if (!req.name) throw new PadError(400, 'name is required');
        if (!req.files?.length) throw new PadError(400, 'files are required');
        const pad = store.create({
          name: req.name,
          app: req.app ?? null,
          chatId: req.chatId,
          device: req.device ?? 'desktop',
        });
        const input = decodeFiles(req.files);
        try {
          writeFiles(pad.id, input, true);
          screensOf(pad.id);
        } catch (err) {
          store.remove(pad.id);
          throw err;
        }
        refreshThumbs(pad.id);
        const warnings = referenceWarnings(pad.app, input);
        return warnings.length
          ? { ...agentView(store.mustGet(pad.id)), warnings }
          : agentView(store.mustGet(pad.id));
      }
      case 'update': {
        const pad = owned(req.padId, req.chatId);
        if (!req.files?.length) throw new PadError(400, 'files are required');
        // A Pad left invalid by an earlier update must still accept the update
        // that repairs it, so a manifest that does not validate counts as no
        // screens yet rather than failing here.
        let before: Set<string>;
        try {
          before = new Set(screensOf(pad.id).map((s) => s.id));
        } catch (err) {
          if (!(err instanceof PadError)) throw err;
          before = new Set();
        }
        // The replace deletes the old files first, so an update that does not
        // validate (e.g. pad.json names a screen file that was not sent) must
        // put them back, or every later update fails on the broken manifest.
        const root = store.filesDir(pad.id);
        const backup = mkdtempSync(join(tmpdir(), 'pad-backup-'));
        cpSync(root, backup, { recursive: true });
        let after: Screen[];
        try {
          writeFiles(pad.id, decodeFiles(req.files), true);
          after = screensOf(pad.id);
        } catch (err) {
          rmSync(root, { recursive: true, force: true });
          cpSync(backup, root, { recursive: true });
          throw err;
        } finally {
          rmSync(backup, { recursive: true, force: true });
        }
        store.touchFiles(pad.id);
        refreshThumbs(pad.id);
        return {
          ...agentView(store.mustGet(pad.id)),
          addedScreens: after.filter((s) => !before.has(s.id)).map((s) => s.name),
        };
      }
      case 'reply': {
        const pad = owned(req.padId, req.chatId);
        if (!req.text) throw new PadError(400, 'text is required');
        store.reply(pad.id, req.text);
        return agentView(store.mustGet(pad.id));
      }
      case 'list':
        return {
          pads: store
            .list()
            .filter((p) => p.chatId === req.chatId)
            .map(agentView),
        };
      case 'collect':
        return collect(owned(req.padId, req.chatId));
      case 'capture':
        return captureFor(req.chatId, req.surface);
    }
  }

  /**
   * The agent takes the batch the editor's Send button would make. It arrives
   * as a [Pad] message that says the user did not send it. Nothing pending sends
   * nothing and says so. A batch already waiting on a reply is left as it is;
   * the new one queues behind it, as a second Send from the editor would.
   */
  async function collect(pad: PadRecord): Promise<unknown> {
    const pending = pad.changes.filter((c) => c.status === 'pending').length;
    if (pending === 0) {
      return {
        ...agentView(pad),
        collected: 0,
        message: `no pending changes on "${pad.name}" — nothing was sent`,
      };
    }
    const origin = deps.publicUrl().replace(/\/+$/, '');
    if (!origin) {
      throw new PadError(
        409,
        'this server has no public URL configured (PATCH_PUBLIC_URL), so the pictures in the [Pad] message would have no address — set it, or have the user press Send in the Pad',
      );
    }
    const unanswered = pad.batches.filter((b) => b.status === 'sent').length;
    const batch = await sendBatch(pad.id, origin, 'agent');
    const n = batch.changeIds.length;
    const lines = [
      `sent ${count(n, 'change')} on "${pad.name}" to this chat as a [Pad] message with a picture of each; it arrives as your next message. Act on it, then patch_pad_update and patch_pad_reply.`,
    ];
    if (unanswered > 0) {
      lines.push(
        `${unanswered} earlier batch${unanswered === 1 ? ' was' : 'es were'} already waiting on a reply; patch_pad_reply answers the oldest first, so reply once per batch.`,
      );
    }
    return {
      ...agentView(store.mustGet(pad.id)),
      collected: n,
      batchId: batch.id,
      message: lines.join(' '),
    };
  }
}

const BLANK_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Screen 1</title></head><body style="margin:0;min-height:100vh;font:16px system-ui,sans-serif"></body></html>';

/** The screens a Pad already lists: its manifest, else its top-level html files, else none yet. */
function existingScreens(
  root: string,
  manifestPath: string,
): { id?: string; name: string; path: string; width?: number }[] {
  if (existsSync(manifestPath)) {
    return (
      JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        screens: { id?: string; name: string; path: string }[];
      }
    ).screens;
  }
  const hasHtml = readdirSync(root).some((f) => f.toLowerCase().endsWith('.html'));
  return hasHtml
    ? screensFor(root).map(({ id, name, path, width }) => ({
        id,
        name,
        path,
        ...(width ? { width } : {}),
      }))
    : [];
}

function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const src = join(from, e.name);
    if (e.isDirectory()) copyTree(src, join(to, e.name));
    else copyFileSync(src, join(to, e.name));
  }
}
