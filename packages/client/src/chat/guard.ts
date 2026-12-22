import type { WireEvent } from '@patch/wire';
import { ledgerAdd, type Draft } from './draft.js';

/**
 * Events that must not create or touch a row. Also rosters a chat that a
 * chat-index `chat.state` names, and drops a replayed invalid-session error's phantom row.
 */
export function shouldIgnore(d: Draft, event: WireEvent): boolean {
  const id = 'chatId' in event && typeof event.chatId === 'string' ? event.chatId : undefined;
  if (id === undefined) return false;
  if (d.ledger.retracted.has(id)) return true;
  if (event.type === 'chat.error' && id === 'pending-spawn') return true;

  const rostered = d.ledger.rostered.has(id);
  const unknown = d.hydrated && !rostered && d.chats[id] === undefined;
  if (event.type === 'chat.state' && unknown) {
    // Only a chat-index entry (it carries a feed position) is the account's word that the chat is listed; a host replay is not.
    // A subagent is in no list: the server sends its state only to a surface that opened it, which is word enough.
    const opened = event.subagentOf !== undefined;
    if (!opened && (event.feedPos === undefined || event.status !== 'active')) return true;
    ledgerAdd(d, 'rostered', id);
  } else if (event.type !== 'chat.spawned' && unknown) {
    return true;
  }
  if (event.type === 'chat.error' && event.error.code === 'claude_session_invalid' && !rostered) {
    d.removed.add(id);
    delete d.chats[id];
    delete d.timelines[id];
    return true;
  }
  return false;
}
