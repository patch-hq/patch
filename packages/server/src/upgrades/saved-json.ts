// What the steps share for changing JSON files. A file that is not JSON is logged and left for the reader that
// owns it to deal with: one bad file never holds up the rest.

import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { UpgradeContext } from './index.js';

export type Raw = Record<string, unknown>;
export const isRecord = (v: unknown): v is Raw =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function writeJson(path: string, value: unknown, mode = 0o600): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode, flush: true });
  renameSync(tmp, path);
}

/** Writes back what `change` makes of the file's object; a file it leaves as it was is not written. */
export function editJson(
  path: string,
  logger: Pick<Logger, 'error'>,
  change: (raw: Raw) => Raw | void,
): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    logger.error({ path, err: (err as Error).message }, 'upgrade: not JSON, left as it is');
    return;
  }
  if (!isRecord(raw)) return;
  const before = JSON.stringify(raw);
  const after = change(raw) ?? raw;
  if (JSON.stringify(after) !== before) writeJson(path, after, statSync(path).mode & 0o777);
}

/** `editJson` for each `.json` file directly in `dir`. */
export function editJsonIn(
  dir: string,
  logger: Pick<Logger, 'error'>,
  change: (raw: Raw) => Raw | void,
): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir))
    if (name.endsWith('.json')) editJson(join(dir, name), logger, change);
}

export const editSettings = (ctx: UpgradeContext, change: (raw: Raw) => void): void =>
  editJson(join(ctx.accountDir(), 'settings.json'), ctx.logger, change);
