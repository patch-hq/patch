// MCP Apps REST (SEP-1865): the chat surface's way to a tool's UI template and
// to the tool calls that UI makes.
//
//   POST /api/hosts/:hostId/mcp-app  {chatId, op: 'resource'|'call', server, tool, arguments?}
//
// Auth and host checks are exactly host files': a live surface credential and
// a hostId this account registered. Each call round-trips one
// `patch.mcp_app.request` to that host. NO FALLBACK: an offline host is a 503,
// a timeout a 504, and every host refusal keeps its own status.

import type { FastifyInstance } from 'fastify';
import type { Registry } from './registry.js';
import type { HostAsks } from './host-asks.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { authed } from './http/authed.js';
import { senderOf } from './caller/caller.js';

export interface McpAppRoutesDeps {
  registry: Registry;
  hostAsks: HostAsks;
}

/** A tool can be slow (it may start a server first); still bounded. */
export const MCP_APP_TIMEOUT_MS = 130_000;

export function registerMcpAppRoutes(app: FastifyInstance, deps: McpAppRoutesDeps): void {
  app.post(
    '/api/hosts/:hostId/mcp-app',
    // A tool's arguments can carry form data; the default 1 MiB is enough, stated so.
    { bodyLimit: 1024 * 1024 },
    authed<{ Params: { hostId: string }; Body: Record<string, unknown> }>(
      deps.registry,
      async (req, reply, auth) => {
        const hostId = req.params.hostId;
        const unknownHost = checkRegisteredHost(deps.registry, hostId);
        if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
        const b = req.body ?? {};
        const args = b.arguments;
        const valid =
          typeof b.chatId === 'string' &&
          b.chatId !== '' &&
          (b.op === 'resource' || b.op === 'call') &&
          typeof b.server === 'string' &&
          b.server !== '' &&
          typeof b.tool === 'string' &&
          b.tool !== '' &&
          (args === undefined ||
            (typeof args === 'object' && args !== null && !Array.isArray(args)));
        if (!valid) {
          return reply
            .code(400)
            .send({ error: 'bad_request', message: 'body needs chatId, op, server, tool' });
        }
        const out = deps.hostAsks.unwrap(
          await deps.hostAsks.ask({
            peerId: hostId,
            surfaceId: senderOf(auth),
            timeoutMs: MCP_APP_TIMEOUT_MS,
            frame: (requestId) => ({
              type: 'patch.mcp_app.request',
              requestId,
              hostId,
              chatId: b.chatId as string,
              op: b.op as 'resource' | 'call',
              server: b.server as string,
              tool: b.tool as string,
              ...(args !== undefined ? { arguments: args as Record<string, unknown> } : {}),
            }),
          }),
          {
            what: 'mcp app error',
            statuses: {
              server_not_found: 404,
              tool_not_found: 404,
              not_app_visible: 403,
              bad_resource: 502,
              server_failed: 502,
            },
            otherStatus: 502,
          },
        );
        if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
        const result = out.answer;
        return reply.code(200).send({
          hasUi: result.hasUi,
          html: result.html,
          uiMeta: result.uiMeta,
          result: result.result,
        });
      },
    ),
  );
}
