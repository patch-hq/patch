import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatState } from './chat-state.js';
import type { RecordStore } from './record-store.js';
import type { HostLink } from './host-link.js';
import { IngressReader } from './wire-ingress.js';

/**
 * Takes in the history a host held before the server kept everything, which no
 * surface is shown. Each entry is read like any host frame, since the host can
 * be newer than this server.
 */
export function attachRecordImport(
  hostLink: Pick<HostLink, 'onEvent' | 'sendTo'>,
  records: Pick<RecordStore, 'append' | 'messageCount'>,
  chatState: Pick<ChatState, 'setMessageCount'>,
  log: Logger,
): void {
  const importReader = new IngressReader(log, { from: 'record import' });

  /** Settles once the entries are in the record, so a failure to keep them reaches the link. */
  const importHistory = async (
    event: Extract<WireEvent, { type: 'host.record_import' }>,
    fromHostId: string | null,
  ): Promise<void> => {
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
}
