// What a host does with the record when it starts: settle whatever an earlier run left
// half done. This is the one piece of recovery an update needs, since a kill at any point
// leaves the record naming an attempt and the disk wherever the kill found it.

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions } from '@patch/auth';
import { isAlive } from '../detachedProcess.js';
import { currentVersion, flipCurrent, isKept } from './current.js';
import { afterFailure } from './policy.js';
import { updateRecord, type ReportProblem, type UpdateRecord } from './record.js';

/** Where an update is unpacked: under the host's own home, never the system temp dir, which is often a small tmpfs. */
export const updateWorkRoot = (patchHome: string): string => join(patchHome, 'update-work');

export async function reconcile(opts: {
  patchHome: string;
  version: string;
  report: ReportProblem;
  now?: () => number;
}): Promise<UpdateRecord> {
  const { patchHome, version, report } = opts;
  const now = (opts.now ?? Date.now)();
  const rec = await updateRecord(patchHome, report, (r) => {
    // The build wanted is the one running (or older): that update is done.
    const landed = r.wanted !== undefined && (compareVersions(r.wanted, version) ?? 1) <= 0;
    const base: UpdateRecord = landed
      ? (({ wanted: _w, since: _s, nextRetryAt: _n, ...rest }) => ({ ...rest, attempts: 0 }))(r)
      : r;
    const a = base.attempt;
    if (!a) return base;
    // This build is the one the attempt brought in, and has not said it is ready: ready settles it.
    if (a.to === version) return base;
    // Still the old build: the installer is either mid-flight or gone.
    if (a.from === version && a.installerPid !== undefined && isAlive(a.installerPid)) return base;
    // A kill after the flip and before the restart leaves `current` ahead of what is running. What runs is known
    // here; the record's word for it is not needed.
    if (currentVersion(patchHome) !== version && isKept(patchHome, version)) {
      flipCurrent(patchHome, version);
    }
    const message = `the update to ${a.to} was interrupted during ${a.phase}`;
    return afterFailure(base, a.id, a.to, { code: 'interrupted', message }, now);
  });
  const live = rec.attempt?.installerPid !== undefined && isAlive(rec.attempt.installerPid);
  const work = updateWorkRoot(patchHome);
  if (!live && existsSync(work)) {
    for (const name of readdirSync(work))
      rmSync(join(work, name), { recursive: true, force: true });
  }
  return rec;
}
