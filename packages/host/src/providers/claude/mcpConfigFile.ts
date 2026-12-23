// The SDK puts `mcpServers` on claude's command line, which anyone on the machine
// can read in the process list. A server carrying headers or environment values
// (sign-in tokens, API keys) goes to claude in a private file instead.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const carriesValues = (server: object): boolean =>
  ['headers', 'env'].some((key) => {
    const values = (server as Record<string, unknown>)[key];
    return typeof values === 'object' && values !== null && Object.keys(values).length > 0;
  });

/**
 * Splits `servers` into those safe on a command line and the text of a
 * `--mcp-config` file for the rest, which claude merges with them. Patch's own
 * server carries no secret.
 */
export function splitMcpConfig<S extends object>(
  servers: Record<string, S>,
): { inline: Record<string, S>; secret: string | undefined } {
  const entries = Object.entries(servers);
  const secret = entries.filter(([name, s]) => name !== 'patch' && carriesValues(s));
  if (secret.length === 0) return { inline: servers, secret: undefined };
  return {
    inline: Object.fromEntries(entries.filter((e) => !secret.includes(e))),
    secret: JSON.stringify({ mcpServers: Object.fromEntries(secret) }),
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
