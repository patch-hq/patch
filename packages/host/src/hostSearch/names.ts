// Name search: the files under a root, listed once per surface session and
// ranked against each keystroke. The list is never kept beyond its session —
// agents also write through a shell, so a long-lived one would go stale unseen.

import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { rankPaths } from './fuzzy.js';
import { RG_COMMON_ARGS, rgPath } from './rg.js';

/** How many paths a name search answers with. */
export const NAME_RESULTS = 100;

/** A host keeps this many name-search sessions; the oldest is dropped for a new one. */
export const MAX_NAME_INDEXES = 4;

export interface NameIndex {
  root: string;
  paths: readonly string[];
  lower: readonly string[];
}

/** `rg --files` under `root`: every file the search would look at, relative to it. */
export function listFiles(root: string, onSpawn: (kill: () => void) => void): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(rgPath, ['--files', ...RG_COMMON_ARGS], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    onSpawn(() => child.kill());
    const decoder = new StringDecoder('utf8');
    const paths: string[] = [];
    let pending = '';
    child.stdout.on('data', (buf: Buffer) => {
      const lines = (pending + decoder.write(buf)).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) if (line) paths.push(line);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      pending += decoder.end();
      if (pending) paths.push(pending);
      // 1 is "nothing to list"; 2 is rg reporting directories it could not read, with the rest still listed.
      if (signal === null && code !== null && code > 2) {
        reject(new Error(`rg --files exited ${code}`));
      } else if (code === 2 && paths.length === 0) {
        reject(new Error(`rg --files could not read ${root}`));
      } else resolve(paths);
    });
  });
}

export function buildIndex(root: string, paths: string[]): NameIndex {
  return { root, paths, lower: paths.map((p) => p.toLowerCase()) };
}

export function searchNames(
  index: NameIndex,
  query: string,
): { files: string[]; truncated: boolean } {
  const { best, matched } = rankPaths(index.lower, query, NAME_RESULTS);
  return { files: best.map((r) => index.paths[r.index]!), truncated: matched > best.length };
}
