// A host's update that has been held or failing for long enough to tell the
// user (spec/02 § A stuck update is said out loud). The host decides when it
// counts as stuck and reports the facts; the server notifies and every surface
// renders from this one copy of the wording.

import { z } from 'zod';
import type { HostInfoEvent } from './events.js';

/** How long an update is held or failing before the host calls it stuck. */
export const UPDATE_STUCK_AFTER_MS = 30 * 60_000;

export const HostUpdateStuck = z
  .object({
    /** `call`: held by an open voice call. `install`: the installer failed or refused. */
    reason: z.enum(['call', 'install']),
    /** The build published for this host, when known. */
    latestVersion: z.string().min(1).optional(),
    /** `install` only: why it failed, in the words the host got. */
    error: z.string().min(1).optional(),
    /** When it started being held or failing (ms since epoch). */
    since: z.number().int().nonnegative(),
  })
  .strict();
export type HostUpdateStuck = z.infer<typeof HostUpdateStuck>;

/** Which version a host is on against the newest, and why it is not moving. */
export function describeUpdateStuck(
  hostName: string,
  hostVersion: string,
  stuck: HostUpdateStuck,
): string {
  const target = stuck.latestVersion ? ` to ${stuck.latestVersion}` : '';
  const why =
    stuck.reason === 'call'
      ? 'held by a call that has not ended'
      : `install failed${stuck.error ? `: ${stuck.error}` : ''}`;
  return `${hostName} can’t update${target}: still on ${hostVersion}, ${why}`;
}

/** The hosts whose update is stuck, in the order given. */
export function stuckHostReports(
  reports: ReadonlyArray<HostInfoEvent | null | undefined>,
): HostInfoEvent[] {
  return reports.filter(
    (r): r is HostInfoEvent => r !== null && r !== undefined && r.updateStuck !== undefined,
  );
}
