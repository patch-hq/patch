// Which folders' own settings, hooks, skills and instructions a chat loads (spec/04 § Folder trust).

import {
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { SettingSource } from '@anthropic-ai/claude-agent-sdk';
import type { Logger } from 'pino';
import { z } from 'zod';
import { writeFileAtomicSync } from './atomicWrite.js';
import { expandHome } from './expandHome.js';
import { FolderConfigHolds } from './folderConfig.js';
import { chatTokenSecretPath } from './localKey.js';
import type { SdkBackend, SdkRunOptions } from './sdkBackend.js';
import { worktreeListSync } from './safeGit.js';

/** What a project folder keeps that a trusted host loads: a file or folder of each of these is config. */
const PROJECT_CONFIG = [
  '.mcp.json',
  '.claude',
  '.codex',
  '.gemini',
  'CLAUDE.md',
  'AGENTS.md',
  'GEMINI.md',
];

const TrustFile = z.object({ folders: z.array(z.string().min(1)) }).strict();

export class FolderTrust {
  private readonly path: string;
  private readonly scratch: string;
  private readonly askedPath: string;
  /** Real paths. */
  private readonly listed: Set<string>;
  /** Worktrees git has confirmed, by their `.git` file as it then was, with their repository; asked once, not per state frame. */
  private readonly confirmed = new Map<string, string>();
  private readonly listeners: (() => void)[] = [];
  private readonly holds: FolderConfigHolds;

  /** The list on disk could not be read; it is set aside before anything is written over it. */
  private damaged = false;

  /**
   * `inUse` seeds the list the first time: what this host was already working in stays trusted. That it has been
   * is kept in a file named as a copy of a key, which a chat's agent is kept out of (keyGuard.ts), or removing
   * the list would have every folder in use trusted at the next start.
   */
  constructor(
    patchHome: string,
    private readonly logger: Logger,
    inUse: () => string[] = () => [],
  ) {
    this.path = join(patchHome, 'trusted-folders.json');
    this.scratch = join(patchHome, 'threads');
    this.askedPath = join(patchHome, 'trust-asked.json');
    this.listed = new Set();
    this.holds = new FolderConfigHolds(join(patchHome, 'folder-config-holds.json'), logger, () =>
      this.changed(),
    );
    // lstat, so a link to nothing is a list that cannot be read rather than no list.
    const seeded = `${chatTokenSecretPath(patchHome)}.folders-seeded`;
    const isFirst = !existsSync(seeded);
    if (isFirst) writeFileAtomicSync(seeded, '');
    if (lstatSync(this.path, { throwIfNoEntry: false }) === undefined) {
      if (isFirst) this.listed = new Set(inUse().map(realOrResolved));
      else logger.error({ path: this.path }, `${this.path} is gone: no folder is trusted.`);
      this.save();
      return;
    }
    try {
      this.listed = new Set(readTrustFile(this.path));
    } catch (err) {
      this.damaged = true;
      logger.error(
        { err, path: this.path },
        `${this.path} cannot be read as the trusted folder list: no folder on it is trusted. The file is left as it is.`,
      );
    }
  }

  /**
   * Whether the folder holds settings, hooks, skills, instructions or MCP servers that trust would load, so
   * that asking about it means something (spec/04 § Folder trust).
   */
  hasConfig(folder: string): boolean {
    const real = realIfPresent(folder);
    return (
      real !== undefined &&
      PROJECT_CONFIG.some(
        (name) => lstatSync(join(real, name), { throwIfNoEntry: false }) !== undefined,
      )
    );
  }

  /** Whether a person has been asked about the folder, whichever way they answered. */
  wasAsked(folder: string): boolean {
    const real = realIfPresent(folder);
    return real !== undefined && this.asked().has(real);
  }

  markAsked(folder: string): void {
    const real = realIfPresent(folder);
    if (real === undefined) return;
    writeFileAtomicSync(this.askedPath, JSON.stringify({ folders: [...this.asked(), real] }));
  }

  private asked(): Set<string> {
    if (!existsSync(this.askedPath)) return new Set();
    try {
      return new Set(TrustFile.parse(JSON.parse(readFileSync(this.askedPath, 'utf8'))).folders);
    } catch (err) {
      // Asking again is the safe way to be wrong.
      this.logger.error(
        { err, path: this.askedPath },
        'the folders a person was asked about could not be read',
      );
      return new Set();
    }
  }

  /** The folders listed, as real paths, for Settings. */
  list(): string[] {
    return [...this.listed];
  }

  isTrusted(folder: string): boolean {
    const real = realIfPresent(folder);
    return real !== undefined && this.grants(real) && !this.holds.held(upward(real));
  }

  /** Restricted work starts in `folder`, or is found running there; call what is returned once it has ended. */
  outsideWork(folder: string): () => void {
    return this.holds.begin([realOrResolved(folder), ...this.listed].flatMap(upward));
  }

  /** Whether the folder is trusted, and taking it off the list would end that. */
  canUntrust(folder: string): boolean {
    const real = realIfPresent(folder);
    if (real === undefined || !this.listed.has(real) || this.grants(real, real)) return false;
    return this.isTrusted(folder);
  }

  /** Whether the real path is trusted, by the list as it would be without `without`. */
  private grants(real: string, without?: string): boolean {
    const has = (dir: string): boolean => dir !== without && this.listed.has(dir);
    const scratch = realOrResolved(this.scratch);
    const shared = sharedFolders();
    return upward(real).some(
      (dir) =>
        dir === scratch ||
        (has(dir) && (dir === real || !shared.has(dir))) ||
        this.isListedWorktree(dir, has),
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
    const real = realpathSync.native(expandHome(folder));
    const added = !this.listed.has(real);
    this.listed.add(real);
    try {
      this.save();
    } catch (err) {
      if (added) this.listed.delete(real);
      throw err;
    }
    this.holds.accept(upward(real));
    this.changed();
  }

  /** Takes the folder off the list. It stays trusted while a folder above it is listed. */
  untrust(folder: string): boolean {
    const real = realOrResolved(expandHome(folder));
    if (!this.listed.delete(real)) return false;
    try {
      this.save();
    } catch (err) {
      this.listed.add(real);
      throw err;
    }
    this.confirmed.clear();
    this.changed();
    return true;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private save(): void {
    if (this.damaged) this.keepCopy();
    writeFileAtomicSync(this.path, JSON.stringify({ folders: [...this.listed] }, null, 2));
    this.damaged = false;
  }

  /**
   * Keeps a list that could not be read, under another name, for the person to recover. The original
   * stays until the write replaces it.
   */
  private keepCopy(): void {
    const kept = `${this.path}.unreadable-${Date.now()}`;
    const dangling =
      lstatSync(this.path).isSymbolicLink() &&
      statSync(this.path, { throwIfNoEntry: false }) === undefined;
    // A link to nothing has no content to copy: what there is to keep is where it pointed.
    if (dangling) symlinkSync(readlinkSync(this.path), kept);
    else copyFileSync(this.path, kept);
    this.logger.error(
      { path: this.path, kept },
      `The unreadable trusted folder list was kept as ${kept}; a new ${this.path} is being written.`,
    );
  }

  /** The `.git` file only says which repository to ask; a listed one has to name the folder itself. */
  private isListedWorktree(dir: string, has: (repo: string) => boolean): boolean {
    const dotGit = join(dir, '.git');
    const file = statSync(dotGit, { throwIfNoEntry: false });
    if (!file?.isFile()) return false;
    const key = `${dir}\0${file.ino}\0${file.mtimeMs}\0${file.ctimeMs}`;
    const known = this.confirmed.get(key);
    if (known !== undefined) return has(known);
    const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
    if (gitDir === undefined) return false;
    const common = dirname(dirname(resolve(dir, gitDir.trim())));
    const repo = realOrResolved(basename(common) === '.git' ? dirname(common) : common);
    if (!has(repo) || !existsSync(join(common, 'HEAD'))) return false;
    const listed = listWorktrees(repo).some((worktree) => realOrResolved(worktree) === dir);
    if (listed) this.confirmed.set(key, repo);
    return listed;
  }
}

/**
 * Every run and process, chat or one-off, is told what its folder lets it load, at its start and while it
 * runs, and a restricted process is watched for what it leaves in the folders others load from.
 */
export function withFolderTrust(backend: SdkBackend, trust: FolderTrust): SdkBackend {
  const told = (opts: SdkRunOptions): SdkRunOptions => {
    const settingSources = opts.settingSources ?? trust.settingSources(opts.cwd);
    if (!loadsProject(settingSources)) return { ...opts, settingSources };
    return { ...opts, folderHeld: () => !trust.isTrusted(opts.cwd) };
  };
  return {
    run: (opts) => backend.run(told(opts)),
    async openChatSession(opts) {
      if (opts.patchHomeOnly === undefined) return backend.openChatSession(told(opts));
      const ended = trust.outsideWork(opts.cwd);
      try {
        const session = await backend.openChatSession(told(opts));
        const subscribe = session.onEvent.bind(session);
        session.onEvent = (handler) =>
          subscribe((event) => {
            if (event.type === 'exited') ended();
            return handler(event);
          });
        return session;
      } catch (err) {
        ended();
        throw err;
      }
    },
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
  return worktreeListSync(repo)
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
