// Folding what a host kept to itself into the account's shared settings
// (spec/01 § Settings, `host.handoff`). The account's own value always wins;
// what it lacks is added, and a conflict is kept, off, rather than lost.

import type { McpServerConfig } from '@patch/wire';

/** What starts a server, so two entries that start the same thing are one. */
const recipe = (s: McpServerConfig): string =>
  JSON.stringify('url' in s ? [s.url, s.tokenSecret] : [s.command, s.args, s.env]);

const nameFor = (name: string, hostLabel: string, taken: (n: string) => boolean): string => {
  const suffix = hostLabel.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const base = `${name}-${suffix === '' ? 'host' : suffix}`.slice(0, 60);
  let candidate = base;
  for (let n = 2; taken(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
};

/** `current` with the entries of `incoming` it lacks; one named like another but started differently is kept off, named for the host. */
export function mergeMcpServers(
  current: readonly McpServerConfig[],
  incoming: readonly McpServerConfig[],
  hostLabel: string,
): McpServerConfig[] {
  const merged = [...current];
  for (const entry of incoming) {
    const same = merged.find((s) => s.name === entry.name);
    if (same === undefined) merged.push(entry);
    else if (recipe(same) !== recipe(entry)) {
      const name = nameFor(entry.name, hostLabel, (n) => merged.some((s) => s.name === n));
      merged.push({ ...entry, name, enabled: false });
    }
  }
  return merged;
}

/** The text with the top-level keys of `incoming` it lacks added; unreadable `incoming` adds nothing. */
export function mergeClaudeSettings(current: string, incoming: string): string {
  const parse = (text: string): Record<string, unknown> | null => {
    if (text.trim() === '') return {};
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const have = parse(current);
  const extra = parse(incoming);
  if (have === null || extra === null) return current;
  const added = Object.keys(extra).filter((k) => !(k in have));
  if (added.length === 0) return current;
  return `${JSON.stringify({ ...have, ...Object.fromEntries(added.map((k) => [k, extra[k]])) }, null, 2)}\n`;
}
