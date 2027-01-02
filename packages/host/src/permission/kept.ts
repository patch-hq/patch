// The requests a chat has open, one file beside its meta, so a restart puts the same cards back.

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ChatPermissionRequestEvent, PermissionDecisionBy } from '@patch/wire';
import { Level, REQUESTS } from '@patch/wire/access';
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

/** A request of Patch's own, whole: what the host runs itself, as that chat, if the call that made it has gone. */
const Run = z
  .object({
    method: z.string().min(1),
    path: z.string().min(1),
    body: z.unknown(),
    /** Outside content started the turn that asked. The host adds to this when it runs, never takes from it. */
    restricted: z.boolean(),
    /** Input aimed at a picture of a screen or page: allowed late, it is not run. */
    aimed: z.literal(true).optional(),
  })
  .strict();
export type Run = z.infer<typeof Run>;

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
    /** An agent's tool answered while nothing waited on it: kept for the call that asks again. */
    answer: PermissionResult.optional(),
    /** ms epoch the answer was kept for a fresh turn: its process was ended, so the call that asks again is a new one with the same input. */
    carried: z.number().int().optional(),
    /** A request of Patch's own, asked of the person by this host: what a call of its tools needs. Not an agent's tool. */
    own: z.literal(true).optional(),
    /** A question whose agent process was lost: no call will ask again, so the host tells the chat the answer. */
    orphan: z.literal(true).optional(),
    /** A request of Patch's own: set while the call waits, so that the host can run it if the call goes. */
    run: Run.optional(),
    /** Allowed by this person, and the run is under way. A restart that finds this does not run it again. */
    running: z.literal(true).optional(),
    /** What a level for this chat would grant (`levelKeyOf`): set when one is offered. */
    grants: z.string().min(1).optional(),
    /** Outside content started the turn that asked. */
    restricted: z.literal(true).optional(),
    /** The chat level the person chose with the answer. */
    level: Level.optional(),
  })
  .strict();
export type OpenRequest = z.infer<typeof OpenRequest>;

const pathIn = (chatDir: string): string => join(chatDir, 'open-requests.json');

export const hasOpenRequests = (chatDir: string): boolean => existsSync(pathIn(chatDir));

/** The file as written now; one from before it had a version is the list alone. */
const Versioned = z.object({ version: z.literal(2), requests: z.array(OpenRequest) }).strict();

/** Throws on a file that cannot be read: an approval lost in silence is what this file is for. */
export function readOpenRequests(chatDir: string): OpenRequest[] {
  if (!hasOpenRequests(chatDir)) return [];
  const raw: unknown = JSON.parse(readFileSync(pathIn(chatDir), 'utf8'));
  // The next write gives an older file its version.
  return Array.isArray(raw) ? z.array(OpenRequest).parse(raw) : Versioned.parse(raw).requests;
}

export function writeOpenRequests(chatDir: string, requests: readonly OpenRequest[]): void {
  if (requests.length > 0) {
    writeFileAtomicSync(pathIn(chatDir), JSON.stringify({ version: 2, requests }));
  } else if (hasOpenRequests(chatDir)) unlinkSync(pathIn(chatDir));
}

/** A request of Patch's own. One kept by a host from before `own` has its card on the request. */
export const isOwn = ({ own, ev }: Pick<OpenRequest, 'own' | 'ev'>): boolean =>
  own === true || ev.request.sensitive !== undefined;

/** Only a person in an app answers it: what the wire says is not an agent's own tool call, which a terminal or a voice may allow. */
export const needsApp = ({ ev }: Pick<OpenRequest, 'ev'>): boolean => {
  const kind = ev.request.access?.request;
  return kind !== undefined && !REQUESTS[kind].byTerminal;
};

/** Nothing is left to answer once the host that asked has gone: no call waits, and the host has no means to run it. */
export const endsWithHost = (r: OpenRequest): boolean =>
  r.answer === undefined &&
  (isOwn(r) ? r.run === undefined : r.ev.request.access?.request === 'folder.trust');
