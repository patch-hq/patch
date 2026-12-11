import type { Logger } from 'pino';
import type { ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry } from './chat-registry.js';

/** Chats counted between two turns of the event loop. */
const BATCH = 25;

/**
 * Give every row that predates `messageCount` the count its record holds. A row
 * is counted once: after that the log store keeps it up as messages commit, so
 * this finds nothing to do on later starts, apart from chats with no record.
 */
export async function backfillMessageCounts(
  chatRegistry: ChatRegistry,
  chatLogStore: ChatLogStore,
  log: Pick<Logger, 'info'>,
): Promise<void> {
  const rows = chatRegistry
    .list({ section: ['all', 'deleted'] })
    .filter((c) => c.messageCount === undefined);
  let counted = 0;
  for (const [i, row] of rows.entries()) {
    if (i % BATCH === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    const count = chatLogStore.messageCount(row.chatId);
    if (count === null) continue;
    chatRegistry.setMessageCount(row.chatId, count);
    counted += 1;
  }
  if (counted > 0) log.info({ counted }, 'message count: counted chats from their record');
}
