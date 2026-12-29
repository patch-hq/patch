import { createContext } from 'react';
import { type ChatEventEntry, useChatStore } from '@patch/client';
import { ASK_USER_QUESTION, toolLabel } from '@patch/wire';

export interface ApprovalSweep {
  /** How many requests Approve all would answer now. */
  count: number;
  /** A request's card has been read to its end, so Approve all may answer it. */
  onRead: (requestId: string) => void;
}
export const ApprovalSweepContext = createContext<ApprovalSweep>({
  count: 0,
  onRead: () => undefined,
});

/** A chat's name from the store, for tool rows that name another chat. */
export function chatNameOf(chatId: string): string | undefined {
  return useChatStore.getState().chats[chatId]?.name || undefined;
}

/** One that Approve all may answer: ordinary, and one of those `read` to the end. */
export function isSweepablePermission(e: ChatEventEntry, read: ReadonlySet<string>): boolean {
  return (
    e.requestId !== undefined &&
    read.has(e.requestId) &&
    !e.permissionResolved &&
    e.tool !== ASK_USER_QUESTION &&
    e.permissionSensitive === undefined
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
