/** The address that opens a chat on every surface, and in a message is a link to it (spec/14 § Message links). */
export function chatLink(chatId: string): string {
  return `patch://chats/${encodeURIComponent(chatId)}`;
}
