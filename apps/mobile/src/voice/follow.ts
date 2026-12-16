// What Patch Voice follows on the account feed (spec/07 § Voice-only app → What its
// credential can do). The server lets it follow only the chat it is calling, so it
// hears that chat's replies live; asking for any other chat's entries is refused.

/** The chats Patch Voice follows: the chat being called, or none. */
export function voiceFollowIds(calledChatId: string | null): Set<string> {
  return calledChatId === null ? new Set() : new Set([calledChatId]);
}
