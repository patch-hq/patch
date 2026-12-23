// The only way the host runs git in a folder it did not create. A repository's
// own config names programs that git will run, so every route to one is closed
// here for the commands in `GitCommand`. Check a new command against
// `git help config` before adding it.
//
// Filter drivers cannot be switched off as a class, and even the user's own
// (git-lfs) obey settings in the repository. The host therefore runs none, from
// any config scope: a file that needs one may read as changed.

import { execFile, execFileSync } from 'node:child_process';

export type GitCommand = 'cat-file' | 'config' | 'rev-list' | 'rev-parse' | 'status' | 'worktree';

export interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

const MAX_BUFFER = 64 * 1024 * 1024;

const OVERRIDES = ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

const FILTER_KEYS = '^filter\\..*\\.(clean|smudge|process|required)$';

function hardenedEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // No index refresh on the side, so no hook event.
    GIT_OPTIONAL_LOCKS: '0',
    // A partial clone fetches missing objects through whatever transport its config names.
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    PATCH_GIT_EMPTY: '',
  };
}

function exec(folder: string, args: string[], maxBuffer: number): Promise<GitResult> {
  const env = hardenedEnv();
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', folder, ...OVERRIDES, ...args],
      { env, encoding: 'buffer', maxBuffer },
      (err, stdout, stderr) => {
        if (err === null) return resolve({ code: 0, stdout, stderr: stderr.toString() });
        const { code } = err as { code?: number | string };
        if (typeof code === 'number') {
          return resolve({ code, stdout, stderr: stderr.toString() });
        }
        reject(new Error(`git failed in ${folder}: ${err.message}`));
      },
    );
  });
}

/** `--config-env` rather than `-c`: a driver name may contain `=`. */
async function withoutFilters(folder: string): Promise<string[]> {
  const r = await exec(
    folder,
    ['config', '-z', '--name-only', '--get-regexp', FILTER_KEYS],
    MAX_BUFFER,
  );
  // 1: no key matched.
  if (r.code > 1) throw new Error(`git config in ${folder}: ${r.stderr.trim()}`);
  return r.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((key) => `--config-env=${key}=PATCH_GIT_EMPTY`);
}

/** Run git in `folder`. A non-zero exit is a result; failing to run at all throws. */
export async function git(
  folder: string,
  [command, ...args]: [GitCommand, ...string[]],
  maxBuffer = MAX_BUFFER,
): Promise<GitResult> {
  // A submodule's work tree has its own config, which `status` would run under.
  const own = command === 'status' ? ['--ignore-submodules=dirty'] : [];
  return exec(folder, [...(await withoutFilters(folder)), command, ...own, ...args], maxBuffer);
}

/** `git`, for callers to whom any non-zero exit is an error. */
export async function gitOutput(folder: string, args: [GitCommand, ...string[]]): Promise<string> {
  const r = await git(folder, args);
  if (r.code !== 0) throw new Error(`git ${args[0]} in ${folder}: ${r.stderr.trim()}`);
  return r.stdout.toString('utf8');
}

/**
 * The repository's worktrees, for the one caller that cannot wait. Listing them reads no work tree,
 * so no filter driver is involved and none has to be looked up first.
 */
export function worktreeListSync(folder: string): string {
  return execFileSync('git', ['-C', folder, ...OVERRIDES, 'worktree', 'list', '--porcelain'], {
    env: hardenedEnv(),
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
  });
}
