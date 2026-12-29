// What to say about a chat the server's chat index does not hold.
//
// The index is persisted (`chat-index.jsonl`) and loaded at start, so a chat the
// server ever registered is in it whether or not its host has reconnected yet. A
// chat it does not hold is one it has never registered: always 404. A known chat
// whose host is away is answered from the index's status (`host_offline`).

import { NOT_FOUND_CODE } from '@patch/wire';

export interface UnknownChatReply {
  status: 404;
  body: { error: string; code: typeof NOT_FOUND_CODE };
}

export function unknownChatReply(chatId: string): UnknownChatReply {
  return { status: 404, body: { error: `chat not found: ${chatId}`, code: NOT_FOUND_CODE } };
}
