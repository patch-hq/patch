// Provider session history on a host (spec/02 § Session history).
//
// `GET  /api/hosts/:hostId/session-history`        how much each chat status holds
// `POST /api/hosts/:hostId/session-history/clear`  clear by scope: archived | archived-and-errored | all-idle
//
// Both round-trip `patch.session_history.request` over the host link: the host owns the data. NO FALLBACK: an
// unregistered host is 404, an offline one 503, a host that does not answer 504, and one that refuses 502.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { SESSION_HISTORY_PROTOCOL, SessionHistoryScope, type WireEvent } from '@patch/wire';
import type { RefuseAway } from './host-away-refusal.js';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { called } from './http/authed.js';
import { senderOf } from './caller/caller.js';

export interface SessionHistoryRoutesDeps {
  refuseAway: RefuseAway;
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  idGenerator: () => string;
}

type Response = Extract<WireEvent, { type: 'patch.session_history.response' }>;

/** Sizing walks every chat's session data and a clear removes it, so both get longer than a folder listing. */
const REQUEST_TIMEOUT_MS = 120_000;

export function registerSessionHistoryRoutes(
  app: FastifyInstance,
  deps: SessionHistoryRoutesDeps,
): void {
  const pending = new Map<string, { resolve: (ev: Response) => void; timeout: NodeJS.Timeout }>();
  deps.hostLink.onEvent((event: WireEvent) => {
    if (event.type !== 'patch.session_history.response') return;
    const waiting = pending.get(event.requestId);
    if (!waiting) return;
    pending.delete(event.requestId);
    clearTimeout(waiting.timeout);
    waiting.resolve(event);
  });

  const ask = (
    hostId: string,
    sender: ReturnType<typeof senderOf>,
    op: 'sizes' | 'clear',
    scope?: SessionHistoryScope,
  ): Promise<Response | 'timeout'> =>
    new Promise((resolve) => {
      const requestId = deps.idGenerator();
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        resolve('timeout');
      }, REQUEST_TIMEOUT_MS);
      pending.set(requestId, { resolve, timeout });
      deps.hostLink.send(sender, {
        type: 'patch.session_history.request',
        requestId,
        hostId,
        op,
        ...(scope ? { scope } : {}),
      });
    });

  const handle = (op: 'sizes' | 'clear') =>
    called<{ Params: { hostId: string }; Body?: { scope?: unknown } }>(
      async (req, reply, caller) => {
        const { hostId } = req.params;
        const unknownHost = checkRegisteredHost(deps.registry, hostId);
        if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
        let scope: SessionHistoryScope | undefined;
        if (op === 'clear') {
          const parsed = SessionHistoryScope.safeParse(req.body?.scope);
          if (!parsed.success) {
            return reply.code(400).send({
              error: 'invalid_input',
              message: 'scope must be archived, archived-and-errored or all-idle',
            });
          }
          scope = parsed.data;
        }
        if (!deps.hostLink.isOnline(hostId)) return reply.code(503).send(deps.refuseAway(hostId));
        if ((deps.hostLink.protocolOf(hostId) ?? 0) < SESSION_HISTORY_PROTOCOL) {
          return reply.code(409).send({
            error: 'host_too_old',
            message: 'this host is too old to report or clear session history: update it',
            hostId,
          });
        }
        const result = await ask(hostId, senderOf(caller), op, scope);
        if (result === 'timeout') {
          deps.logger.warn({ hostId, op }, 'session history: the host did not answer');
          return reply.code(504).send({ error: 'daemon_timeout' });
        }
        if (!result.ok) {
          return reply.code(502).send({
            error: result.error?.code ?? 'internal',
            message: result.error?.message ?? 'session history error',
          });
        }
        const answer = op === 'sizes' ? result.sizes : result.cleared;
        if (!answer) {
          deps.logger.error({ hostId, op }, 'session history: the host answered without a result');
          return reply.code(502).send({ error: 'internal', message: 'the host sent no result' });
        }
        return reply.code(200).send({ hostId: result.hostId, ...answer });
      },
    );

  app.get<{ Params: { hostId: string } }>('/api/hosts/:hostId/session-history', handle('sizes'));
  app.post<{ Params: { hostId: string }; Body?: { scope?: unknown } }>(
    '/api/hosts/:hostId/session-history/clear',
    handle('clear'),
  );
}
