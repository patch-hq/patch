// The SDK puts `mcpServers` on claude's command line, which anyone on the machine
// can read in the process list. A configured server can carry a sign-in token in its
// headers, environment, address or arguments, so it goes to claude in a private file.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Patch's own server, which carries no secret, and the text of a `--mcp-config`
 * file for the rest, which claude merges with it.
 */
export function splitMcpConfig<S extends object>(
  servers: Record<string, S>,
): { inline: Record<string, S>; file: string | undefined } {
  const { patch, ...rest } = servers;
  return {
    inline: patch ? { patch } : {},
    file: Object.keys(rest).length > 0 ? JSON.stringify({ mcpServers: rest }) : undefined,
  };
}

export const MCP_CONFIG_FILE = 'mcp-servers.json';

/**
 * A private file for a claude that ends with this host. `remove` deletes it, for
 * when that process has ended. A durable turn's file goes in its runner's
 * directory instead, which outlives a host restart and goes with the turn.
 */
export function tempMcpConfig(content: string): { file: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'patch-mcp-'));
  const file = join(dir, MCP_CONFIG_FILE);
  writeFileSync(file, content, { mode: 0o600 });
  return { file, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
