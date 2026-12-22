// The window's own address (spec/05 § Desktop web bundle). The app carries its
// screens and the window loads them straight from disk under `patch://app/`, a
// scheme the app itself serves. Nothing listens on a port, so the page's origin
// is one fixed string that no build, port or network can change, and the
// storage the browser keeps for an origin (the sign-in, the device key) stays
// with the app for good. The page talks to the Patch server itself.

import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { BundleStore } from './store';

export const APP_SCHEME = 'patch';
export const APP_ORIGIN = `${APP_SCHEME}://app`;
export const CARRY_PATH = '/carry';
/** The page the main window opens; the screens are built to live under `/app/`. */
export const APP_URL = `${APP_ORIGIN}/app/`;

/**
 * The origin of a URL, the way Chromium reads it. Node's `URL.origin` is the
 * string "null" for every scheme it does not know, which would make every
 * `patch://` page look like every other opaque origin.
 */
export function originOf(url: string): string {
  const u = new URL(url);
  return u.protocol === `${APP_SCHEME}:` ? `${u.protocol}//${u.host}` : u.origin;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function fileInside(root: string, rel: string): string | null {
  const base = resolve(root);
  const full = resolve(base, rel);
  if (!full.startsWith(base + sep) && full !== base) return null;
  return existsSync(full) && statSync(full).isFile() ? full : null;
}

function fileResponse(file: string, rel: string): Response {
  const hashed = rel.startsWith('assets/');
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    status: 200,
    headers: {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(statSync(file).size),
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-store',
    },
  });
}

function textResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * The answer to one `patch://app/...` request: a file of the running screens,
 * the shell page for any route the page handles itself, or a plain error. A
 * missing screens folder is said, never worked around. Every answer carries
 * `policy`, the app's Content-Security-Policy (a page and a worker each run
 * under the one sent with them).
 */
export function answerAppRequest(
  store: BundleStore,
  url: string,
  policy: string,
  log: (message: string) => void = (m) => console.error(`[web-bundle] ${m}`),
): Response {
  const response = answer(store, url, log);
  response.headers.set('content-security-policy', policy);
  return response;
}

function answer(store: BundleStore, url: string, log: (message: string) => void): Response {
  const parsed = new URL(url);
  if (parsed.host !== 'app') return textResponse(404, `patch: no such place: ${parsed.host}\n`);
  const path = decodeURIComponent(parsed.pathname);
  if (path === '/') return new Response(null, { status: 302, headers: { location: APP_URL } });
  // An empty page of this origin, which the sign-in carry (origin-carry-electron.ts) writes into.
  if (path === CARRY_PATH) {
    return new Response('<!doctype html><meta charset="utf-8"><title>patch</title>', {
      headers: { 'content-type': TYPES['.html']!, 'cache-control': 'no-store' },
    });
  }
  if (path !== '/app' && !path.startsWith('/app/')) {
    return textResponse(404, `patch: ${path} is not part of the screens this app carries\n`);
  }
  const rel = path.replace(/^\/app\/?/, '');
  try {
    const dirs = store.assetDirs();
    const running = dirs[0]!;
    // Content-hashed chunks come from any version held, so a window still on
    // an older version never meets a chunk that has gone.
    const roots = rel.startsWith('assets/') ? dirs : [running];
    for (const root of roots) {
      const file = rel === '' ? null : fileInside(root, rel);
      if (file) return fileResponse(file, rel);
    }
    if (rel.startsWith('assets/') || rel.startsWith('models/')) {
      return textResponse(404, `patch: ${rel} is not part of the screens this app carries\n`);
    }
    const index = fileInside(running, 'index.html');
    if (!index) throw new Error(`index.html is missing from ${running}`);
    return new Response(readFileSync(index), {
      status: 200,
      headers: { 'content-type': TYPES['.html']!, 'cache-control': 'no-store' },
    });
  } catch (err) {
    log(`cannot serve ${path}: ${(err as Error).message}`);
    return textResponse(
      500,
      `Patch's own screens are missing from this app: ${(err as Error).message}\n`,
    );
  }
}
