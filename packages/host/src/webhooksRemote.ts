// The host's way to the webhooks the server holds (spec/08 § Webhook tools):
// one `patch.webhooks.request` out, one `patch.webhooks.response` back. NO
// FALLBACK: a link that is down, or a server that does not answer, is an
// error the calling chat is told.

import { PatchWebhooksResponseEvent, type PatchWebhooksOp, type WireEvent } from '@patch/wire';
import type { LinkPort } from './linkPort.js';
import { throwIfSensitive, type Asking } from './permission/asking.js';
import { PendingRequests } from './pendingRequests.js';

/** The server refused, with a code the tool's caller can act on. */
export class WebhooksError extends Error {
  constructor(
    readonly code: NonNullable<PatchWebhooksResponseEvent['error']>['code'] | 'offline',
    message: string,
  ) {
    super(message);
    this.name = 'WebhooksError';
  }
}

/** What the control routes need of the server's webhooks. */
export interface WebhooksClient {
  call(op: PatchWebhooksOp, chatId: string, body: unknown, asking: Asking): Promise<unknown>;
}

export class RemoteWebhooks implements WebhooksClient {
  private readonly pending: PendingRequests;

  constructor(
    opts: Pick<LinkPort, 'emit' | 'isLinkOnline'> & { timeoutMs?: number; idGen?: () => string },
  ) {
    this.pending = new PendingRequests({
      emit: opts.emit,
      isLinkOnline: opts.isLinkOnline,
      timeoutMs: opts.timeoutMs ?? 15_000,
      idGen: opts.idGen,
    });
  }

  /** Feed a `patch.webhooks.response` from the server link into the request waiting for it. */
  handleResponse(event: WireEvent): boolean {
    if (event.type !== 'patch.webhooks.response') return false;
    const parsed = PatchWebhooksResponseEvent.safeParse(event);
    if (!parsed.success) return false;
    return this.pending.settle(parsed.data.requestId, () => {
      if (parsed.data.ok) return parsed.data.result;
      throwIfSensitive(parsed.data.sensitive);
      const e = parsed.data.error ?? {
        code: 'internal' as const,
        message: 'webhooks response error',
      };
      throw new WebhooksError(e.code, e.message);
    });
  }

  call(op: PatchWebhooksOp, chatId: string, body: unknown, asking: Asking): Promise<unknown> {
    return this.pending.send<unknown>(
      (requestId) => ({
        type: 'patch.webhooks.request',
        requestId,
        chatId,
        op,
        ...(body !== undefined ? { body } : {}),
        ...asking,
      }),
      {
        offline: () => new WebhooksError('offline', 'webhooks: the link to the server is offline'),
        timeout: (ms) => new Error(`webhooks: ${op} timed out after ${ms}ms`),
      },
    );
  }
}
