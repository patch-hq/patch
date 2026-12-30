// One copy of the rule for "is this host too short of memory to start work?":
// the server holds messages for it, and the host lets go of idle sessions.

import type { HostHealthEvent } from './events.js';

/** How often a host reports its health. */
export const HOST_HEALTH_INTERVAL_MS = 15_000;

const MEMORY_LOW_FRACTION = 0.1;
const MEMORY_CRITICAL_FRACTION = 0.04;
const SWAP_EXHAUSTED_FRACTION = 0.9;

/** Memory is so short that starting more work would get it killed. False when memory was not measured. */
export function memoryCritical(
  report: Pick<
    HostHealthEvent,
    'memTotalBytes' | 'memAvailableBytes' | 'swapTotalBytes' | 'swapUsedBytes'
  >,
): boolean {
  const { memTotalBytes: total, memAvailableBytes: available } = report;
  if (total === undefined || total === 0 || available === undefined) return false;
  const free = available / total;
  const swapGone =
    report.swapTotalBytes !== undefined &&
    report.swapTotalBytes > 0 &&
    report.swapUsedBytes !== undefined &&
    report.swapUsedBytes / report.swapTotalBytes >= SWAP_EXHAUSTED_FRACTION;
  return free < MEMORY_CRITICAL_FRACTION || (free < MEMORY_LOW_FRACTION && swapGone);
}
