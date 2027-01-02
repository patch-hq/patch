// A request waiting for a person, as every app draws it (spec/14 § Requests). Title, details, buttons and levels
// come with the request; an app words none of it and draws what it is given as plain text.

import { useMemo } from 'react';
import { requestCard, requestView, type CardDetail } from '@patch/wire';
import type { Group, LevelOffer } from '@patch/wire/access';
import { PAGE_ASKS_READ_MS } from '../lib/pageAsks.js';
import type { PendingPermission } from '../chat/row.js';
import type { RequestAnswer } from './answerRequest.js';
import { useChatStore } from '../chat/store.js';

export const ALLOW_ONCE = 'Allow once';
export const DENY = 'Deny';
/** What the composer says while Send denies the open request. */
export const DENY_PLACEHOLDER = 'Deny with a reason';

export interface OpenRequest {
  requestId: string;
  chatId: string;
  /** A side thread's request is shown on that thread. */
  branchId?: string;
  group: Group;
  title: string;
  /** What the app or the provider says about it, never the agent's words. */
  about?: string;
  /** The subagent that asked comes first. */
  details: readonly CardDetail[];
  buttons: { allow: string; deny: string };
  /** The wider levels Allow can go to; none means Allow once is the only way. */
  levels: readonly LevelOffer[];
  /** Screen control, whose first allow turns Computer use on. */
  screen: boolean;
  /** Whether a message typed in the composer answers it: trusting a folder is asked once, and sending is "Not now". */
  folderTrust: boolean;
}

const NO_LEVELS: readonly LevelOffer[] = [];
const OWN_TOOL: readonly Group[] = ['files', 'screen'];

/**
 * Whether this answer is covered by the device check (spec/10 § Device check). Deny never is, and the host's own tools
 * are not, but for them Allow at all agents widens a computer's setting, which is.
 */
export const needsCheck = (r: Pick<OpenRequest, 'group'>, a: RequestAnswer): boolean =>
  a.allow && (!OWN_TOOL.includes(r.group) || a.level === 'all-agents');

/** Whether a notification button or a spoken yes may answer it: only the host's own tools. */
export const canAnswerAway = (r: Pick<OpenRequest, 'group'>): boolean => OWN_TOOL.includes(r.group);

/**
 * Whether Patch raised this request itself (a folder to trust, the screen, a request for agent access), which only
 * the Patch app answers. A voice-only app shows that it is waiting and leaves it; the server refuses its answer
 * either way (`packages/server/src/permissions/voice-answers.ts`), so this is only what the screen says.
 */
export const raisedByPatch = (p: Pick<PendingPermission, 'access' | 'sensitive'>): boolean =>
  p.access !== undefined || p.sensitive !== undefined;

export function openRequestOf(
  p: PendingPermission,
  chatId: string,
  branchId?: string,
): OpenRequest {
  const { access, sensitive } = p;
  const view = requestView(p);
  const by = access?.askedBy ?? sensitive?.askedBy;
  const details: CardDetail[] = [
    ...(by === undefined ? [] : [{ label: 'Subagent', value: by, kind: 'text' as const }]),
    // A card from a host below protocol 36 holds all there is to show.
    ...(sensitive && !access ? sensitive.details : view.details),
  ];
  const group: Group = access?.group ?? (sensitive ? 'patch' : 'files');
  return {
    requestId: p.requestId,
    chatId,
    ...(branchId === undefined ? {} : { branchId }),
    group,
    title: sensitive && !access ? sensitive.title : view.tool,
    ...(view.about === undefined || sensitive ? {} : { about: view.about }),
    details,
    buttons: { allow: access?.buttons?.yes ?? ALLOW_ONCE, deny: access?.buttons?.no ?? DENY },
    levels: p.levels ?? NO_LEVELS,
    screen: requestCard(p) === 'screen',
    folderTrust: access?.request === 'folder.trust',
  };
}

const EMPTY: PendingPermission[] = [];

/** A chat's waiting requests, oldest first: its own, or one side thread's. A question stays in the transcript. */
export function useOpenRequests(chatId: string, branchId?: string): readonly OpenRequest[] {
  const held = useChatStore((s) =>
    branchId === undefined
      ? s.chats[chatId]?.pendingPermissions
      : s.sideThreadPermissions[`${chatId}::${branchId}`],
  );
  return useMemo(
    () =>
      (held ?? EMPTY)
        .filter((p) => requestCard(p) !== 'question')
        .map((p) => openRequestOf(p, chatId, branchId)),
    [held, chatId, branchId],
  );
}

/** One waiting request by id, for the voice banner and notifications, which are not handed the list. */
export function findOpenRequest(chatId: string, requestId: string): OpenRequest | undefined {
  const { chats, sideThreadPermissions } = useChatStore.getState();
  const main = chats[chatId]?.pendingPermissions.find((p) => p.requestId === requestId);
  if (main) return openRequestOf(main, chatId);
  for (const [key, list] of Object.entries(sideThreadPermissions)) {
    const [chat, branch] = key.split('::');
    const side = chat === chatId ? list.find((p) => p.requestId === requestId) : undefined;
    if (side) return openRequestOf(side, chatId, branch);
  }
  return undefined;
}

// A card that takes another's place can land under a press meant for the one before. A press counts only once the
// card has been on screen for a moment, judged when it is made, so nothing waits on a timer.
const shownAt = new Map<string, number>();

/** The app calls this when it first draws the request as the one up; later calls change nothing. */
export function cardShown(requestId: string, now = Date.now()): void {
  if (!shownAt.has(requestId)) shownAt.set(requestId, now);
}

export function pressCounts(requestId: string, now = Date.now()): boolean {
  const at = shownAt.get(requestId);
  return at !== undefined && now - at >= PAGE_ASKS_READ_MS;
}
