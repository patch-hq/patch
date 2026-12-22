// MCP servers Claude Code's own process would already run for a chat, read
// from the same files the `claude` CLI itself reads — never written to (spec/02
// § MCP server: "No mutation of `~/.claude.json`"). A host's Settings → MCP
// list (`mcpServers.ts`) is what the USER told Patch to add; this is what the
// user already told CLAUDE to add, outside Patch entirely, and a Patch-run
// chat would otherwise never see because the SDK's inline `mcpServers` option
// doesn't merge any of these in (`sdkBackend.ts` `buildSdkEnv`).
//
// Sources, later overriding earlier by name (matching increasing specificity —
// a project-local entry beats the user's global one for a chat in that
// project):
//   1. `~/.claude/settings.json`      `mcpServers`               (global)
//   2. `~/.claude.json`               `mcpServers`                (global)
//   3. `~/.claude.json` → `projects[<folder>]`      `mcpServers`  (this project)
//   4. `<folder>/.mcp.json`           `mcpServers`  — ONLY names already listed
//      in that same project's `enabledMcpjsonServers`. That array is how the
//      `claude` CLI itself records that a human clicked "yes" on its
//      trust-this-project prompt; an entry nobody has ever approved on this
//      host is not one Claude's own process would run either, so Patch
//      doesn't run it unattended.
//
// Representable: stdio servers (a `command` to spawn) and Streamable HTTP
// servers (`type: "http"` + `url`, no headers — a header would be a credential
// `McpServerConfig` has no place for; a bearer token goes in Settings → MCP
// with a Secret instead). Anything else (SSE, headers, no command or url) is
// not loaded and is reported by `unsupportedClaudeMcpEntries`, never dropped
// silently. OAuth sign-in is not run by Patch: an OAuth-only server loads and
// then fails to connect, loudly, rather than being hidden.
// Any read that fails (file missing, malformed JSON, wrong shape) contributes
// nothing rather than throwing: a chat must be able to start with a Claude
// config that's absent, empty, or briefly being rewritten by another process.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServerConfig } from '@patch/wire';

type RawServerEntry = {
  type?: unknown;
  url?: unknown;
  headers?: unknown;
  command?: unknown;
  args?: unknown;
  env?: unknown;
};

const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

function readJsonFile(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Why Patch cannot load a remote-shaped entry; undefined when it can, or when it is stdio. */
function unsupportedReason(entry: RawServerEntry): string | undefined {
  if (typeof entry.command === 'string' && entry.command.length > 0) return undefined;
  if (typeof entry.url !== 'string') return 'no command or url';
  if (entry.type === 'sse') return 'SSE transport is not supported (use Streamable HTTP)';
  if (entry.type !== undefined && entry.type !== 'http')
    return `unknown type "${String(entry.type)}"`;
  try {
    new URL(entry.url);
  } catch {
    return 'url is not valid';
  }
  if (isRecord(entry.headers) && Object.keys(entry.headers).length > 0) {
    return 'sends custom headers; add it in Settings → MCP with a Secret token instead';
  }
  return undefined;
}

/** Normalise one `claude`-shaped entry, or drop it if it isn't a stdio server. */
function toMcpServerConfig(name: string, raw: unknown): McpServerConfig | undefined {
  if (!NAME_RE.test(name) || name === 'patch') return undefined;
  if (!isRecord(raw)) return undefined;
  const entry = raw as RawServerEntry;
  if (unsupportedReason(entry) !== undefined) return undefined;
  if (typeof entry.url === 'string') {
    return { name, url: entry.url, enabled: true, voice: true, voiceOff: [] };
  }
  if (typeof entry.command !== 'string' || entry.command.length === 0) return undefined;
  const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string') : [];
  const env = isRecord(entry.env)
    ? Object.fromEntries(
        Object.entries(entry.env).filter(
          (pair): pair is [string, string] => typeof pair[1] === 'string',
        ),
      )
    : {};
  // A server added is on for the voice, like any new one.
  return { name, command: entry.command, args, env, enabled: true, voice: true, voiceOff: [] };
}

/** Every `mcpServers`-shaped entry in an object, normalised and name-filtered. */
function collectServers(mcpServers: unknown): Map<string, McpServerConfig> {
  const out = new Map<string, McpServerConfig>();
  if (!isRecord(mcpServers)) return out;
  for (const [name, raw] of Object.entries(mcpServers)) {
    const server = toMcpServerConfig(name, raw);
    if (server) out.set(name, server);
  }
  return out;
}

/**
 * The MCP servers Claude Code's own config already names for a chat running
 * in `folder`, in the merge order documented above. `home` is injectable for
 * tests; real callers always take the default.
 */
export function discoverClaudeMcpServers(
  folder: string,
  home: string = homedir(),
  /** False leaves out what the folder itself supplies (`.mcp.json`). */
  repo = true,
): McpServerConfig[] {
  const merged = new Map<string, McpServerConfig>();

  const settings = readJsonFile(join(home, '.claude', 'settings.json'));
  for (const [name, server] of collectServers(isRecord(settings) ? settings.mcpServers : undefined))
    merged.set(name, server);

  const claudeJson = readJsonFile(join(home, '.claude.json'));
  const claudeJsonObj = isRecord(claudeJson) ? claudeJson : undefined;
  for (const [name, server] of collectServers(claudeJsonObj?.mcpServers)) merged.set(name, server);

  const projects = isRecord(claudeJsonObj?.projects) ? claudeJsonObj.projects : undefined;
  const project = isRecord(projects) ? projects[folder] : undefined;
  const projectObj = isRecord(project) ? project : undefined;
  for (const [name, server] of collectServers(projectObj?.mcpServers)) merged.set(name, server);

  const trusted = new Set(
    Array.isArray(projectObj?.enabledMcpjsonServers)
      ? projectObj.enabledMcpjsonServers.filter((n): n is string => typeof n === 'string')
      : [],
  );
  if (repo && trusted.size > 0) {
    const mcpJson = readJsonFile(join(folder, '.mcp.json'));
    for (const [name, server] of collectServers(
      isRecord(mcpJson) ? mcpJson.mcpServers : undefined,
    )) {
      if (trusted.has(name)) merged.set(name, server);
    }
  }

  return [...merged.values()];
}

/**
 * Entries Claude's config names that Patch cannot load, with the reason — for
 * the host to report. With a `folder`, the global entries plus that project's
 * (what a chat there would see); without one, the global entries plus every
 * project's, which is what Settings lists.
 */
export function unsupportedClaudeMcpEntries(
  folder?: string,
  home: string = homedir(),
): { name: string; reason: string }[] {
  const out = new Map<string, string>();
  const scan = (mcpServers: unknown): void => {
    if (!isRecord(mcpServers)) return;
    for (const [name, raw] of Object.entries(mcpServers)) {
      if (!NAME_RE.test(name) || name === 'patch') continue;
      const reason = isRecord(raw) ? unsupportedReason(raw as RawServerEntry) : 'not an object';
      if (reason !== undefined) out.set(name, reason);
    }
  };
  const settings = readJsonFile(join(home, '.claude', 'settings.json'));
  scan(isRecord(settings) ? settings.mcpServers : undefined);
  const cj = readJsonFile(join(home, '.claude.json'));
  const cjo = isRecord(cj) ? cj : undefined;
  scan(cjo?.mcpServers);
  const projects = isRecord(cjo?.projects) ? cjo.projects : undefined;
  if (isRecord(projects)) {
    const chosen = folder === undefined ? Object.values(projects) : [projects[folder]];
    for (const project of chosen) scan(isRecord(project) ? project.mcpServers : undefined);
  }
  return [...out].map(([name, reason]) => ({ name, reason }));
}
