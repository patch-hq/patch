// The Permission line: what the chat is told when a request was answered after its call had gone, or the
// host ran it (spec/03 § System lines). Its words are prompts in the catalogue, so a person can read and edit
// them; this picks the prompt and its values, and the host renders it.

import { z } from 'zod';
import { Level } from './group.js';

export const PermissionLine = z
  .object({
    /** The request it settles, so a surface draws the line inside that request's record. */
    requestId: z.string().min(1),
    title: z.string().min(1),
    outcome: z.enum(['allowed', 'denied']),
    /** The wider level the person chose, when they did. */
    level: Level.optional(),
    /** `unknown`: the host went down while running it, so it may have run. */
    ran: z.enum(['yes', 'no', 'unknown']),
    /** On `denied`, the person's own words. On `allowed` and not run, why: a `NOT_RUN` value, or the words of the refusal it met. */
    reason: z.string().optional(),
  })
  .strict();
export type PermissionLine = z.infer<typeof PermissionLine>;

/** Why an allowed request did not run, when it is one of these. An allowed tool not run and with no reason is asked again by the agent. */
export const NOT_RUN = {
  /** Input to a screen or a page, aimed at a picture that is now old. */
  aimed: 'aimed',
  /** The device that allowed it was signed out before it ran. */
  signedOut: 'signed_out',
} as const;

/** The prompt a line's text is rendered from, and what it is given. `result`: what the request returned, when it ran. */
export function permissionLinePrompt(
  { title: action, outcome, ran, reason }: PermissionLine,
  result = '',
): { id: string; slots: Record<string, string> } {
  if (outcome === 'denied') {
    return reason
      ? { id: 'agent.permission-denied-reason', slots: { action, reason } }
      : { id: 'agent.permission-denied', slots: { action } };
  }
  if (ran === 'yes') return { id: 'agent.permission-ran', slots: { action, result } };
  if (ran === 'unknown') return { id: 'agent.permission-unknown', slots: { action } };
  if (reason === NOT_RUN.aimed) return { id: 'agent.permission-aimed', slots: { action } };
  if (reason === NOT_RUN.signedOut) return { id: 'agent.permission-signed-out', slots: { action } };
  if (reason === undefined) return { id: 'agent.permission-retry', slots: { action } };
  return { id: 'agent.permission-not-run', slots: { action, reason } };
}

/** The line as it is recorded: `text` is what `permissionLinePrompt` rendered, and what the agent was sent. */
export const permissionLineOf = (line: PermissionLine, text: string) =>
  ({ type: 'permission', ...line, body: text }) as const;
