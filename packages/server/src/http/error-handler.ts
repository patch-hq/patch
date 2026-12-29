import type { FastifyError, FastifyInstance } from 'fastify';
import { AccountConflictError } from '../registry.js';
import { FilterError } from '../jobs/filter.js';
import { InvalidJobIdError } from '../jobs/logs.js';
import { NeedsPersonError } from '../jobs/webhook/addresses.js';

/**
 * Every error reply is `{ error }`. Routes map their own typed errors; this is
 * the net for what escapes: 4xx errors keep their status and message, anything
 * else is a 500 that leaks no internals. An unknown route answers in the same shape.
 */
export function registerErrorEnvelope(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err.validation) {
      reply.code(400).send({ error: 'invalid body', issues: err.validation });
      return;
    }
    if (err instanceof AccountConflictError) {
      reply.code(409).send({ error: 'account_conflict', message: err.message });
      return;
    }
    if (err instanceof FilterError) {
      reply.code(400).send({ error: 'filter_error', message: err.message });
      return;
    }
    if (err instanceof NeedsPersonError) {
      reply.code(403).send(err.body);
      return;
    }
    if (err instanceof InvalidJobIdError) {
      reply.code(400).send({ error: 'invalid jobId' });
      return;
    }
    if (typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
      reply.code(err.statusCode).send({ error: err.message ?? 'request error' });
      return;
    }
    // The Error itself, not its message: the issue filer takes its message and stack from an Error.
    req.log.error({ err }, 'unhandled-server-error');
    reply.code(500).send({ error: 'internal' });
  });
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: `route not found: ${req.method} ${req.url}` });
  });
}
