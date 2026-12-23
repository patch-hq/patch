// Which folders' own settings, hooks, skills and instructions a chat loads (spec/04 § Folder trust).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { SettingSource } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { writeFileAtomicSync } from './atomicWrite.js';
import { expandHome } from './expandHome.js';
import type { SdkBackend, SdkRunOptions } from './sdkBackend.js';

const TrustFile = z.object({ folders: z.array(z.string().min(1)) }).strict();

export class FolderTrust {
  private readonly path: string;
  private readonly scratch: string;
  /** Real paths. */
  private readonly listed: Set<string>;
  /** Worktrees git has confirmed, by their `.git` file as it then was; asked once, not per state frame. */
  private readonly confirmed = new Set<string>();
  private readonly listeners: (() => void)[] = [];

  /** `inUse` seeds the list the first time: what this host was already working in stays trusted. */
  constructor(patchHome: string, inUse: () => string[] = () => []) {
    this.path = join(patchHome, 'trusted-folders.json');
    this.scratch = join(patchHome, 'threads');
    if (existsSync(this.path)) {
      this.listed = new Set(readTrustFile(this.path));
    } else {
      this.listed = new Set(inUse().map(realOrResolved));
      this.save();
    }
  }

  isTrusted(folder: string): boolean {
    const real = realIfPresent(folder);
    if (real === undefined) return false;
    const scratch = realOrResolved(this.scratch);
    const shared = sharedFolders();
    return upward(real).some(
      (dir) =>
        dir === scratch ||
        (this.listed.has(dir) && (dir === real || !shared.has(dir))) ||
        this.isListedWorktree(dir),
    );
  }

  /** A folder that is there and whose own files are not loaded; a missing one has none to ask about. */
  isUntrusted(folder: string): boolean {
    return realIfPresent(folder) !== undefined && !this.isTrusted(folder);
  }

  /** Called after the list changes. */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** What an agent process in `folder` is started with; undefined is everything, the folder's own included. */
  settingSources(folder: string): SettingSource[] | undefined {
    return this.isTrusted(folder) ? undefined : ['user'];
  }

  trust(folder: string): void {
    this.listed.add(realpathSync.native(expandHome(folder)));
    this.save();
    this.changed();
  }

  /** Takes the folder off the list. It stays trusted while a folder above it is listed. */
  untrust(folder: string): boolean {
    const removed = this.listed.delete(realOrResolved(expandHome(folder)));
    if (removed) {
      this.confirmed.clear();
      this.save();
      this.changed();
    }
    return removed;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private save(): void {
    writeFileAtomicSync(this.path, JSON.stringify({ folders: [...this.listed] }, null, 2));
  }

  /** The `.git` file only says which repository to ask; a listed one has to name the folder itself. */
  private isListedWorktree(dir: string): boolean {
    const dotGit = join(dir, '.git');
    const file = statSync(dotGit, { throwIfNoEntry: false });
    if (!file?.isFile()) return false;
    const key = `${dir}\0${file.ino}\0${file.mtimeMs}\0${file.ctimeMs}`;
    if (this.confirmed.has(key)) return true;
    const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
    if (gitDir === undefined) return false;
    const common = dirname(dirname(resolve(dir, gitDir.trim())));
    const repo = realOrResolved(basename(common) === '.git' ? dirname(common) : common);
    if (!this.listed.has(repo) || !existsSync(join(common, 'HEAD'))) return false;
    const listed = listWorktrees(repo).some((worktree) => realOrResolved(worktree) === dir);
    if (listed) this.confirmed.add(key);
    return listed;
  }
}

/** Every run and process, chat or one-off, is told what its folder lets it load. */
export function withFolderTrust(backend: SdkBackend, trust: FolderTrust): SdkBackend {
  const told = (opts: SdkRunOptions): SdkRunOptions => {
    const settingSources = opts.settingSources ?? trust.settingSources(opts.cwd);
    return settingSources === undefined ? opts : { ...opts, settingSources };
  };
  return {
    run: (opts) => backend.run(told(opts)),
    openChatSession: (opts) => backend.openChatSession(told(opts)),
  };
}

/** Whether a process started with these setting sources loads its folder's own files. */
export function loadsProject(sources: readonly string[] | undefined): boolean {
  return sources === undefined || sources.includes('project');
}

/** The folder whose own files a run loads; undefined when it loads none. */
export function projectFolder(run: {
  cwd: string;
  settingSources?: readonly string[] | undefined;
}): string | undefined {
  return loadsProject(run.settingSources) ? run.cwd : undefined;
}

/**
 * The home folder, everything above it, and the temp folders. Listing one trusts that folder alone:
 * what is beneath it is whatever anyone or anything put there.
 */
function sharedFolders(): Set<string> {
  return new Set([
    ...upward(realOrResolved(homedir())),
    realOrResolved(tmpdir()),
    realOrResolved('/tmp'),
  ]);
}

/** `dir`, then each folder above it. */
export function upward(dir: string): string[] {
  const parent = dirname(dir);
  return parent === dir ? [dir] : [dir, ...upward(parent)];
}

/** Every worktree a trusted repository lists. */
function listWorktrees(repo: string): string[] {
  return execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

function readTrustFile(path: string): string[] {
  try {
    return TrustFile.parse(JSON.parse(readFileSync(path, 'utf8'))).folders;
  } catch (err) {
    throw new Error(`${path} cannot be read as the trusted folder list: ${(err as Error).message}`);
  }
}

function realIfPresent(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw err;
  }
}

function realOrResolved(path: string): string {
  return realIfPresent(path) ?? resolve(path);
}
