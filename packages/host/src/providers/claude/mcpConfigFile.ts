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
 * Splits `servers` into those safe on a command line and a `--mcp-config` file
 * for the rest, which claude merges with them. `remove` deletes the file, for
 * when the process that read it has ended. Patch's own server carries no secret.
 */
export function splitMcpConfig<S extends object>(
  servers: Record<string, S>,
): { inline: Record<string, S>; file: string | undefined; remove: () => void } {
  const entries = Object.entries(servers);
  const secret = entries.filter(([name, s]) => name !== 'patch' && carriesValues(s));
  if (secret.length === 0) return { inline: servers, file: undefined, remove: () => {} };
  const dir = mkdtempSync(join(tmpdir(), 'patch-mcp-'));
  const file = join(dir, 'servers.json');
  writeFileSync(file, JSON.stringify({ mcpServers: Object.fromEntries(secret) }), { mode: 0o600 });
  return {
    inline: Object.fromEntries(entries.filter((e) => !secret.includes(e))),
    file,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
