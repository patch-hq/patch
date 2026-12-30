// Provider session history on a host (spec/02 § Session history).
//
// `GET  /api/hosts/:hostId/session-history`        how much each chat status holds
// `POST /api/hosts/:hostId/session-history/clear`  clear by scope: archived | archived-and-errored | all-idle
//
// Both ask the host with `patch.session_history.request`: the host owns the data. NO FALLBACK: an
// unregistered host is 404, an offline one 503, a host that does not answer 504, and one that refuses 502.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { SESSION_HISTORY_PROTOCOL, SessionHistoryScope } from '@patch/wire';
import type { HostAsks } from './host-asks.js';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { called } from './http/authed.js';
import { senderOf } from './caller/caller.js';

export interface SessionHistoryRoutesDeps {
  logger: Logger;
  registry: Registry;
  hostLink: Pick<HostLink, 'protocolOf'>;
  hostAsks: HostAsks;
}

/** Sizing walks every chat's session data and a clear removes it, so both get longer than a folder listing. */
const REQUEST_TIMEOUT_MS = 120_000;

export function registerSessionHistoryRoutes(
  app: FastifyInstance,
  deps: SessionHistoryRoutesDeps,
): void {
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
        // An offline host has no protocol to judge: the ask says it is away.
        const protocol = deps.hostLink.protocolOf(hostId);
        if (protocol !== undefined && protocol < SESSION_HISTORY_PROTOCOL) {
          return reply.code(409).send({
            error: 'host_too_old',
            message: 'this host is too old to report or clear session history: update it',
            hostId,
          });
        }
        const out = deps.hostAsks.unwrap(
          await deps.hostAsks.ask({
            peerId: hostId,
            surfaceId: senderOf(caller),
            timeoutMs: REQUEST_TIMEOUT_MS,
            frame: (requestId) => ({
              type: 'patch.session_history.request',
              requestId,
              hostId,
              op,
              ...(scope ? { scope } : {}),
            }),
          }),
          { what: 'session history error' },
        );
        if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
        const result = out.answer;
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
