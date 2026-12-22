import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import helmetPlugin from '@fastify/helmet';
import staticPlugin from '@fastify/static';
import { APP_CSP } from '@patch/wire/app-csp';
import { SILERO_VAD_MODEL } from '@patch/wire/silero-vad';
import { SMART_TURN_MODEL } from '@patch/wire/smart-turn';
import type { BuildOptions } from '../app.js';

/**
 * The display page's own Content-Security-Policy. Pages an agent puts on a
 * screen run in a sandboxed frame (its own opaque origin, so it cannot reach
 * the display's token) that inherits this policy, so unlike the app it lets a
 * page run its own scripts and show images and fetch data from anywhere on https.
 * A page can also be a web app, framed at its own address.
 */
export const SCREEN_PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data: blob:',
  'media-src * data: blob:',
  'font-src * data:',
  "connect-src 'self' ws: wss: https:",
  "frame-src 'self' https:",
  "base-uri 'self'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

/**
 * The web folders of the other releases an install keeps (`versions/<release>/web`,
 * the running one and the two before it: spec/11 § Server installation). Empty for a
 * web folder that is not part of such a layout (a checkout, a container).
 */
export function retainedWebRoots(root: string): string[] {
  const rootAbs = resolvePath(root);

  const versions = dirname(dirname(rootAbs));
  if (basename(rootAbs) !== 'web' || basename(versions) !== 'versions') return [];
  const others = readdirSync(versions, { withFileTypes: true })
    .filter((e) => e.isDirectory() && join(versions, e.name, 'web') !== rootAbs)
    .map((e) => join(versions, e.name, 'web'));
  return others.filter((dir) => existsSync(join(dir, 'assets')));
}

export interface WebArea {
  /** The mounted SPA's directory; null when this server serves none. */
  root: string | null;
  /** The served bundle's hash, read from disk at the moment it is asked for. */
  bundleVersion(): string | undefined;
}

/**
 * The SPA under /app, and the bundle hash surfaces compare on `auth.ok` to
 * live-reload after a deploy. `deploy/web-dist` is a live bind-mount that
 * `pnpm ship web` rsyncs a new build into under a running server, so nothing
 * here is cached at boot: a cached shell would point surfaces at the previous
 * build's bundle, which the new dist no longer contains.
 */
export async function buildWebArea(app: FastifyInstance, opts: BuildOptions): Promise<WebArea> {
  app.get('/', async (_req, reply) => reply.code(302).header('location', '/app/').send());

  const here = dirname(fileURLToPath(import.meta.url));
  // A configured SPA that is not there is a broken install, never "no SPA": the
  // /app routes would silently not exist and every surface would get a JSON
  // "route not found" while /api/healthz reported ok.
  const configuredWeb = process.env.PATCH_WEB_DIST;
  if (configuredWeb && !existsSync(join(configuredWeb, 'index.html'))) {
    throw new Error(
      `PATCH_WEB_DIST=${configuredWeb} has no index.html — refusing to start without the SPA`,
    );
  }
  const root =
    [
      opts.webDistDir,
      configuredWeb,
      join(here, '..', '..', '..', 'web', 'dist'),
      join(here, '..', '..', '..', '..', 'web', 'dist'),
      '/app/web/dist',
    ].find((p): p is string => Boolean(p) && existsSync(p as string)) ?? null;
  if (root === null) return { root, bundleVersion: () => undefined };

  const rootAbs = resolvePath(root);

  // The speech models again under /api, which every entrance to the server
  // forwards: one with no web UI answers /app/* itself, and the phone's direct
  // call fetches them through whichever address it is paired with.
  const modelFiles = new Set([SILERO_VAD_MODEL, SMART_TURN_MODEL].map((m) => basename(m.apiPath)));
  app.get<{ Params: { name: string } }>(
    '/api/models/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const file = join(rootAbs, 'models', req.params.name);
      if (!modelFiles.has(req.params.name) || !existsSync(file)) {
        return reply.code(404).send({ error: 'no such model' });
      }
      return reply
        .header('content-type', 'application/octet-stream')
        .header('content-length', String(statSync(file).size))
        .header('cache-control', 'public, max-age=31536000, immutable')
        .send(createReadStream(file));
    },
  );
  const readIndexHtml = (): string => readFileSync(join(root, 'index.html'), 'utf8');
  const bundleVersion = (): string | undefined =>
    /assets\/index-[A-Za-z0-9_-]+\.js/.exec(readIndexHtml())?.[0];
  readIndexHtml();

  // Helmet on /api/* would CSP-block legitimate JSON tooling, so it is scoped to /app/*.
  await app.register(async (scope) => {
    await scope.register(helmetPlugin, {
      contentSecurityPolicy: { useDefaults: false, directives: APP_CSP },
      xContentTypeOptions: true,
      // Pads photograph a screen by loading it in an off-screen frame of the app itself.
      frameguard: { action: 'sameorigin' },
      referrerPolicy: { policy: 'no-referrer' },
      // COEP would break the Monaco editor.
      crossOriginEmbedderPolicy: false,
    });
    await scope.register(staticPlugin, {
      root,
      prefix: '/app/',
      // The wildcard handler below serves, through `sendFile`, files that appeared after boot.
      decorateReply: true,
      wildcard: false,
      // A new deploy must land on an ordinary reload: content-hashed assets
      // are immutable (a rebuild renames them) and index.html is never cached.
      cacheControl: false,
      setHeaders: (res, servedPath) => {
        if (servedPath.endsWith('.html')) {
          res.setHeader('cache-control', 'no-store');
          if (servedPath.endsWith('screen.html')) {
            res.setHeader('content-security-policy', SCREEN_PAGE_CSP);
          }
        } else if (servedPath.includes('/assets/')) {
          res.setHeader('cache-control', 'public, max-age=31536000, immutable');
        }
      },
    });
    scope.get('/app', async (_req, reply) =>
      reply
        .code(200)
        .header('cache-control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(readIndexHtml()),
    );
    scope.get('/app/*', async (req, reply) => {
      /* v8 ignore next */
      const url = req.url.split('?')[0] ?? '';
      const rel = decodeURIComponent(url.replace(/^\/app\//, ''));
      // `wildcard: false` registered one route per file present at boot; files
      // an rsync added since reach this handler, so resolve against disk per request.
      const candidate = resolvePath(rootAbs, rel);
      const insideRoot = candidate === rootAbs || candidate.startsWith(rootAbs + sep);
      if (rel && insideRoot && existsSync(candidate) && statSync(candidate).isFile()) {
        return reply.sendFile(rel);
      }
      // A page opened before a deploy still asks for the chunks of the release it
      // booted from. Their names carry a content hash, so an older release the
      // install still keeps can answer without ever shadowing the current one.
      if (rel.startsWith('assets/')) {
        for (const older of retainedWebRoots(rootAbs)) {
          const file = resolvePath(older, rel);
          if (file.startsWith(older + sep) && existsSync(file) && statSync(file).isFile()) {
            return reply
              .header('cache-control', 'public, max-age=31536000, immutable')
              .sendFile(rel, older);
          }
        }
      }
      // A build asset that is not on disk is a broken or half-finished deploy,
      // never a client route: serving the shell would answer a <script> request
      // with 200 text/html and render a blank window while prod looks healthy.
      if (rel.startsWith('assets/') || rel.startsWith('models/')) {
        return reply
          .code(404)
          .header('cache-control', 'no-store')
          .type('text/plain; charset=utf-8')
          .send(`patch: ${rel} is not present in the deployed build\n`);
      }
      return reply
        .code(200)
        .header('cache-control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(readIndexHtml());
    });
  });
  return { root, bundleVersion };
}
