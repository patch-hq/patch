// An InboundHostLink built the way the app builds it, over an in-memory inbox and
// record, for tests that exercise the link itself.

import pino from 'pino';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { InboundHostLink, type InboundHostLinkOptions } from '../src/host-link.js';
import { HostInbox } from '../src/host-inbox.js';
import { HostIngest } from '../src/host-ingest.js';
import { ChatLogStore } from '../src/chat-log-store.js';
import { ChatRegistry } from '../src/chat-registry.js';

const silentLogger = pino({ level: 'silent' });

/** What `attach` takes from a host that has an outbox. */
export const EPOCH = { outboxEpoch: 'e1', protocol: WIRE_PROTOCOL_VERSION };

export function newLink(extra: Partial<InboundHostLinkOptions> = {}): InboundHostLink {
  const ingest = new HostIngest({
    chatLogStore: new ChatLogStore({ logger: silentLogger }),
    chatRegistry: new ChatRegistry({ logger: silentLogger }),
    logger: silentLogger,
    ...(extra.managerHostId ? { managerHostId: extra.managerHostId } : {}),
  });
  return new InboundHostLink({
    logger: silentLogger,
    inbox: new HostInbox({ logger: silentLogger }),
    ingest,
    ...extra,
  });
}
