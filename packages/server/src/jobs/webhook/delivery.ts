// Delivers a webhook request to the chat that subscribed to it: one `chat.input` to the host the
// chat lives on, carrying the request as the same typed source a job's fire carries. The server's
// message queue holds it for a host that is away, delivers it in order and keeps it until the host
// acknowledges it; what the host does with it, a turn in progress included, is the host's business.

import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { HostLink } from '../../host-link.js';
import { cappedEvent } from './source.js';
import type { Subscription } from './subscriptions.js';

export type Delivered = 'sent' | 'buffered' | 'undeliverable';

const SURFACE_ID = 'webhook-delivery';

export interface SubscriptionDeliveryOptions {
  hostLink: HostLink;
  logger: Logger;
  /** The host a chat lives on; null when the registry does not know the chat. */
  chatHost: (chatId: string) => Promise<string | null>;
}

export class SubscriptionDelivery {
  constructor(private readonly o: SubscriptionDeliveryOptions) {}

  /** `request` is the webhook request as the chat is shown it. */
  async deliver(sub: Subscription, request: unknown): Promise<Delivered> {
    return this.send(sub, sub.line, {
      source: {
        kind: 'job',
        jobId: sub.id,
        name: sub.line,
        event: cappedEvent(request),
        mark: randomBytes(8).toString('hex'),
        ...(sub.restricted ? { restricted: true as const } : {}),
      },
    });
  }

  /** The server's own words to a subscription's chat, queued like a delivery. */
  async tell(sub: Subscription, text: string): Promise<Delivered> {
    return this.send(sub, text, { origin: 'machine' });
  }

  private async send(
    sub: Subscription,
    message: string,
    from: Pick<Extract<WireEvent, { type: 'chat.input' }>, 'source' | 'origin'>,
  ): Promise<Delivered> {
    const hostId = await this.o.chatHost(sub.chatId);
    if (hostId === null) {
      this.o.logger.error(
        { subscription: sub.id, chatId: sub.chatId },
        'webhook: chat not known to any host, not delivered',
      );
      return 'undeliverable';
    }
    const localId = `sub-${sub.id}-${ulid()}`;
    const online = this.o.hostLink.isOnline(hostId);
    const accepted = this.o.hostLink.sendTo(hostId, SURFACE_ID, {
      type: 'chat.input',
      chatId: sub.chatId,
      message,
      localId,
      ...from,
    });
    if (!accepted) {
      this.o.logger.error(
        { subscription: sub.id, chatId: sub.chatId, hostId },
        'webhook: the message queue did not take the delivery',
      );
      return 'undeliverable';
    }
    return online ? 'sent' : 'buffered';
  }
}
