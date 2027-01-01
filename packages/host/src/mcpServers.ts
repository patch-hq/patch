// The MCP servers a host wires into every chat it runs, beside Patch's own
// tools server (spec/14 § Agent behavior — Settings → MCP).
//
// The list is the account's (`SharedSettings.harnessMcpServers`), kept in
// `host.json` so a host runs on it before the server has spoken. Only the ENABLED entries reach a chat: the
// Claude SDK's `mcpServers` option (`sdkBackend.ts` `buildSdkEnv`) and Codex's
// `config.mcp_servers` (`codexBackend.ts`), each after `patch`, which is always
// on and is never in this list.
//
// Both are pinned to an exact version: `@latest` re-resolves against the registry
// on every start (slow under load, and a new npx cache folder per release).
//

import { createHash } from 'node:crypto';
import type { McpServerConfig } from '@patch/wire';

/** What a chat actually gets: the enabled entries, in list order. */
export function enabledMcpServers(servers: readonly McpServerConfig[]): McpServerConfig[] {
  return servers.filter((s) => s.enabled);
}

/** The servers a voice call can use: the entries turned on for the voice, in list order. */
export function voiceMcpServers(servers: readonly McpServerConfig[]): McpServerConfig[] {
  return servers.filter((s) => s.voice);
}

/**
 * The servers a chat's tool boxes may talk to (MCP Apps): Claude Code's own for
 * the chat's folder, then the ones its agent sees, then the ones the voice uses,
 * since a voice call's tool calls land in the chat. A later entry of the same name wins.
 */
export function mcpAppServers(
  claude: readonly McpServerConfig[],
  harness: readonly McpServerConfig[],
): McpServerConfig[] {
  const merged = new Map<string, McpServerConfig>();
  for (const s of [...claude, ...enabledMcpServers(harness), ...voiceMcpServers(harness)]) {
    merged.set(s.name, s);
  }
  return [...merged.values()];
}

/** What a server is, apart from its name: what it runs or where it is, so that another with the same name is not it. */
export function mcpServerIdentity(server: McpServerConfig): string {
  const what =
    'url' in server
      ? { url: server.url }
      : { command: server.command, args: server.args, env: server.env };
  return createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 24);
}
