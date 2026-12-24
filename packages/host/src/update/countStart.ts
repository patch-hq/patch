// The only judge of a new host: the new build's own program file, before the rest of the host
// loads (spec/02 § Updating). The installer writes the attempt before it switches `current`;
// each start of the new build adds one, and the start after the third that never became ready
// puts the old version back and exits, so the service manager starts the old build.
//
// It runs before anything else has loaded, so it is synchronous, and nothing in it may stop a
// healthy host: any failure here is reported and the host goes on starting.

import { putBack } from './putBack.js';
import { updateRecordNow, type ReportProblem } from './record.js';

/** Starts the new build is given to become ready. */
export const MAX_STARTS = 3;

/** Whether this process may go on starting. */
export function countStart(
  patchHome: string,
  version: string,
  report: ReportProblem,
  now = Date.now(),
): 'start' | 'put-back' {
  let verdict: 'start' | 'put-back' = 'start';
  try {
    updateRecordNow(patchHome, report, (rec) => {
      const a = rec.attempt;
      if (a?.to !== version) return rec;
      const starts = a.starts ?? 0;
      if (starts < MAX_STARTS) return { ...rec, attempt: { ...a, starts: starts + 1 } };
      const next = putBack(
        patchHome,
        rec,
        {
          code: 'probation',
          message: `${version} began starting ${MAX_STARTS} times without becoming ready`,
        },
        now,
      );
      verdict = 'put-back';
      return next;
    });
  } catch (err) {
    report(`update: could not judge this start: ${(err as Error).message}`);
  }
  return verdict;
}
