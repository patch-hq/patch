// Node only: the one place a state folder is made private to the user that owns it.

import { chmodSync, mkdirSync, statSync } from 'node:fs';

/**
 * Creates `path` readable by its owner alone, or tightens it when it already
 * exists looser. Everything beneath is unreachable to other users through this
 * mode, so nothing below it needs its own. Throws when the folder cannot be
 * made private. Windows has no modes: a profile folder is private by its ACL.
 */
export function privateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o700);
}
