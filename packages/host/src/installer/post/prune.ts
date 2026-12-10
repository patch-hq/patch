import { readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { versionDirsInUse } from '../../durableTurn.js';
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
 * Old builds go only once the new host is confirmed up. Kept: the new version, the one
 * before it (what a rollback goes back to), and any version a running turn was started from.
 */
export const pruneTask: PostTask = {
  id: 'prune',
  async run({ patchHome, installDir, previousDir, io }) {
    const versions = dirname(installDir);
    const keep = [
      installDir,
      ...(previousDir ? [previousDir] : []),
      ...versionDirsInUse(join(patchHome, 'turns'), versions),
    ];
    const removed = pruneOldVersions(versions, keep);
    if (removed.length > 0) io.out(`  removed ${removed.length} old version folder(s)`);
  },
};
