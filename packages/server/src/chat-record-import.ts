import { HOST_OUTBOX_EVENT_TYPES, isOutboxEvent, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry } from './chat-registry.js';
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
  chatLogStore: ChatLogStore,
  chatRegistry: Pick<ChatRegistry, 'setMessageCount'>,
  log: Logger,
): void {
  const importReader = new IngressReader(log, { from: 'record import' });
  const delegateReader = new IngressReader(log, { from: 'delegate entry' });

  hostLink.onEvent((event, fromHostId) => {
    if (event.type !== 'host.record_import') return;
    // A subagent's record is kept against its parent, so its transcript reads back through it.
    if (event.parentChatId !== undefined) chatLogStore.noteParent(event.chatId, event.parentChatId);
    for (const inner of event.events) {
      let parsed: WireEvent;
      try {
        const read = importReader.read(JSON.stringify(inner));
        if (read === null) continue;
        parsed = read;
      } catch (err) {
        log.warn(
          { chatId: event.chatId, err: (err as Error).message },
          'record import: an event is not a valid frame; skipped',
        );
        continue;
      }
      chatLogStore.observe(parsed);
    }
    const count = chatLogStore.messageCount(event.chatId);
    if (count !== null) chatRegistry.setMessageCount(event.chatId, count);
    if (event.done && fromHostId !== null) {
      hostLink.sendTo(fromHostId, '_server', {
        type: 'host.record_import_ack',
        chatId: event.chatId,
      });
    }
  });

  // The subagent is never listed: no index entry, no status, no search.
  hostLink.onEvent((event) => {
    if (event.type !== 'host.delegate_entry') return;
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
    chatLogStore.noteParent(chatId, event.parentChatId);
    chatLogStore.observe(inner);
  });
}
