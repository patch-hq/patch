import { rowsMoved, useChatStore } from '../chat/store.js';
import type { ChatRow } from '../chat/row.js';

/** Make `rows` the whole roster, as a commit of the store would: everything watching rows hears of each that moved. */
export function seedChats(rows: Record<string, ChatRow>): void {
  const held = useChatStore.getState();
  const gone = Object.keys(held.chats).filter((id) => !(id in rows));
  useChatStore.setState({ chats: rows, rowsVersion: held.rowsVersion + 1 });
  rowsMoved.emit({ ids: [...Object.keys(rows), ...gone], rows });
}
