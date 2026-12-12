import { readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { versionDirsInUse } from '../../durableTurn.js';
import { currentVersion, versionDir } from '../../update/current.js';
import { probationOf } from '../../update/probation.js';
import type { ReportProblem } from '../../update/record.js';
import type { PostTask } from './types.js';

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
 * Keep the running version, the one an update in probation would roll back to, and any
 * version a running turn was started from; remove the rest. Returns what was removed.
 */
export function pruneVersions(patchHome: string, report: ReportProblem): string[] {
  const current = currentVersion(patchHome);
  if (current === undefined)
    throw new Error(`${patchHome}/current is not set; nothing is safe to prune`);
  const versions = join(patchHome, 'versions');
  const from = probationOf(patchHome, report)?.from;
  return pruneOldVersions(versions, [
    versionDir(patchHome, current),
    ...(from ? [versionDir(patchHome, from)] : []),
    ...versionDirsInUse(join(patchHome, 'turns'), versions),
  ]);
}

/** Old builds go once the new host is running; the watchdog prunes again when the update is committed. */
export const pruneTask: PostTask = {
  id: 'prune',
  async run({ patchHome, io }) {
    const removed = pruneVersions(patchHome, (m) => io.out(`  ${m}`));
    if (removed.length > 0) io.out(`  removed ${removed.length} old version folder(s)`);
  },
};
