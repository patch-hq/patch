// The one-file JSON map each server-owned draft store keeps under the account's
// data dir. These stores are re-derivable, so neither a corrupt file nor a
// failed write may take the server down: both are logged and the store carries on.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from 'pino';

export type DraftFileLogger = Pick<Logger, 'warn'> | undefined;

/** The file's entries, or none when it is absent, unreadable or not a map. */
export function readDraftFile(
  path: string | null,
  label: string,
  logger: DraftFileLogger,
): [string, unknown][] {
  if (!path || !existsSync(path)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    logger?.warn(
      { path, err: (err as Error).message },
      `${label}: unreadable file; starting empty`,
    );
    return [];
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    logger?.warn({ path }, `${label}: malformed file; starting empty`);
    return [];
  }
  return Object.entries(raw);
}

/** Written whole, temp file then rename. A write that fails leaves the store's memory as the truth until the next one. */
export function writeDraftFile(
  path: string | null,
  label: string,
  value: unknown,
  logger: DraftFileLogger,
): void {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    renameSync(tmp, path);
  } catch (err) {
    logger?.warn({ err, path }, `${label}: could not write drafts to disk`);
  }
}
