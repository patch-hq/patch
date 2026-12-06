import { createContext } from 'react';
import { useChatStore } from '../../stores/chatStore.js';
import type { ChatEventEntry, VoiceHandoffView } from '../../stores/chatStore.js';
import { ASK_USER_QUESTION } from '../../lib/askUserQuestion.js';
import { toolLabel } from '../../lib/toolsCatalog.js';

// How many unresolved, sweepable permission requests this chat has right now.
export const PendingApprovalCountContext = createContext(0);

/** A chat's name from the store, for tool rows that name another chat. */
export function chatNameOf(chatId: string): string | undefined {
  return useChatStore.getState().chats[chatId]?.name || undefined;
}

export function isSweepablePermission(e: ChatEventEntry): boolean {
  return Boolean(e.requestId) && !e.permissionResolved && e.tool !== ASK_USER_QUESTION;
}

// A fresh `[]` from a Zustand selector re-renders forever, so share one.
export const EMPTY_TIMELINE: ChatEventEntry[] = [];

export const EMPTY_HANDOFFS: Record<number, VoiceHandoffView> = {};

/** When the current turn began: the latest user message that is not still queued. */
export function turnStartOf(timeline: readonly ChatEventEntry[] | undefined): number | undefined {
  if (timeline === undefined) return undefined;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'user' && e.queued !== true) return e.messageAt ?? e.at;
  }
  return undefined;
}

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
