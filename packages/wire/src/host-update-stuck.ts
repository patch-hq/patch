// The legacy stuck-update field of `host.host`, still sent so older surfaces and
// servers keep working. `host-update-status.ts` is the current shape; this one
// is derived from it by the host and goes when the minimum protocol is raised.

import { z } from 'zod';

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
