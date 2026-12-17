import type { ChatQuery } from '@patch/wire';
import { ordered } from '../../src/chat-query.js';
import type { ChatRegistry } from '../../src/chat-registry.js';
import type { ChatSummary } from '../../src/chat-summary.js';

/** The chats of a query in the order a list shows them (the active list by default). */
export function listChats(
  reg: ChatRegistry,
  query: ChatQuery = { section: 'active' },
): ChatSummary[] {
  return ordered(reg.list(query), query);
}
