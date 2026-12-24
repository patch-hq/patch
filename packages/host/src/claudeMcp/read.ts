// What Claude Code's own config names as MCP servers (spec/02 § Claude Code's
// MCP servers): the files the `claude` CLI itself reads, every scope and every
// project, never one folder.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClaudeMcpEntry, ClaudeMcpOrigin } from '@patch/wire';

/** An entry as the file names it; whether this host has it switched on is the host's. */
export type ClaudeMcpRead = Omit<ClaudeMcpEntry, 'on'>;

export interface ClaudePaths {
  /** `settings.json` of Claude Code's config directory. */
  settings: string;
  /** Claude Code's global config: the file with `mcpServers` and `projects`. */
  global: string;
}

/** Where Claude Code keeps its config for this environment, as the CLI itself resolves it. */
export function claudePaths(env: NodeJS.ProcessEnv = process.env, home = homedir()): ClaudePaths {
  const dir = env['CLAUDE_CONFIG_DIR'];
  return dir
    ? { settings: join(dir, 'settings.json'), global: join(dir, '.claude.json') }
    : { settings: join(home, '.claude', 'settings.json'), global: join(home, '.claude.json') };
}

/** A config file that exists but is not JSON: Claude Code may be midway through rewriting it. */
export class ClaudeConfigUnreadable extends Error {
  constructor(readonly path: string) {
    super(`${path} is not valid JSON`);
  }
}

export const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A config file's JSON object; undefined when there is no file. */
export function readConfigFile(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ClaudeConfigUnreadable(path);
  }
  if (!isRecord(parsed)) throw new ClaudeConfigUnreadable(path);
  return parsed;
}

/** The address a stdio `mcp-remote` bridge reaches: Patch reaches it itself and never starts the bridge. */
function bridgeUrl(command: string, args: string[]): string | undefined {
  const at = [command, ...args].findIndex((a) =>
    /^(@[\w-]+\/)?mcp-remote(@\S+)?$|\/mcp-remote$/.test(a),
  );
  if (at < 0) return undefined;
  return [command, ...args].slice(at + 1).find((a) => /^https?:\/\//.test(a));
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((a): a is string => typeof a === 'string') : [];
}

/** How one `mcpServers` entry is reached, or why it cannot be loaded. */
function parseEntry(raw: unknown): Pick<ClaudeMcpRead, 'server' | 'remoteUrl' | 'problem'> {
  if (!isRecord(raw)) return { problem: 'not an object' };
  if (typeof raw['command'] === 'string' && raw['command'].length > 0) {
    const args = strings(raw['args']);
    const env = isRecord(raw['env'])
      ? Object.fromEntries(
          Object.entries(raw['env']).filter(
            (pair): pair is [string, string] => typeof pair[1] === 'string',
          ),
        )
      : {};
    const server = { command: raw['command'], args, env };
    const remoteUrl = bridgeUrl(raw['command'], args);
    if (remoteUrl !== undefined && args.includes('--header')) {
      return { server, remoteUrl, problem: 'sends custom headers' };
    }
    const at = args.indexOf('--transport');
    if (remoteUrl !== undefined && at >= 0 && /^sse/.test(args[at + 1] ?? '')) {
      return { server, remoteUrl, problem: 'SSE transport is not supported (use Streamable HTTP)' };
    }
    return remoteUrl === undefined ? { server } : { server, remoteUrl };
  }
  const url = raw['url'];
  if (typeof url !== 'string') return { problem: 'no command or url' };
  try {
    new URL(url);
  } catch {
    return { problem: 'url is not valid' };
  }
  const found = { server: { url }, remoteUrl: url };
  const type = raw['type'];
  if (type === 'sse')
    return { ...found, problem: 'SSE transport is not supported (use Streamable HTTP)' };
  if (type !== undefined && type !== 'http')
    return { ...found, problem: `unknown type "${String(type)}"` };
  if (isRecord(raw['headers']) && Object.keys(raw['headers']).length > 0) {
    return { ...found, problem: 'sends custom headers' };
  }
  return found;
}

/** Every entry of one `mcpServers` object, with the origin it is read from. */
function entriesOf(
  mcpServers: unknown,
  origin: ClaudeMcpOrigin,
  skipped: string[],
): ClaudeMcpRead[] {
  if (!isRecord(mcpServers)) return [];
  const out: ClaudeMcpRead[] = [];
  for (const [name, raw] of Object.entries(mcpServers)) {
    if (!NAME_RE.test(name) || name === 'patch') skipped.push(name);
    else out.push({ name, origin, ...parseEntry(raw) });
  }
  return out;
}

/** What makes one bridge's sign-in its own: its environment (`MCP_REMOTE_CONFIG_DIR`) and the flags it passes. */
function bridgeIdentity(e: ClaudeMcpRead): string {
  const s = e.server;
  if (s === undefined || !('command' in s)) return '';
  const flags = s.args.filter((a) => a.startsWith('-') && a !== '-y' && a !== '--yes');
  return JSON.stringify([Object.entries(s.env).sort(), flags]);
}

/**
 * Patch holds one sign-in per address. A bridge that reaches an address another
 * server of a different name already reaches, but with its own environment or
 * flags (a second account via `MCP_REMOTE_CONFIG_DIR`), would silently use the
 * first one's account, so it is not loaded.
 */
function markSharedAddresses(entries: ClaudeMcpRead[]): ClaudeMcpRead[] {
  const first = new Map<string, ClaudeMcpRead>();
  return entries.map((e) => {
    if (e.remoteUrl === undefined || e.problem !== undefined) return e;
    const other = first.get(e.remoteUrl);
    if (other === undefined || other.name === e.name) {
      first.set(e.remoteUrl, e);
      return e;
    }
    if (bridgeIdentity(other) === bridgeIdentity(e)) return e;
    return {
      ...e,
      problem: `Has its own sign-in, but Patch holds one per address and ${other.name} uses it`,
    };
  });
}

/**
 * Every server Claude Code's config names, least specific scope first: the
 * user's `settings.json`, the global config, each project of the global
 * config, then a project's `.mcp.json` for the names its trust list approved
 * (an entry no human approved is not one Claude's own process would run
 * unattended), and only in a folder the host trusts. A name that cannot be a server's name is added to `skipped`.
 * Throws {@link ClaudeConfigUnreadable} for a file that exists and is not JSON.
 */
export function readClaudeMcp(
  paths: ClaudePaths,
  trustedFolder: (folder: string) => boolean,
  skipped: string[] = [],
): ClaudeMcpRead[] {
  const settings = readConfigFile(paths.settings);
  const global = readConfigFile(paths.global);
  const out = [
    ...entriesOf(settings?.['mcpServers'], { file: 'settings' }, skipped),
    ...entriesOf(global?.['mcpServers'], { file: 'claude' }, skipped),
  ];
  const projects = isRecord(global?.['projects']) ? global['projects'] : {};
  const trusted: [string, Set<string>][] = [];
  for (const [folder, project] of Object.entries(projects)) {
    if (!isRecord(project)) continue;
    out.push(...entriesOf(project['mcpServers'], { file: 'project', folder }, skipped));
    const names = strings(project['enabledMcpjsonServers']);
    if (names.length > 0) trusted.push([folder, new Set(names)]);
  }
  for (const [folder, names] of trusted) {
    if (!trustedFolder(folder)) continue;
    const mcpJson = readConfigFile(join(folder, '.mcp.json'));
    out.push(
      ...entriesOf(mcpJson?.['mcpServers'], { file: 'mcpjson', folder }, skipped).filter((e) =>
        names.has(e.name),
      ),
    );
  }
  return markSharedAddresses(out);
}
