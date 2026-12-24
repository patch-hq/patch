import { readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { versionDirsInUse } from '../durableTurn.js';
import { currentVersion, versionDir } from './current.js';
import { readRecord, type ReportProblem } from './record.js';

/** Remove every version folder not in `keep`. Returns what was removed. */
export function pruneOldVersions(versionsDir: string, keep: Iterable<string>): string[] {
  const kept = new Set([...keep].map((d) => resolve(d)));
  const removed: string[] = [];
  for (const entry of readdirSync(versionsDir, { withFileTypes: true })) {
    const path = join(versionsDir, entry.name);
    if (!entry.isDirectory() || kept.has(resolve(path))) continue;
    rmSync(path, { recursive: true, force: true });
    removed.push(path);
  }
  return removed;
}

/**
 * Keep the running version, the one an unsettled update would put back, and any version a
 * running turn was started from; remove the rest. Returns what was removed.
 */
export function pruneVersions(patchHome: string, report: ReportProblem): string[] {
  const current = currentVersion(patchHome);
  if (current === undefined)
    throw new Error(`${patchHome}/current is not set; nothing is safe to prune`);
  const versions = join(patchHome, 'versions');
  const from = readRecord(patchHome, report).attempt?.from;
  return pruneOldVersions(versions, [
    versionDir(patchHome, current),
    ...(from ? [versionDir(patchHome, from)] : []),
    ...versionDirsInUse(join(patchHome, 'turns'), versions),
  ]);
}
