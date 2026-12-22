import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

/**
 * Write beside the target, fsync, then rename over it, so a concurrent reader
 * sees the whole old file or the whole new one, never a torn one. The temp name
 * is fixed per target: a crash leaves at most one leftover, which the next
 * write replaces, and a failed write removes its own. The file is its owner's
 * alone; a caller rewriting the user's own file passes the mode it had.
 */
export function writeFileAtomicSync(path: string, data: string | Buffer, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.patch-tmp`;
  try {
    writeFileSync(tmp, data, { mode });
    const fd = openSync(tmp, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
