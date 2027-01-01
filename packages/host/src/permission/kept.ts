// The requests a chat has open, one file beside its meta, so a restart puts the same cards back.

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ChatPermissionRequestEvent, PermissionDecisionBy } from '@patch/wire';
import { writeFileAtomicSync } from '../atomicWrite.js';

const PermissionResult = z
  .object({
    approve: z.boolean(),
    updatedInput: z.record(z.unknown()).optional(),
    denyMessage: z.string().optional(),
    /** Who settled it: the person, the clock, or the turn ending. */
    by: PermissionDecisionBy,
    /** "Allow all of this tool for the session" was picked. */
    sessionAllow: z.boolean().optional(),
  })
  .strict();
export type PermissionResult = z.infer<typeof PermissionResult>;

const OpenRequest = z
  .object({
    ev: ChatPermissionRequestEvent,
    /** ms epoch when it was asked. */
    since: z.number().int(),
    /** The chat whose turn waits on it: a subagent's request is shown on its parent. */
    heldBy: z.string().min(1),
    /** The agent process's own id for the call, which it asks with again after a restart. */
    callId: z.string().min(1).optional(),
    /** What the agent is told if the request runs out, fixed when it was asked. */
    expiredMessage: z.string().optional(),
    /** Answered while nothing waited on it: kept for the call to collect. */
    answer: PermissionResult.optional(),
  })
  .strict();
export type OpenRequest = z.infer<typeof OpenRequest>;

const pathIn = (chatDir: string): string => join(chatDir, 'open-requests.json');

export const hasOpenRequests = (chatDir: string): boolean => existsSync(pathIn(chatDir));

/** Throws on a file that cannot be read: an approval lost in silence is what this file is for. */
export function readOpenRequests(chatDir: string): OpenRequest[] {
  if (!hasOpenRequests(chatDir)) return [];
  return z.array(OpenRequest).parse(JSON.parse(readFileSync(pathIn(chatDir), 'utf8')));
}

export function writeOpenRequests(chatDir: string, requests: readonly OpenRequest[]): void {
  if (requests.length > 0) writeFileAtomicSync(pathIn(chatDir), JSON.stringify(requests));
  else if (hasOpenRequests(chatDir)) unlinkSync(pathIn(chatDir));
}
