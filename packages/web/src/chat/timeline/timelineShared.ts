import { createContext } from 'react';
import { askedOf, type ChatEventEntry, shownAtOnce, useChatStore } from '@patch/client';
import { ASK_USER_QUESTION, requestView, toolLabel } from '@patch/wire';

// How many unresolved, sweepable permission requests this chat has right now.
export const PendingApprovalCountContext = createContext(0);

/** A chat's name from the store, for tool rows that name another chat. */
export function chatNameOf(chatId: string): string | undefined {
  return useChatStore.getState().chats[chatId]?.name || undefined;
}

/** One that Approve all may answer: ordinary, and with nothing on its card left to draw. */
export function isSweepablePermission(e: ChatEventEntry): boolean {
  return (
    Boolean(e.requestId) &&
    !e.permissionResolved &&
    e.tool !== ASK_USER_QUESTION &&
    e.permissionSensitive === undefined &&
    shownAtOnce(requestView(askedOf(e)).details)
  );
}

// A fresh `[]` from a Zustand selector re-renders forever, so share one.
export const EMPTY_TIMELINE: ChatEventEntry[] = [];

/** A question to the user (`AskUserQuestion` / `patch_ask_human`) waits on them; it is not a tool at work. */
export function isQuestionTool(tool: string | undefined): boolean {
  return (
    tool === ASK_USER_QUESTION || (tool !== undefined && toolLabel(tool) === 'patch_ask_human')
  );
}

/** A permission request has no call id: it belongs to a call with the same tool and arguments. */
export function matchesPermission(
  call: { tool?: string; toolArgs?: unknown },
  perm: { tool?: string; args?: unknown },
): boolean {
  return (
    call.tool === perm.tool &&
    JSON.stringify(call.toolArgs ?? {}) === JSON.stringify(perm.args ?? {})
  );
}
