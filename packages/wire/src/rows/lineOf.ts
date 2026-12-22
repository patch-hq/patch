import { parseChatSend, type ChatSend } from '../chat-send.js';
import type { ChatMessageEvent } from '../events.js';
import type { SystemLine } from '../line.js';

/**
 * What a `chat.message` is as a transcript line, or null for a person's message or the agent's
 * reply. A `line` this build cannot read (a type added after it) is dropped on parse, so it is null.
 */
export function lineOf(e: ChatMessageEvent): SystemLine | null {
  return e.line ?? null;
}

/** The chat that sent a message and what it said, or null when no chat did. */
export function sentFrom(e: ChatMessageEvent): ChatSend | null {
  if (e.from !== undefined) return { ...e.from, message: e.content };
  // A record from before `from`: the sending host's tag, on what only a machine could have sent.
  const old = e.role === 'user' && e.origin === 'machine' && e.line === undefined;
  return old ? parseChatSend(e.content) : null;
}

/**
 * A line that draws no row of its own: the turn that sends a goal's agent on (`step` is set), whose
 * story is the `goal` line beside it. The entry stays in the transcript; layout leaves its row out.
 */
export function isQuietLine(line: SystemLine): boolean {
  return line.type === 'trigger' && line.source === 'goal' && line.step !== undefined;
}
