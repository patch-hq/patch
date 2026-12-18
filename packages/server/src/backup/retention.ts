// The one place Patch deletes copies. A snapshot is a copy of what the live database already holds, so the
// oldest are removed past `keep`; the blobs they share are never removed.

import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { listSnapshots } from './manifest.js';

/** Removes snapshots beyond the newest `keep`, and staging left by a run that died. Returns what went. */
export function pruneSnapshots(snapshotsDir: string, keep: number): string[] {
  for (const name of readdirSync(snapshotsDir).filter((n) => n.startsWith('.tmp-'))) {
    rmSync(join(snapshotsDir, name), { recursive: true, force: true });
  }
  const old = listSnapshots(snapshotsDir).slice(0, -keep);
  for (const { id } of old) rmSync(join(snapshotsDir, id), { recursive: true });
  return old.map((m) => m.id);
}
