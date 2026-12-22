// What git says about a path: its content at HEAD (the change view's baseline)
// and which paths under a root differ from HEAD (the tree's marks).

import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { contentVersion, HOST_FILE_MAX_BYTES, HostFileError, isUtf8Text } from './errors.js';

/** The marks stop here; a tree with more changes than this is a checkout, not an edit. */
export const STATUS_MAX_PATHS = 20_000;

interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

function git(cwd: string, args: string[], maxBuffer: number): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, encoding: 'buffer', maxBuffer }, (err, stdout, stderr) => {
      if (err === null) return resolve({ code: 0, stdout, stderr: stderr.toString() });
      const e = err as NodeJS.ErrnoException & { code?: number | string };
      if (typeof e.code === 'number') {
        return resolve({ code: e.code, stdout, stderr: stderr.toString() });
      }
      reject(new HostFileError('internal', `git failed in ${cwd}: ${err.message}`));
    });
  });
}

const NO_BASELINE =
  /not a git repository|does not exist in 'HEAD'|exists on disk, but not in|unknown revision|bad revision|ambiguous argument 'HEAD'|invalid object name 'HEAD'|path '.*' does not exist/;

export interface Head {
  hasBaseline: boolean;
  content?: string;
  version?: string;
}

export async function head(path: string): Promise<Head> {
  const r = await git(dirname(path), ['show', `HEAD:./${basename(path)}`], HOST_FILE_MAX_BYTES + 1);
  if (r.code !== 0) {
    if (NO_BASELINE.test(r.stderr)) return { hasBaseline: false };
    throw new HostFileError('internal', `git show ${path}: ${r.stderr.trim()}`);
  }
  if (r.stdout.length > HOST_FILE_MAX_BYTES) {
    throw new HostFileError('too_large', `${path} at HEAD is over ${HOST_FILE_MAX_BYTES} bytes`);
  }
  if (!isUtf8Text(r.stdout)) throw new HostFileError('binary', `${path} at HEAD is not UTF-8 text`);
  return {
    hasBaseline: true,
    content: r.stdout.toString('utf8'),
    version: contentVersion(r.stdout),
  };
}

export interface Status {
  repo: boolean;
  changed: string[];
  truncated: boolean;
}

/** Paths under `root` that differ from HEAD: modified, added or untracked, as absolute paths. */
export async function status(root: string, max = STATUS_MAX_PATHS): Promise<Status> {
  const top = await git(root, ['rev-parse', '--show-toplevel'], 1 << 16);
  if (top.code !== 0) {
    if (/not a git repository/.test(top.stderr))
      return { repo: false, changed: [], truncated: false };
    throw new HostFileError('internal', `git rev-parse in ${root}: ${top.stderr.trim()}`);
  }
  const [toplevel, realRoot] = await Promise.all([
    realpath(top.stdout.toString('utf8').trim()),
    realpath(root),
  ]);
  const r = await git(
    root,
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'],
    256 * 1024 * 1024,
  );
  if (r.code !== 0)
    throw new HostFileError('internal', `git status in ${root}: ${r.stderr.trim()}`);
  const changed: string[] = [];
  const fields = r.stdout.toString('utf8').split('\0');
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    if (f.length < 4) continue;
    // A rename or copy carries its source as the next field.
    if (f[0] === 'R' || f[0] === 'C' || f[1] === 'R' || f[1] === 'C') i++;
    if (changed.length === max) return { repo: true, changed, truncated: true };
    changed.push(join(root, relative(realRoot, join(toplevel, f.slice(3)))));
  }
  return { repo: true, changed, truncated: false };
}
