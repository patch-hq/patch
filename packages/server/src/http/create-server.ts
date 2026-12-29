import Fastify, { type FastifyInstance } from 'fastify';
import websocketPlugin from '@fastify/websocket';
import multipartPlugin from '@fastify/multipart';
import { CLOSE_SERVER_RESTARTING, restartingReason } from '@patch/wire';
import { createLogging, type Logging } from '../logging.js';
import { registerDesktopAppCors } from './app-cors.js';
import { registerErrorEnvelope } from './error-handler.js';
import { registerPagePolicy } from './page-policy.js';
import {
  FRAME_BYTES,
  JSON_BODY_BYTES,
  registerEdge,
  type TrustedProxySetting,
} from '../edge/index.js';

/** How long a socket has to answer the going-away notice before a stop cuts it. */
const WS_CLOSE_GRACE_MS = 2_000;

/** A voice note is short; this keeps a runaway upload bounded. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface ServerOptions {
  logger?: boolean | object;
  /** The version this server is about to restart into, told to every socket it closes. */
  restartTarget?: () => string | null;
  /** Which proxy header names the caller (edge/trusted-proxy.ts). Absent: none is believed. */
  edge?: TrustedProxySetting;
}

/** The bare Fastify instance: logging, error envelope, WebSocket and upload plugins, restart-aware close. */
export async function createServer(
  opts: ServerOptions,
): Promise<{ app: FastifyInstance; logging: Logging }> {
  const logging = createLogging(opts.logger);
  // A restart never waits on a request still open.
  const app = Fastify({
    logger: logging.option,
    bodyLimit: JSON_BODY_BYTES,
    forceCloseConnections: true,
  });
  registerDesktopAppCors(app);
  registerPagePolicy(app);
  registerErrorEnvelope(app);
  // JSON bodies for every route but the webhooks (which keep the raw bytes, see
  // jobs/webhook/ingress.ts): an empty body is `{}`, and a body that does not
  // parse is a client error in the unified envelope.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
    const buf = body as Buffer;
    if (buf.length === 0) return done(null, {});
    try {
      done(null, JSON.parse(buf.toString('utf8')));
    } catch {
      const err = new Error('malformed json') as Error & { statusCode?: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  // The plugin's own pre-close closes every socket with no code, which a
  // surface cannot tell from a dropped link. Added first so it runs first:
  // sockets already closing ignore the plugin's later close().
  app.addHook('preClose', function (done) {
    const server = (
      this as unknown as {
        websocketServer?: { clients: Set<{ close(c: number, r: string): void }> };
      }
    ).websocketServer;
    const reason = restartingReason(opts.restartTarget?.() ?? null);
    const clients = [...(server?.clients ?? [])] as Array<{
      close(c: number, r: string): void;
      terminate?(): void;
      readyState?: number;
    }>;
    for (const client of clients) client.close(CLOSE_SERVER_RESTARTING, reason);
    // A socket that never answers (a phone asleep, a half-open link) would hold the restart open.
    if (clients.length > 0) {
      const cut = setTimeout(() => {
        for (const client of clients) if (client.readyState !== 3) client.terminate?.();
      }, WS_CLOSE_GRACE_MS);
      cut.unref();
    }
    done();
  });
  // `ws` leaves permessage-deflate off. A transcript is JSON and compresses
  // several times over; thresholded so a one-line live frame skips it, and
  // concurrency-limited so a burst cannot pin the event loop. The window is
  // modest and contexts are not kept because zlib memory is the risk here.
  await app.register(websocketPlugin, {
    options: {
      // Every socket starts unsigned-in; edge/frames.ts raises one once it is known.
      maxPayload: FRAME_BYTES.preSignIn,
      perMessageDeflate: {
        threshold: 8 * 1024,
        concurrencyLimit: 10,
        zlibDeflateOptions: { level: 6, memLevel: 7, windowBits: 14 },
        clientNoContextTakeover: true,
        serverNoContextTakeover: true,
      },
    },
  });
  await app.register(multipartPlugin, { limits: { files: 1, fileSize: MAX_UPLOAD_BYTES } });
  await registerEdge(app, opts.edge);
  return { app, logging };
}
