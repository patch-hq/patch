// The host's way to the webhooks the server holds (spec/08 § Webhook tools):
// one `patch.webhooks.request` out, one `patch.webhooks.response` back. NO
// FALLBACK: a link that is down, or a server that does not answer, is an
// error the calling chat is told.

import type { PatchWebhooksOp, PatchWebhooksResponseEvent } from '@patch/wire';
import { accessOf, throwIfNotAllowed, type Asking } from './permission/asking.js';
import type { ServerAsks } from './server-asks.js';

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
  constructor(
    private readonly asks: ServerAsks,
    private readonly timeoutMs = 15_000,
  ) {}

  async call(op: PatchWebhooksOp, chatId: string, body: unknown, asking: Asking): Promise<unknown> {
    const answer = await this.asks.ask({
      frame: (requestId) => ({
        type: 'patch.webhooks.request',
        requestId,
        chatId,
        op,
        ...(body !== undefined ? { body } : {}),
        ...asking,
      }),
      timeoutMs: this.timeoutMs,
      failures: {
        offline: () => new WebhooksError('offline', 'webhooks: the link to the server is offline'),
        lost: () =>
          new WebhooksError('offline', `webhooks: the link to the server dropped during ${op}`),
        timeout: (ms) => new Error(`webhooks: ${op} timed out after ${ms}ms`),
      },
    });
    if (answer.ok) return answer.result;
    throwIfNotAllowed(accessOf(answer));
    const e = answer.error ?? { code: 'internal' as const, message: 'webhooks response error' };
    throw new WebhooksError(e.code, e.message);
  }
}
