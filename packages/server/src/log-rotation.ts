// Keeps `<home>/logs/server.log` bounded and private. The service manager holds
// the file open for appending, so it is copied aside and emptied in place rather
// than renamed: a rename would leave it writing to the old file.
import { chmodSync, closeSync, copyFileSync, existsSync, openSync } from 'node:fs';
import { renameSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';

export const LOG_LIMIT_BYTES = 20 * 1024 * 1024;
const CHECK_EVERY_MS = 10 * 60 * 1000;

/** Rotates the log once it passes `limit`, keeping two earlier ones. A home with no log is left alone. */
export function rotateLog(home: string, limit = LOG_LIMIT_BYTES): void {
  const log = join(home, 'logs', 'server.log');
  if (!existsSync(log)) return;
  chmodSync(log, 0o600);
  if (statSync(log).size <= limit) return;
  // Fails here, before anything is copied, if the file cannot be emptied.
  closeSync(openSync(log, 'r+'));
  if (existsSync(`${log}.1`)) renameSync(`${log}.1`, `${log}.2`);
  copyFileSync(log, `${log}.1`);
  chmodSync(`${log}.1`, 0o600);
  truncateSync(log, 0);
}

/** Rotates now and then every ten minutes. A failure is logged each time, never fatal. */
export function startLogRotation(
  home: string,
  logger: { error(fields: object, message: string): void },
): void {
  const run = (): void => {
    try {
      rotateLog(home);
    } catch (err) {
      logger.error({ err }, 'server.log could not be rotated or made private');
    }
  };
  run();
  setInterval(run, CHECK_EVERY_MS).unref();
}
