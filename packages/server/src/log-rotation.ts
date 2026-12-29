// Keeps `<home>/logs/server.log` bounded and private. The service manager holds
// the file open for appending, so it is copied aside and emptied in place rather
// than renamed: a rename would leave it writing to the old file.
import { chmodSync, closeSync, copyFileSync, existsSync, openSync, readFileSync } from 'node:fs';
import { renameSync, statSync, truncateSync, writeFileSync } from 'node:fs';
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

/**
 * Once: an older server logged, with each rejected webhook, the signature it should have carried,
 * which is a valid one until the webhook's secret changes. The files are rewritten in place.
 */
export function dropWebhookSignatures(home: string): void {
  const logs = join(home, 'logs');
  const marker = join(logs, 'webhook-signatures-dropped');
  if (!existsSync(logs) || existsSync(marker)) return;
  for (const name of ['server.log', 'server.log.1', 'server.log.2']) {
    const log = join(logs, name);
    if (!existsSync(log)) continue;
    const text = readFileSync(log, 'utf8');
    const kept = text.replace(/("received":"(?:[^"\\]|\\.)*"),"expected":"[^"]*"/g, '$1');
    if (kept !== text) writeFileSync(log, kept);
  }
  writeFileSync(marker, `${new Date().toISOString()}\n`);
}

/** Rotates now and then every ten minutes. A failure is logged each time, never fatal. */
export function startLogRotation(
  home: string,
  logger: { error(fields: object, message: string): void },
): void {
  const run = (): void => {
    try {
      dropWebhookSignatures(home);
      rotateLog(home);
    } catch (err) {
      logger.error({ err }, 'server.log could not be rotated or made private');
    }
  };
  run();
  setInterval(run, CHECK_EVERY_MS).unref();
}
