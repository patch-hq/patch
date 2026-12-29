// How a person at the server's machine shows they are its administrator (spec/10 § Local credentials).
//
// An agent may run as the server's own user, and can then read and write whatever the server can. It
// cannot make a file in a folder only root writes to. So whoever asks for recovery picks a code, has
// root make an empty file named after its hash, and shows the server the code. The file's name gives the
// code away to nobody. The file stays until the machine starts, so its age says whether it still vouches:
// for one recovery, and not for long.

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

/** A folder only `uid` can make a file in. */
export interface AdministratorsFolder {
  dir: string;
  uid: number;
}

const ROOTS_FOLDER: AdministratorsFolder = { dir: '/var/run', uid: 0 };

const vouchingFile = (code: string, { dir }: AdministratorsFolder): string =>
  join(dir, `patch-recover-${createHash('sha256').update(code).digest('hex')}`);

/** How long after the administrator made it a file vouches. */
const VOUCHES_FOR_MS = 5 * 60 * 1000;

/** Whether this machine's administrator made the file that goes with `code`, just now and after `lastUsedAt`. */
export function administratorVouches(
  code: string,
  lastUsedAt: number,
  folder = ROOTS_FOLDER,
): boolean {
  const file = lstatSync(vouchingFile(code, folder), { throwIfNoEntry: false });
  return (
    file?.uid === folder.uid && file.mtimeMs > Math.max(lastUsedAt, Date.now() - VOUCHES_FOR_MS)
  );
}

/** Has the administrator vouch for a new code, and returns it. `sudo` asks for the password on the terminal. */
export function askAdministrator(folder = ROOTS_FOLDER): string {
  const code = randomBytes(32).toString('hex');
  const touch = ['touch', vouchingFile(code, folder)];
  const [program, ...args] = process.getuid?.() === folder.uid ? touch : ['sudo', ...touch];
  const { status, error } = spawnSync(program!, args, { stdio: 'inherit' });
  if (status === 0) return code;
  throw new Error(
    `this needs the machine's administrator (${error?.message ?? `${program} was refused`}). Run it as a user who can use sudo, or as root.`,
  );
}
