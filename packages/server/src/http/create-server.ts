import Fastify, { type FastifyInstance } from 'fastify';
import websocketPlugin from '@fastify/websocket';
import multipartPlugin from '@fastify/multipart';
import rateLimitPlugin from '@fastify/rate-limit';
import { CLOSE_SERVER_RESTARTING, restartingReason } from '@patch/wire';
import { createLogging } from '../logging.js';
import { registerErrorEnvelope } from './error-handler.js';

/** How long a socket has to answer the going-away notice before a stop cuts it. */
const WS_CLOSE_GRACE_MS = 2_000;

/** A voice note is short; this keeps a runaway upload bounded. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface ServerOptions {
  logger?: boolean | object;
  /** The version this server is about to restart into, told to every socket it closes. */
  restartTarget?: () => string | null;
}

/** The bare Fastify instance: logging, error envelope, WebSocket and upload plugins, restart-aware close. */
export async function createServer(
  opts: ServerOptions,
): Promise<{ app: FastifyInstance; logging: ReturnType<typeof createLogging> }> {
  const logging = createLogging(opts.logger);
  // A restart never waits on a request still open.
  const app = Fastify({
    logger: logging.option,
    trustProxy: 'loopback',
    forceCloseConnections: true,
  });
  registerErrorEnvelope(app);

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
  await app.register(rateLimitPlugin, { global: false });
  return { app, logging };
}
