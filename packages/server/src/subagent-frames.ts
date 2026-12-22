import type { WireEvent } from '@patch/wire';
import type { ChatState } from './chat-state.js';

/**
 * Whether a host frame is about a `patch_agent` subagent's chat. A subagent is an ordinary chat that no list, count or
 * notification includes, so what reaches surfaces and notifiers is decided here: the frames that announce a chat
 * (`chat.spawned`, `chat.state`) name its parent, and every other frame is looked up by its row.
 */
export function aboutSubagent(chatState: Pick<ChatState, 'held'>, event: WireEvent): boolean {
  const { chatId, subagentOf } = event as { chatId?: unknown; subagentOf?: unknown };
  if (subagentOf !== undefined) return true;
  return typeof chatId === 'string' && chatState.held(chatId)?.subagentOf !== undefined;
}

/** `handler`, for the frames of chats that are not subagents. */
export const ordinaryChats =
  <T>(chatState: Pick<ChatState, 'held'>, handler: (event: WireEvent) => T) =>
  (event: WireEvent): T | undefined =>
    aboutSubagent(chatState, event) ? undefined : handler(event);
