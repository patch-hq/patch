import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { gzipSync } from 'node:zlib';

export const DAEMON_LOG_MAX_BYTES = 10 * 1024 * 1024;
export const DAEMON_LOG_GENERATIONS = 7;

export interface RotateOptions {
  maxBytes?: number;
  /** Old copies kept: `<path>.1` plain, `<path>.2.gz` and older gzipped. */
  generations?: number;
}

/**
 * Cap a log something else holds open (launchd / systemd append to it, so it
 * cannot be renamed away): the current contents are copied to `<path>.1`, older
 * copies move up one place and are gzipped, the one past the last is dropped,
 * and the file is truncated in place. Returns whether it rotated.
 */
export function rotateLog(path: string, opts: RotateOptions = {}): boolean {
  const maxBytes = opts.maxBytes ?? DAEMON_LOG_MAX_BYTES;
  const generations = opts.generations ?? DAEMON_LOG_GENERATIONS;
  if (!existsSync(path) || statSync(path).size <= maxBytes) return false;
  const gz = (n: number) => `${path}.${n}.gz`;
  rmSync(gz(generations), { force: true });
  for (let n = generations - 1; n >= 2; n--) {
    if (existsSync(gz(n))) renameSync(gz(n), gz(n + 1));
  }
  if (existsSync(`${path}.1`)) {
    if (generations >= 2) writeFileSync(gz(2), gzipSync(readFileSync(`${path}.1`)));
    rmSync(`${path}.1`);
  }
  copyFileSync(path, `${path}.1`);
  truncateSync(path, 0);
  return true;
}
