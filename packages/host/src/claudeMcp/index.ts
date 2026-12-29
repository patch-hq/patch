// Claude Code's MCP servers on this host (spec/02 § Claude Code's MCP servers):
// read from its config, switched on and off here, changed in its config on the
// user's say-so, and handed to chats by one rule.

import { watch as watchDir } from 'node:fs';
import { basename, dirname } from 'node:path';
import type {
  ClaudeMcpEntry,
  ClaudeMcpOrigin,
  ClaudeMcpTarget,
  McpServerConfig,
  McpServerTools,
} from '@patch/wire';
import type { Logger } from 'pino';
import { mcpCredentialHeld } from '../mcpClient.js';
import {
  ClaudeConfigUnreadable,
  readClaudeMcp,
  type ClaudePaths,
  type ClaudeMcpRead,
} from './read.js';
import { ClaudeMcpWriteError, claudeMcpFile, writeClaudeMcp } from './write.js';

export interface ClaudeMcpDeps {
  paths: ClaudePaths;
  logger: Logger;
  /** Whether a folder's own `.mcp.json` may be read. */
  trusted: (folder: string) => boolean;
  /** The names switched off on this host (persisted by the host). */
  off: () => readonly string[];
  setOff: (names: string[]) => void;
  /** The names of the servers in Patch's own list, which win over the same name here. */
  patchNames: () => ReadonlySet<string>;
  /** What each server offered when last read (`needsAuth` included). */
  readings: () => Readonly<Record<string, McpServerTools>>;
  /** The servers or their switches changed. */
  announce: () => void;
}

/** A server as a chat or a reader is handed it. */
export function claudeServerConfig(e: ClaudeMcpEntry): McpServerConfig {
  const base = { name: e.name, enabled: true, voice: false, voiceOff: [] };
  if (e.remoteUrl !== undefined) return { ...base, url: e.remoteUrl };
  const s = e.server;
  if (s === undefined || !('command' in s)) throw new Error(`${e.name} has no command or address`);
  return { ...base, command: s.command, args: s.args, env: s.env };
}

/** A remote server a host was refused by, with no token or sign-in held: it is not handed to a chat. */
function needsSignIn(
  e: Pick<ClaudeMcpEntry, 'name' | 'remoteUrl'>,
  readings: Readonly<Record<string, McpServerTools>>,
): boolean {
  const reading = readings[e.name];
  return (
    e.remoteUrl !== undefined &&
    !mcpCredentialHeld(e.remoteUrl) &&
    reading !== undefined &&
    'needsAuth' in reading
  );
}

export class ClaudeMcp {
  private read: ClaudeMcpRead[] = [];
  private pending: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: ClaudeMcpDeps) {
    this.load();
  }

  /** Every server in Claude Code's config, with this host's switch and why it cannot be used. */
  entries(): ClaudeMcpEntry[] {
    const off = new Set(this.deps.off());
    const patch = this.deps.patchNames();
    return this.read.map((e) => ({
      ...e,
      on: !off.has(e.name),
      ...(patch.has(e.name) ? { problem: 'A Patch server has the same name' } : {}),
    }));
  }

  /** The servers this host can read tools from: switched on and loadable. */
  readable(): McpServerConfig[] {
    return this.entries()
      .filter((e) => e.on && e.problem === undefined)
      .map(claudeServerConfig);
  }

  /** What a chat in `folder` is handed: its scopes' servers, the later overriding the earlier, less what cannot be used. */
  activeFor(folder: string, from = { repo: true }): McpServerConfig[] {
    this.refresh();
    const readings = this.deps.readings();
    const byName = new Map<string, ClaudeMcpEntry>();
    for (const e of this.entries()) {
      if (e.origin.file === 'mcpjson' && !from.repo) continue;
      if (e.origin.folder === undefined || e.origin.folder === folder) byName.set(e.name, e);
    }
    return [...byName.values()]
      .filter((e) => e.on && e.problem === undefined && !needsSignIn(e, readings))
      .map(claudeServerConfig);
  }

  /** Read the config again and announce if the servers differ. */
  refresh(): void {
    if (this.load()) this.deps.announce();
  }

  /** Read the config; true when the servers differ. A file caught mid-rewrite changes nothing. */
  private load(): boolean {
    const skipped: string[] = [];
    let next: ClaudeMcpRead[];
    try {
      next = readClaudeMcp(this.deps.paths, this.deps.trusted, skipped);
    } catch (err) {
      if (!(err instanceof ClaudeConfigUnreadable)) throw err;
      this.deps.logger.warn({ path: err.path }, 'Claude config not read: not valid JSON');
      return false;
    }
    if (JSON.stringify(next) === JSON.stringify(this.read)) return false;
    this.read = next;
    if (skipped.length > 0) {
      this.deps.logger.warn({ names: skipped }, 'Claude MCP servers with names Patch cannot use');
    }
    return true;
  }

  setOn(name: string, on: boolean): void {
    const off = new Set(this.deps.off());
    if (on) off.delete(name);
    else off.add(name);
    this.deps.setOff([...off]);
    this.deps.announce();
  }

  /** The file a change at `origin` is written to. */
  file(origin: ClaudeMcpOrigin): string {
    return claudeMcpFile(this.deps.paths, origin);
  }

  /**
   * Change one server in Claude Code's config (`target`), or remove it (null). The origin's folder
   * comes from the caller, so a server in a folder is written only where this host's own read found it.
   */
  async write(
    origin: ClaudeMcpOrigin,
    name: string,
    target: ClaudeMcpTarget | null,
  ): Promise<void> {
    this.refresh();
    const inFolder = origin.file === 'project' || origin.file === 'mcpjson';
    const reported = this.read.some(
      (e) => e.name === name && e.origin.file === origin.file && e.origin.folder === origin.folder,
    );
    if (inFolder && !reported) {
      throw new ClaudeMcpWriteError(
        `${name} in ${origin.folder ?? 'no folder'} is not one of the servers this host read from Claude Code's config`,
      );
    }
    await writeClaudeMcp(this.deps.paths, origin, name, target);
    this.refresh();
  }

  /**
   * Read again when Claude Code's config changes. Claude Code rewrites its
   * global config constantly, so changes are coalesced into one read and
   * compared by content.
   */
  watch(): () => void {
    const files = new Set(
      [this.deps.paths.settings, this.deps.paths.global].map((p) => basename(p)),
    );
    const dirs = new Set([this.deps.paths.settings, this.deps.paths.global].map((p) => dirname(p)));
    const watchers = [...dirs].flatMap((dir) => {
      try {
        return [
          watchDir(dir, { persistent: false }, (_event, file) => {
            if (file === null || !files.has(String(file)) || this.pending !== undefined) return;
            this.pending = setTimeout(() => {
              this.pending = undefined;
              this.refresh();
            }, 200);
          }),
        ];
      } catch (err) {
        this.deps.logger.warn({ dir, err: String(err) }, 'Claude config directory not watched');
        return [];
      }
    });
    return () => {
      clearTimeout(this.pending);
      for (const w of watchers) w.close();
    };
  }
}
