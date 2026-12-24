// Putting the version an update replaced back as the running one. The only version it ever
// names is the attempt's own `from`: written by the installer from what `current` said, read
// from this disk, and required to be a plain version with its folder still under versions/.

import { flipCurrent, isKept } from './current.js';
import { afterFailure, type Failure } from './policy.js';
import type { UpdateRecord } from './record.js';

/** `current` back on the attempt's `from`, and the attempt ended as `failure`. Throws, changing nothing, when `from` is not kept. */
export function putBack(
  patchHome: string,
  rec: UpdateRecord,
  failure: Failure,
  now: number,
): UpdateRecord {
  const a = rec.attempt;
  if (!a) return rec;
  if (!isKept(patchHome, a.from) || !isKept(patchHome, a.to)) {
    throw new Error(`cannot put ${a.from} back: it is not a version kept on this disk`);
  }
  flipCurrent(patchHome, a.from);
  return afterFailure(rec, a.id, a.to, { ...failure, result: 'rolled-back' }, now);
}
