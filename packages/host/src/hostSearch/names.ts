// Name search: the files under a root, listed once per surface session and
// ranked against each keystroke. The list is never kept beyond its session —
// agents also write through a shell, so a long-lived one would go stale unseen.

import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { rankPaths } from './fuzzy.js';
import { RG_COMMON_ARGS, rgPath } from './rg.js';

/** How many paths a name search answers with. */
export const NAME_RESULTS = 100;

/** A host keeps this many name-search sessions; the oldest is dropped for a new one. */
export const MAX_NAME_INDEXES = 4;

/** The most paths a listing keeps; past it rg is stopped and the list is reported as cut short. */
export const MAX_LISTED_PATHS = 200_000;
/** How long a listing may run before rg is stopped. */
export const LIST_TIMEOUT_MS = 30_000;

/** Folders in a macOS home whose first read raises a permission prompt. */
const MAC_PROTECTED = ['Library', 'Pictures', 'Music', 'Movies', '.Trash'];

export interface NameIndex {
  root: string;
  paths: readonly string[];
  lower: readonly string[];
  /** The listing stopped at a limit: names beyond it cannot be found. */
  capped: boolean;
}

export interface Listing {
  paths: string[];
  capped: boolean;
}

export interface ListOptions {
  max?: number;
  timeoutMs?: number;
  /** The user's home, for the macOS protected folders; defaults to this host's. */
  home?: string;
  platform?: NodeJS.Platform;
}

/** Globs leaving out the protected folders of `home` that sit under `root`, unless `root` is inside one. */
export function protectedGlobs(root: string, home: string, platform: NodeJS.Platform): string[] {
  if (platform !== 'darwin') return [];
  const globs: string[] = [];
  for (const name of MAC_PROTECTED) {
    const rel = relative(root, join(home, name));
    // Only a folder strictly below the root is in the way; one the root is inside is being asked for.
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) globs.push('--glob', `!/${rel}`);
  }
  return globs;
}

/** `rg --files` under `root`: every file the search would look at, relative to it. */
export function listFiles(
  root: string,
  onSpawn: (kill: () => void) => void,
  opts: ListOptions = {},
): Promise<Listing> {
  const max = opts.max ?? MAX_LISTED_PATHS;
  const globs = protectedGlobs(root, opts.home ?? homedir(), opts.platform ?? process.platform);
  return new Promise((resolve, reject) => {
    const child = spawn(rgPath, ['--files', ...RG_COMMON_ARGS, ...globs], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let capped = false;
    let timedOut = false;
    const stop = (): void => {
      capped = true;
      child.kill();
    };
    onSpawn(() => child.kill());
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, opts.timeoutMs ?? LIST_TIMEOUT_MS);
    const decoder = new StringDecoder('utf8');
    const paths: string[] = [];
    let pending = '';
    child.stdout.on('data', (buf: Buffer) => {
      if (capped) return;
      const lines = (pending + decoder.write(buf)).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        if (paths.length >= max) return stop();
        paths.push(line);
      }
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      pending += decoder.end();
      if (pending && !capped) paths.push(pending);
      if (timedOut && paths.length === 0) {
        reject(new Error(`rg --files under ${root} timed out`));
      } else if (capped) {
        resolve({ paths, capped });
      } else if (signal === null && code !== null && code > 2) {
        // 1 is "nothing to list"; 2 is rg reporting directories it could not read, with the rest still listed.
        reject(new Error(`rg --files exited ${code}`));
      } else if (code === 2 && paths.length === 0) {
        reject(new Error(`rg --files could not read ${root}`));
      } else resolve({ paths, capped });
    });
  });
}

export function buildIndex(root: string, { paths, capped }: Listing): NameIndex {
  return { root, paths, lower: paths.map((p) => p.toLowerCase()), capped };
}

export function searchNames(
  index: NameIndex,
  query: string,
): { files: string[]; truncated: boolean } {
  const { best, matched } = rankPaths(index.lower, query, NAME_RESULTS);
  return {
    files: best.map((r) => index.paths[r.index]!),
    truncated: index.capped || matched > best.length,
  };
}
