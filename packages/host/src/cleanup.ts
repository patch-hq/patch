// Startup cleanup (`cleanupPeriodDays`, shared setting). Mirrors Claude Code's
// own `cleanupPeriodDays`, but covers only what Patch owns: its chat logs and
// the git worktrees its chats leave behind, wherever they live (.claude/worktrees,
// /tmp, ~/wt ...). Worktrees are 1-12 GB each, so they use a much shorter idle
// cutoff than chat logs.
//
// NO FALLBACK: a worktree is removed only when every check positively says it
// is safe. A git error, an unreadable directory or an unexpected output means
// "leave it and log it", never "assume clean".

import { eachInSlices } from './slices.js';
import { statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Logger } from 'pino';
import { isInsideGitWorkTree } from './git-presence.js';
import { gitOutput } from './safeGit.js';

export const DAY_MS = 86_400_000;

/** A worktree idle this long (and clean, pushed, and not in use) is removed. */
export const WORKTREE_IDLE_DAYS = 3;

export function cutoffMs(now: number, periodDays: number): number {
  return now - periodDays * DAY_MS;
}

export interface AgentWorktree {
  /** The repo's main work tree. */
  repo: string;
  path: string;
}

/**
 * Every linked worktree of the repo containing `folder`, wherever it lives.
 * The repo's own main work tree is never listed. Missing directories are
 * pruned first so they do not show up as failed checks.
 */
export async function listAgentWorktrees(folder: string): Promise<AgentWorktree[]> {
  // Ask the disk first: on a Mac without the developer tools, running git at
  // all raises the system install dialog.
  if (!isInsideGitWorkTree(folder)) throw new Error('not a git work tree');
  const common = (
    await gitOutput(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  ).trim();
  const repo = resolve(common, '..');
  await gitOutput(repo, ['worktree', 'prune']);
  const out = await gitOutput(repo, ['worktree', 'list', '--porcelain']);
  const found: AgentWorktree[] = [];
  let first = true;
  for (const line of out.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const path = line.slice('worktree '.length);
    if (first) {
      first = false; // the main work tree
      continue;
    }
    found.push({ repo, path });
  }
  return found;
}

/** Newest mtime among the worktree's own git bookkeeping and its directory. */
async function lastActivityMs(wt: AgentWorktree): Promise<number> {
  const gitDir = (
    await gitOutput(wt.path, ['rev-parse', '--path-format=absolute', '--git-dir'])
  ).trim();
  let newest = statSync(wt.path).mtimeMs;
  for (const f of ['HEAD', 'index', 'logs/HEAD']) {
    try {
      newest = Math.max(newest, statSync(join(gitDir, f)).mtimeMs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  return newest;
}

/** True when the worktree has uncommitted changes (untracked files included). */
async function isDirty(path: string): Promise<boolean> {
  return (await gitOutput(path, ['status', '--porcelain', '--untracked-files=all'])).trim() !== '';
}

/** True when HEAD holds any commit that no remote-tracking ref contains. */
async function hasUnpushed(path: string): Promise<boolean> {
  return (
    (await gitOutput(path, ['rev-list', '-n', '1', 'HEAD', '--not', '--remotes'])).trim() !== ''
  );
}

export interface WorktreeSweepResult {
  removed: string[];
  kept: Array<{ path: string; reason: string }>;
}

/** True when `path` is `dir` or inside it. */
function within(path: string, dir: string): boolean {
  const d = resolve(dir);
  const p = resolve(path);
  return p === d || p.startsWith(d + sep);
}

/**
 * Remove worktrees untouched for `cutoff` that are clean and fully pushed
 * (or merged: their HEAD is contained in a remote branch). `folders` are the
 * distinct chat folders; each is mapped to its repo once. `inUse` are folders
 * of chats that have not ended (running, or recently active): a worktree that
 * is or contains one is kept. Never forces: `git worktree remove` itself
 * refuses a dirty or locked tree.
 */
export async function sweepAgentWorktrees(opts: {
  folders: Iterable<string>;
  cutoff: number;
  /** Folders chats work in. A function is asked at the moment of each decision, so a chat that began a turn during the sweep is seen. */
  inUse?: Iterable<string> | (() => Iterable<string>);
  logger: Logger;
}): Promise<WorktreeSweepResult> {
  // Many chats share a folder: each distinct one is checked once, not once per chat.
  const inUseNow = (): string[] => [
    ...new Set(typeof opts.inUse === 'function' ? opts.inUse() : (opts.inUse ?? [])),
  ];
  const result: WorktreeSweepResult = { removed: [], kept: [] };
  const seen = new Set<string>();
  await eachInSlices(new Set(opts.folders), async (folder) => {
    let worktrees: AgentWorktree[];
    try {
      worktrees = await listAgentWorktrees(folder);
    } catch (err) {
      // A folder that is not a git repo (or is gone) has no worktrees to sweep.
      opts.logger.debug({ folder, err: String(err) }, 'cleanup: not a git folder, skipped');
      return;
    }
    for (const wt of worktrees) {
      if (seen.has(wt.path)) continue;
      seen.add(wt.path);
      try {
        if (inUseNow().some((f) => within(f, wt.path))) {
          result.kept.push({ path: wt.path, reason: 'chat still active' });
        } else if ((await lastActivityMs(wt)) > opts.cutoff) {
          result.kept.push({ path: wt.path, reason: 'recent' });
        } else if (await isDirty(wt.path)) {
          result.kept.push({ path: wt.path, reason: 'uncommitted changes' });
        } else if (await hasUnpushed(wt.path)) {
          result.kept.push({ path: wt.path, reason: 'unpushed commits' });
        } else {
          // The checks above awaited: ask again, last, so a chat that started in the meantime keeps its tree.
          if (inUseNow().some((f) => within(f, wt.path))) {
            result.kept.push({ path: wt.path, reason: 'chat still active' });
            continue;
          }
          // From inside it, so the filters switched off are the ones its own config defines.
          await gitOutput(wt.path, ['worktree', 'remove', wt.path]);
          result.removed.push(wt.path);
          opts.logger.info({ path: wt.path }, 'cleanup: removed stale worktree');
        }
      } catch (err) {
        result.kept.push({ path: wt.path, reason: `check failed: ${String(err)}` });
        opts.logger.warn({ path: wt.path, err: String(err) }, 'cleanup: worktree left in place');
      }
    }
  });
  return result;
}
