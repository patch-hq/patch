// `patch_host_log`: a host's daemon log, read through the server so the agent
// never needs shell access to the machine (spec/06 § Cross-chat toolset).

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  hostLog,
  type RouteDef,
  type RouteInput,
  type RouteResult,
} from './control/contract/index.js';

export function registerHostLogTool(
  server: McpServer,
  call: <D extends RouteDef>(entry: D, input: RouteInput<D>) => Promise<RouteResult<D>>,
  callerChatId: string,
): void {
  server.registerTool(
    'patch_host_log',
    {
      description:
        "Read the end of a host's daemon log, from the Patch server. Name the chat you are debugging with chatId and the log of the host it runs on comes back, with no need to know which host that is; or name a host (its name or id prefix) when no chat is involved, such as finding out why a machine is offline. Give exactly one of the two. Returns { hostId, path, lines } with the last `lines` lines (default 200, up to 2000), oldest first. An offline host cannot be read: the call says so.",
      inputSchema: {
        chatId: z.string().min(1).optional(),
        host: z.string().min(1).optional(),
        lines: z.number().int().positive().max(2000).optional(),
      },
    },
    async ({ chatId, host, lines }) => {
      const log = await call(hostLog, {
        query: {
          callerChatId,
          ...(chatId !== undefined ? { chatId } : {}),
          ...(host !== undefined ? { host } : {}),
          ...(lines !== undefined ? { lines } : {}),
        },
      });
      return { content: [{ type: 'text' as const, text: JSON.stringify(log) }] };
    },
  );
}
