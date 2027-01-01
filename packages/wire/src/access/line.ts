// The Permission line: what the chat is told when a request was answered after its call had gone, or the
// host ran it. One text, written here; the host sends it to the agent and a surface shows it (spec/03 § System lines).

import { z } from 'zod';
import { Level } from './group.js';

export const PermissionLine = z
  .object({
    title: z.string().min(1),
    outcome: z.enum(['allowed', 'denied']),
    /** The wider level the person chose, when they did. */
    level: Level.optional(),
    /** `unknown`: the host went down while running it, so it may have run. */
    ran: z.enum(['yes', 'no', 'unknown']),
    /** On `denied`, the person's own words; on `allowed` and not run, why it did not (`NOT_RUN`). */
    reason: z.string().optional(),
  })
  .strict();
export type PermissionLine = z.infer<typeof PermissionLine>;

/** Why an allowed request did not run. */
export const NOT_RUN = {
  aimed:
    'It was aimed at what the screen showed when you asked, which has changed. Ask again if you still need it.',
  signedOut: 'The device that allowed it was signed out before it ran.',
} as const;

/** What the agent is sent for this line, with what the request returned when it ran. */
export function permissionLineText(line: PermissionLine, result?: string): string {
  const { title, outcome, ran, reason } = line;
  if (outcome === 'denied') {
    return `Not run: the person was asked to allow "${title}" and said no.${reason ? ` They said: ${reason}` : ''} Do not retry the same request.`;
  }
  const allowed = `The person allowed "${title}".`;
  if (ran === 'no') {
    return `${allowed} It was not run. ${reason ?? ''}`.trim();
  }
  if (ran === 'unknown') {
    return `${allowed} The computer went down while it ran, so it may or may not have run. Check before you ask again.`;
  }
  return `${allowed} It ran once.${result === undefined ? '' : ` It returned:\n${result}`}`;
}
