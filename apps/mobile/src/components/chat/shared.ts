import type { ChatEventEntry } from '../../stores/chatStore';

// Stable identity for a chat with no timeline yet, so memos over it hold.
export const NO_TIMELINE: ChatEventEntry[] = [];

// True while a question card's free-text answer box has focus. Re-pinning to the
// newest message then would scroll the box out of view, so the scroll hook stands down.
export const answerInputFocusedRef = { current: false };
