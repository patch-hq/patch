// Agent-to-agent messages between chats (`patch_send_to`, spec/03 § Cross-chat
// tools). The sending host tags the delivered turn with where it came from, so
// the recipient's agent knows who to answer and every surface can draw the
// turn as a "From <chat>" card rather than an anonymous machine turn. This is
// the one format for that tag: written by the host, read by every surface —
// the same arrangement as `agent-return.ts`.

export interface ChatSend {
  /** The sending chat's id — what the card's link opens. */
  chatId: string;
  /** The sending chat's name when it was sent; null when it had none. */
  title: string | null;
  message: string;
}

const CHAT_SEND = /^\[from (?:([^\n]*?); )?chat ([^\s\]]+)\] ([\s\S]*)$/;

export function formatChatSend(
  fromChatId: string,
  fromTitle: string | null,
  message: string,
): string {
  // One line, no bracket: the tag must stay parseable whatever the chat is called.
  const title = (fromTitle ?? '').replace(/[\s\]]+/g, ' ').trim();
  return title === ''
    ? `[from chat ${fromChatId}] ${message}`
    : `[from ${title}; chat ${fromChatId}] ${message}`;
}

/** `null` when the text is not a tagged send — an ordinary message stays one. */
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
  /** The chat that answered; null on a line written before the id was carried. */
  chatId: string | null;
  /** The chat's name when it answered. */
  title: string;
  /** The reply, or why there was none. */
  text: string;
  failed: boolean;
}

const CALL_REPLY = /^\[(reply|failed) from (?:([^\n]*?); )?chat ([^\s\]]+)\] ([\s\S]*)$/;
/** The line before the chat's id was carried: `<- "<chat>": <reply>`. */
const LEGACY_CALL_REPLY = /^<- "([^"\n]*)": ([\s\S]*)$/;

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
  if (m) {
    const chatId = m[3] ?? '';
    return {
      chatId,
      title: m[2] ?? chatId,
      text: (m[4] ?? '').trim(),
      failed: m[1] === 'failed',
    };
  }
  const legacy = LEGACY_CALL_REPLY.exec(line);
  if (!legacy) return null;
  const rest = (legacy[2] ?? '').trim();
  const failed = rest.startsWith('failed: ');
  return {
    chatId: null,
    title: legacy[1] ?? '',
    text: failed ? rest.slice('failed: '.length) : rest,
    failed,
  };
}
