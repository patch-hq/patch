// The loopback listener the desktop window loads Patch from (spec/05 § Desktop
// web bundle). `/app/*` is the app's own screens, read from disk; everything
// else (`/api`, `/ws`, `/device`, `/audio`, …) is carried to the server the app
// is connected to, WebSockets included. The page cannot tell: it still reads
// and writes its own origin. It never fetches screen code from the server.
//
// A request the server cannot answer is not turned into an error page: the
// connection is dropped, which a browser reports as a network failure, the same
// as a server that is down. That is what lets the app open on its cached data
// and say the server is unreachable.

import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import type { BundleStore } from './store';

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

export interface WebServer {
  /** `http://127.0.0.1:<port>` */
  origin: string;
  close(): Promise<void>;
}

export interface WebServerOptions {
  store: BundleStore;
  /** The Patch server this app is connected to, e.g. `https://patch.example.com`. */
  upstream: string;
  port: number;
  log?: (message: string) => void;
}

/** Hop-by-hop headers belong to one connection and are not forwarded. */
const HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function fileInside(root: string, rel: string): string | null {
  const base = resolve(root);
  const full = resolve(base, rel);
  if (!full.startsWith(base + sep) && full !== base) return null;
  return existsSync(full) && statSync(full).isFile() ? full : null;
}

function sendFile(res: import('node:http').ServerResponse, file: string, rel: string): void {
  const hashed = rel.startsWith('assets/');
  res.writeHead(200, {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': statSync(file).size,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-store',
  });
  createReadStream(file).pipe(res);
}

function text(res: import('node:http').ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export async function startWebServer(opts: WebServerOptions): Promise<WebServer> {
  const upstream = new URL(opts.upstream);
  const secure = upstream.protocol === 'https:';
  const log = opts.log ?? ((m) => console.error(`[web-bundle] ${m}`));

  const serveApp = (req: IncomingMessage, res: import('node:http').ServerResponse): void => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    const rel = path.replace(/^\/app\/?/, '');
    try {
      const dirs = opts.store.assetDirs();
      const running = dirs[0]!;
      // Content-hashed chunks come from any version held, so a window still on
      // an older version never meets a chunk that has gone.
      const roots = rel.startsWith('assets/') ? dirs : [running];
      for (const root of roots) {
        const file = rel === '' ? null : fileInside(root, rel);
        if (file) return sendFile(res, file, rel);
      }
      if (rel.startsWith('assets/') || rel.startsWith('models/')) {
        return text(res, 404, `patch: ${rel} is not part of the screens this app carries\n`);
      }
      const index = fileInside(running, 'index.html');
      if (!index) {
        throw new Error(`index.html is missing from ${running}`);
      }
      res.writeHead(200, { 'content-type': TYPES['.html']!, 'cache-control': 'no-store' });
      res.end(readFileSync(index));
    } catch (err) {
      // A real fault: the app's own files are gone. Said plainly, never worked around.
      log(`cannot serve ${path}: ${(err as Error).message}`);
      text(res, 500, `Patch's own screens are missing from this app: ${(err as Error).message}\n`);
    }
  };

  const forwardHeaders = (req: IncomingMessage): Record<string, string | string[]> => {
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || HOP.has(k)) continue;
      headers[k] = v;
    }
    headers['host'] = upstream.host;
    if (headers['origin']) headers['origin'] = upstream.origin;
    delete headers['referer'];
    return headers;
  };

  const proxy = (req: IncomingMessage, res: import('node:http').ServerResponse): void => {
    const send = secure ? httpsRequest : httpRequest;
    const out = send(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || (secure ? 443 : 80),
        method: req.method,
        path: req.url,
        headers: forwardHeaders(req),
      },
      (back) => {
        const headers: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(back.headers)) {
          if (v !== undefined && !HOP.has(k)) headers[k] = v;
        }
        res.writeHead(back.statusCode ?? 502, headers);
        back.pipe(res);
        back.on('error', () => res.destroy());
      },
    );
    out.on('error', (err) => {
      log(`server unreachable for ${req.method} ${req.url}: ${err.message}`);
      res.destroy();
    });
    res.on('close', () => out.destroy());
    req.pipe(out);
  };

  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/') {
      res.writeHead(302, { location: '/app/' });
      res.end();
    } else if (path === '/app' || path.startsWith('/app/')) {
      serveApp(req, res);
    } else {
      proxy(req, res);
    }
  });

  // WebSockets are carried byte for byte, so close codes and extensions arrive as the server sent them.
  server.on('upgrade', (req: IncomingMessage, client: Socket, head: Buffer) => {
    const port = Number(upstream.port) || (secure ? 443 : 80);
    const onUpstream = (): void => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const value = k === 'host' ? upstream.host : k === 'origin' ? upstream.origin : v;
        for (const one of Array.isArray(value) ? value : [value]) lines.push(`${k}: ${one}`);
      }
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) up.write(head);
      up.pipe(client);
      client.pipe(up);
    };
    const up: Socket = secure
      ? tlsConnect({ host: upstream.hostname, port, servername: upstream.hostname }, onUpstream)
      : netConnect({ host: upstream.hostname, port }, onUpstream);
    const drop = (err?: Error): void => {
      if (err) log(`server unreachable for websocket ${req.url}: ${err.message}`);
      up.destroy();
      client.destroy();
    };
    up.on('error', drop);
    client.on('error', drop);
    up.on('close', () => client.destroy());
    client.on('close', () => up.destroy());
  });

  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(opts.port, '127.0.0.1', () => {
      server.off('error', fail);
      ok();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : opts.port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

/**
 * Start on the port this app used last time, so the page keeps one origin and
 * its stored data. A port someone else holds is said, loudly, and a new one is
 * chosen and remembered: the app opening with a fresh origin beats not opening.
 */
export async function startWebServerRemembered(
  portFile: string,
  opts: Omit<WebServerOptions, 'port'>,
): Promise<WebServer> {
  const log = opts.log ?? ((m) => console.error(`[web-bundle] ${m}`));
  let saved = 0;
  try {
    saved = Number(JSON.parse(readFileSync(portFile, 'utf8')).port) || 0;
  } catch {
    // First run: nothing remembered yet.
  }
  let server: WebServer;
  try {
    server = await startWebServer({ ...opts, port: saved });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || saved === 0) throw err;
    log(
      `port ${saved} is held by something else; choosing another, so stored page data starts afresh`,
    );
    server = await startWebServer({ ...opts, port: 0 });
  }
  const port = Number(new URL(server.origin).port);
  if (port !== saved) {
    mkdirSync(dirname(portFile), { recursive: true });
    writeFileSync(portFile, JSON.stringify({ port }));
  }
  return server;
}
