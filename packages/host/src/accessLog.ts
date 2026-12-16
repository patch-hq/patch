import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import type { Logger } from 'pino';

/**
 * Routine request lines go to their own file so daemon.log keeps only lines
 * that mean something. A failed write is an error in daemon.log, never a
 * silent drop.
 */
export function installAccessLog(app: FastifyInstance, path: string, logger: Logger): void {
  const out = pino.destination({ dest: path, mkdir: true, sync: true });
  out.on('error', (err) => logger.error({ err: err.message, path }, 'access.log write failed'));
  app.addHook('onResponse', async (req, reply) => {
    out.write(
      `${JSON.stringify({
        time: Date.now(),
        reqId: req.id,
        method: req.method,
        url: req.url,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      })}\n`,
    );
  });
  app.addHook('onClose', async () => {
    out.end();
  });
}
