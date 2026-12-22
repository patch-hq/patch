// Agent-to-agent messages between chats (`patch_send_to`, spec/03 § Cross-chat
// tools). Who sent one is a typed fact the server stamps (`chat.message.from`).

import type { ChatSender } from './events.js';

/** A message another chat sent, as its "From <chat>" card shows it. */
export interface ChatSend extends ChatSender {
  message: string;
}

const CHAT_SEND = /^\[from (?:([^\n]*?); )?chat ([^\s\]]+)\] ([\s\S]*)$/;

/**
 * The sender of a message recorded before `from` existed, when sending hosts wrote
 * `[from <title>; chat <id>] ` in front of the text. Read only for a machine-origin record with no
 * line (see `sentFrom`); nothing writes the tag, and in any other message it is text.
 */
export function parseChatSend(content: string): ChatSend | null {
  const m = CHAT_SEND.exec(content);
  if (!m) return null;
  return { chatId: m[2] ?? '', title: m[1] ?? null, message: (m[3] ?? '').trim() };
}

/** Is this tool id `patch_send_to`, bare or as its MCP id? */
export function isSendToTool(tool: string | undefined): boolean {
  return tool === 'patch_send_to' || tool === 'mcp__patch__patch_send_to';
}

/**
 * The target and message of a `patch_send_to` call, for the "Sent to" card.
 * Null when the call is not one or its args are not its shape — the call then
 * renders as an ordinary tool row.
 */
export function sendToCall(
  tool: string | undefined,
  args: unknown,
): { chatId: string; message: string } | null {
  if (!isSendToTool(tool)) return null;
  const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
  const chatId = a['chatId'];
  const message = a['message'];
  if (typeof chatId !== 'string' || chatId === '') return null;
  if (typeof message !== 'string' || message === '') return null;
  return { chatId, message };
}

/**
 * A call's message to another chat, answered (spec/07 § Voice tools — Send to
 * chat): one quiet `[call]` line in the calling chat carrying the reply and
 * which chat it came from, so a surface draws it as a "From <chat>" card that
 * opens that chat. The `[call] ` prefix is the host's, not part of this text.
 */
export interface CallReply {
  /** The chat that answered; null on a stored line that carries no id. */
  chatId: string | null;
  /** The chat's name when it answered. */
  title: string;
  /** The reply, or why there was none. */
  text: string;
  failed: boolean;
}

const CALL_REPLY = /^\[(reply|failed) from (?:([^\n]*?); )?chat ([^\s\]]+)\] ([\s\S]*)$/;

export function formatCallReply(
  chatId: string,
  title: string,
  outcome: { text: string } | { error: string },
): string {
  const name = title.replace(/[\s\]]+/g, ' ').trim();
  const head = name === '' ? `chat ${chatId}` : `${name}; chat ${chatId}`;
  return 'error' in outcome
    ? `[failed from ${head}] ${outcome.error}`
    : `[reply from ${head}] ${outcome.text}`;
}

/** `null` when the line is not a reply from another chat. */
export function parseCallReply(line: string): CallReply | null {
  const m = CALL_REPLY.exec(line);
  if (!m) return null;
  const chatId = m[3] ?? '';
  return {
    chatId,
    title: m[2] ?? chatId,
    text: (m[4] ?? '').trim(),
    failed: m[1] === 'failed',
  };
}
