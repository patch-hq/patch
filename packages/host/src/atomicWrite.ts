import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Write beside the target, fsync, then rename over it, so a concurrent reader
 * sees the whole old file or the whole new one, never a torn one.
 */
export function writeFileAtomicSync(path: string, data: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.patch-tmp-${process.pid}`;
  writeFileSync(tmp, data, { mode: 0o644 });
  const fd = openSync(tmp, 'r');
  fsyncSync(fd);
  closeSync(fd);
  renameSync(tmp, path);
}
