// Server-side host-link bridge for `patch.api.request`: the CLI on a host
// calls this server's REST API through the host's link rather than with a
// paired credential. The request runs as that host, so the route table
// (`caller/routes.ts`) decides what it may do, on the route the path reaches;
// the answer goes back to the host that asked. A request a chat's agent made
// names the chat, and runs as that agent.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { PatchApiRequestEvent, type WireEvent } from '@patch/wire';
import { agentCaller, hostCaller, type InternalCallers } from './caller/caller.js';
import { CANNOT_SAY_WHO_ASKS, saysWhoAsks, type HostLink } from './host-link.js';
import type { Registry } from './registry.js';

const BRIDGE_SURFACE_ID = 'api-rpc-bridge';

export interface AttachApiBridgeOptions {
  link: HostLink;
  app: FastifyInstance;
  registry: Registry;
  internalCallers: InternalCallers;
  logger: Logger;
}

export function attachApiRpcBridge(opts: AttachApiBridgeOptions): () => void {
  const { link, app, registry, internalCallers, logger } = opts;
  return link.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (event.type !== 'patch.api.request') return;
    if (fromHostId === null) {
      logger.error({ requestId: event.requestId }, 'api-rpc-bridge: no originating host; dropping');
      return;
    }
    const reply = (status: number, body?: unknown): void => {
      link.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.api.response',
        requestId: event.requestId,
        status,
        ...(body !== undefined ? { body } : {}),
      });
    };
    const parsed = PatchApiRequestEvent.safeParse(event);
    if (!parsed.success)
      return reply(400, { error: 'invalid_input', message: parsed.error.message });
    const req = parsed.data;
    if (req.chatId === undefined && !saysWhoAsks(link, fromHostId))
      return reply(403, { error: 'host_too_old', message: CANNOT_SAY_WHO_ASKS });
    void (async () => {
      try {
        const account = registry.getAccount();
        if (!account)
          return reply(503, { error: 'no_account', message: 'the server has no account yet' });
        const caller =
          req.chatId === undefined
            ? hostCaller(account.accountId, fromHostId)
            : agentCaller(account.accountId, {
                hostId: fromHostId,
                chatId: req.chatId,
                approvalId: req.approvalId,
                restricted: req.restricted,
              });
        const res = await internalCallers.as(caller, (authorization) =>
          app.inject({
            method: req.method,
            url: req.path,
            // JSON whatever it holds, so the server reads the one body it judges.
            headers: {
              authorization,
              ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
            },
            ...(req.body !== undefined ? { payload: JSON.stringify(req.body) } : {}),
          }),
        );
        let body: unknown = res.body;
        if (res.body.length > 0) {
          try {
            body = JSON.parse(res.body);
          } catch {
            // non-JSON answer: pass the text through
          }
        } else body = undefined;
        reply(res.statusCode, body);
      } catch (err) {
        logger.error({ err: (err as Error).message, path: req.path }, 'api-rpc-bridge: failed');
        reply(500, { error: 'internal', message: (err as Error).message });
      }
    })();
  });
}
