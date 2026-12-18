import { HOST_OUTBOX_EVENT_TYPES, isOutboxEvent, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatState } from './chat-state.js';
import type { RecordStore } from './record-store.js';
import type { HostLink } from './host-link.js';
import { IngressReader } from './wire-ingress.js';

/**
 * Takes in what a host sends for the server's record but never shows a surface:
 * the history it held before the server kept everything, and a `patch_agent`
 * subagent's entries. Each is read like any host frame, since the host can be
 * newer than this server.
 */
export function attachRecordImport(
  hostLink: Pick<HostLink, 'onEvent' | 'sendTo'>,
  records: Pick<RecordStore, 'append' | 'noteParent' | 'messageCount'>,
  chatState: Pick<ChatState, 'setMessageCount'>,
  log: Logger,
): void {
  const importReader = new IngressReader(log, { from: 'record import' });
  const delegateReader = new IngressReader(log, { from: 'delegate entry' });

  /** Settles once the entries are in the record, so a failure to keep them reaches the link. */
  const importHistory = async (
    event: Extract<WireEvent, { type: 'host.record_import' }>,
    fromHostId: string | null,
  ): Promise<void> => {
    // A subagent's record is kept against its parent, so its transcript reads back through it.
    if (event.parentChatId !== undefined)
      await records.noteParent(event.chatId, event.parentChatId);
    const entries: WireEvent[] = [];
    for (const inner of event.events) {
      try {
        const read = importReader.read(JSON.stringify(inner));
        if (read !== null) entries.push(read);
      } catch (err) {
        log.warn(
          { chatId: event.chatId, err: (err as Error).message },
          'record import: an event is not a valid frame; skipped',
        );
      }
    }
    await records.append(entries);
    await chatState.setMessageCount(event.chatId, await records.messageCount(event.chatId));
    if (event.done && fromHostId !== null) {
      hostLink.sendTo(fromHostId, '_server', {
        type: 'host.record_import_ack',
        chatId: event.chatId,
      });
    }
  };
  hostLink.onEvent((event, fromHostId) =>
    event.type === 'host.record_import' ? importHistory(event, fromHostId) : undefined,
  );

  // The subagent is never listed: no index entry, no status, no search.
  const keepDelegateEntry = async (
    event: Extract<WireEvent, { type: 'host.delegate_entry' }>,
  ): Promise<void> => {
    let inner: WireEvent;
    try {
      const read = delegateReader.read(JSON.stringify(event.event));
      if (read === null) return;
      inner = read;
    } catch (err) {
      log.warn(
        { parentChatId: event.parentChatId, err: (err as Error).message },
        'delegate entry: not a valid frame; skipped',
      );
      return;
    }
    const chatId = (inner as { chatId?: unknown }).chatId;
    if (
      typeof chatId !== 'string' ||
      !isOutboxEvent(inner) ||
      HOST_OUTBOX_EVENT_TYPES.has(inner.type)
    ) {
      log.warn(
        { parentChatId: event.parentChatId, type: inner.type },
        'delegate entry: not an entry of a chat; skipped',
      );
      return;
    }
    await records.noteParent(chatId, event.parentChatId);
    await records.append([inner]);
  };
  hostLink.onEvent((event) =>
    event.type === 'host.delegate_entry' ? keepDelegateEntry(event) : undefined,
  );
}
