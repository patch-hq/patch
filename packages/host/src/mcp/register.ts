import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { strictArgsSchema } from '../toolArgs.js';
import type { PatchToolsServerOptions } from './assembly.js';

/** The one browser tool that is always listed; calling it enables the others. */
const BROWSER_ENTRY_TOOL = 'patch_browser_open';

/**
 * Wraps `server.registerTool` so every tool gets the user's description edit,
 * strict arguments and the omit list, whichever file registers it.
 *
 * The browser toolset is ~25 tools most sessions never touch, so only
 * `patch_browser_open` is listed up front. Calling it switches the rest on
 * (the server tells the client the tool list changed); until then they do
 * not exist for the session. Returns the switch.
 */
export function wrapRegisterTool(
  server: McpServer,
  opts: Pick<PatchToolsServerOptions, 'toolPromptOverrides' | 'omitTools'>,
): () => void {
  const gatedBrowserTools: Array<{ enable: () => void }> = [];
  const registerTool = server.registerTool.bind(server) as typeof server.registerTool;
  server.registerTool = ((name: string, ...rest: unknown[]) => {
    const config = rest[0] as { description?: string; inputSchema?: unknown };
    const override = opts.toolPromptOverrides?.[name];
    if (override !== undefined) rest[0] = { ...config, description: override };
    const shape = config.inputSchema;
    if (shape !== undefined && shape !== null && !(shape instanceof z.ZodType)) {
      rest[0] = {
        ...(rest[0] as object),
        inputSchema: strictArgsSchema(name, shape as z.ZodRawShape),
      };
    }
    const tool = (
      registerTool as (n: string, ...r: unknown[]) => { enable: () => void; disable: () => void }
    )(name, ...rest);
    if (opts.omitTools?.includes(name)) {
      (tool as unknown as { remove: () => void }).remove();
      return tool;
    }
    if (name.startsWith('patch_browser_') && name !== BROWSER_ENTRY_TOOL) {
      tool.disable();
      gatedBrowserTools.push(tool);
    }
    return tool;
  }) as typeof server.registerTool;
  let enabled = false;
  return () => {
    if (enabled) return;
    enabled = true;
    for (const t of gatedBrowserTools) t.enable();
  };
}
