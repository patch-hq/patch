// Delivers a webhook request to the chat that subscribed to it: one `chat.input` to the host the
// chat lives on, carrying the request as the same typed source a job's fire carries. What the host
// does with it, a turn in progress included, is the host's own queue's business.
//
// An input for a host that is away is held in the outbox and sent when it is back; one the host
// does not answer is sent again. Nothing is dropped without being said.

import type { WireEvent } from '@patch/wire';
import { needsRestrictingHost, RESTRICTING_PROTOCOL, withGrant } from '../outside-access.js';
import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import type { HostLink } from '../../host-link.js';
import { HostOutbox, type OutEntry } from '../host-outbox.js';
import { cappedEvent } from './source.js';
import type { Subscription } from './subscriptions.js';

export type Delivered = 'sent' | 'buffered' | 'undeliverable';

const SURFACE_ID = 'webhook-delivery';

export interface SubscriptionDeliveryOptions {
  dir: string;
  hostLink: HostLink;
  logger: Logger;
  /** The host a chat lives on; null when the registry does not know the chat. */
  chatHost: (chatId: string) => Promise<string | null>;
  timeZone: () => string;
  /** Whether a person gave the subscription full access. */
  granted: (subscriptionId: string) => boolean;
  nowMs?: () => number;
  ackTimeoutMs?: number;
}

export class SubscriptionDelivery {
  private readonly outbox: HostOutbox<OutEntry>;
  private readonly unsubscribe: Array<() => void> = [];

  constructor(private readonly o: SubscriptionDeliveryOptions) {
    const nowMs = o.nowMs ?? ((): number => Date.now());
    this.outbox = new HostOutbox<OutEntry>({
      dir: o.dir,
      hostLink: o.hostLink,
      logger: o.logger,
      nowMs,
      timeZone: o.timeZone,
      ackTimeoutMs: o.ackTimeoutMs ?? 20_000,
      ackRetries: 2,
      ackRetryDelayMs: 5_000,
      maxUnackedPerHost: 3,
      capPerJob: 100,
      lateAfterMs: Number.POSITIVE_INFINITY,
      pump: () => this.flush(),
      resent: () => undefined,
      gaveUp: (entry, error) =>
        o.logger.error(
          { subscription: entry.jobId, chatId: entry.chatId, error },
          'webhook: delivery unconfirmed',
        ),
    });
    this.unsubscribe.push(
      o.hostLink.onStatus((s) => {
        if (s === 'online') this.flush();
      }),
      o.hostLink.onEvent((event) => {
        if (event.type === 'chat.input_ack') this.outbox.take(event.chatId, event.localId);
        else if (event.type === 'chat.error') {
          const w = this.outbox.take(event.chatId);
          if (w) {
            o.logger.error(
              { subscription: w.entry.jobId, chatId: event.chatId, code: event.error.code },
              'webhook: the host refused a delivery',
            );
          }
        }
      }),
    );
    // A restart finds what was held; the hosts that are already up take it now.
    queueMicrotask(() => this.flush());
  }

  close(): void {
    for (const off of this.unsubscribe) off();
    this.outbox.close();
  }

  /** `request` is the webhook request as the chat is shown it. */
  async deliver(sub: Subscription, request: unknown): Promise<Delivered> {
    const hostId = await this.o.chatHost(sub.chatId);
    if (hostId === null) {
      this.o.logger.error(
        { subscription: sub.id, chatId: sub.chatId },
        'webhook: chat not known to any host, not delivered',
      );
      return 'undeliverable';
    }
    const id = ulid();
    const localId = `sub-${sub.id}-${id}`;
    const entry: OutEntry = {
      filename: `${sub.id}-${id}.jsonl`,
      jobId: sub.id,
      jobName: sub.line,
      fireId: id,
      createdAt: Date.now(),
      hostId,
      chatId: sub.chatId,
      localId,
      event: {
        type: 'chat.input',
        chatId: sub.chatId,
        message: sub.line,
        localId,
        source: {
          kind: 'job',
          jobId: sub.id,
          name: sub.line,
          event: cappedEvent(request),
          mark: randomBytes(8).toString('hex'),
        },
      },
    };
    if (this.o.hostLink.isOnline(hostId) && this.transmit(entry)) return 'sent';
    this.outbox.hold(entry);
    return 'buffered';
  }

  private transmit(entry: OutEntry): boolean {
    const hostId = entry.hostId as string;
    const event = withGrant(entry.event as WireEvent, this.o.granted(entry.jobId));
    // Held until the host is updated, or a person gives the subscription full access.
    if (needsRestrictingHost(event) && this.o.hostLink.protocolOf(hostId) < RESTRICTING_PROTOCOL) {
      this.o.logger.warn(
        { subscription: entry.jobId, hostId },
        'webhook: the host is too old to restrict this run, holding it',
      );
      return false;
    }
    const sent = this.o.hostLink.sendTo(hostId, SURFACE_ID, event);
    if (sent) this.outbox.await(entry);
    return sent;
  }

  /** Sends what was held for hosts that are up. An input the host takes is on its way, so the outbox lets go of it. */
  private flush(): void {
    this.outbox.flush(
      (e) => (this.transmit(e) ? 'taken' : 'wait'),
      () => undefined,
    );
  }
}
