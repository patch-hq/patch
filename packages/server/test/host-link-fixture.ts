// An InboundHostLink built the way the app builds it, over an in-memory inbox and
// record, for tests that exercise the link itself.

import pino from 'pino';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { InboundHostLink, type InboundHostLinkOptions } from '../src/host-link.js';
import { HostInbox } from '../src/host-inbox.js';
import { HostIngest, type HostIngestOptions } from '../src/host-ingest.js';

const silentLogger = pino({ level: 'silent' });

/** What `attach` takes from a host that has an outbox. */
export const EPOCH = { outboxEpoch: 'e1', protocol: WIRE_PROTOCOL_VERSION };

/** An ingest over a record that takes everything and keeps nothing, for tests of the link itself. */
export function memoryIngest(over: Partial<HostIngestOptions> = {}): HostIngest {
  return new HostIngest({
    records: {
      append: async (events) => ({ outcomes: events.map(() => 'new'), acks: [] }),
      noteRequest: () => undefined,
      messageCount: async () => 0,
    },
    chatState: {
      open: async () => undefined,
      held: () => undefined,
      setMessageCount: async () => undefined,
    },
    logger: silentLogger,
    ...over,
  });
}

export function newLink(extra: Partial<InboundHostLinkOptions> = {}): InboundHostLink {
  const ingest = memoryIngest(extra.managerHostId ? { managerHostId: extra.managerHostId } : {});
  return new InboundHostLink({
    logger: silentLogger,
    inbox: new HostInbox({ logger: silentLogger }),
    ingest,
    ...extra,
  });
}
