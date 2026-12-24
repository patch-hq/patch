import type { FastifyInstance } from 'fastify';
import type { PatchWebhooksOp } from '@patch/wire';
import { WEBHOOK_ROUTES, type webhookList } from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { WebhooksError, type WebhooksClient } from '../webhooksRemote.js';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface WebhooksDeps {
  /** The server's webhooks: addresses, groups, the request log and the access list. */
  webhooks: WebhooksClient;
  daemon: Daemon;
}

const STATUS: Record<WebhooksError['code'], number> = {
  not_found: 404,
  invalid_input: 400,
  forbidden: 403,
  conflict: 409,
  offline: 503,
  internal: 500,
};

/** What a subscribe answers when the chat needs the user's leave. */
interface PendingSubscribe {
  pending: true;
  subscription: { id: string; description: string };
  target: { name: string };
  targetKind: 'webhook' | 'group';
}

const isPending = (r: unknown): r is PendingSubscribe =>
  typeof r === 'object' && r !== null && (r as { pending?: unknown }).pending === true;

/** One call to the server's webhooks, its refusal answered as this socket's. */
export async function callWebhooks(
  webhooks: WebhooksClient,
  op: PatchWebhooksOp,
  chatId: string,
  args: object,
): Promise<unknown> {
  try {
    return await webhooks.call(op, chatId, args);
  } catch (err) {
    if (err instanceof WebhooksError) throw refuse(STATUS[err.code], err.code, err);
    throw err;
  }
}

export function registerWebhooks(app: FastifyInstance, kit: RouteKit, deps: WebhooksDeps): void {
  for (const [op, def] of Object.entries(WEBHOOK_ROUTES) as [
    PatchWebhooksOp,
    typeof webhookList,
  ][]) {
    kit.route(app, def, async ({ body }) => {
      const { chatId, ...args } = body;
      const result = await callWebhooks(deps.webhooks, op, chatId, args);
      // A chat that may not use webhooks yet has asked: the user is shown the question in the chat.
      if (op === 'subscribe' && isPending(result)) {
        const line = {
          type: 'webhook_subscription' as const,
          jobId: result.subscription.id,
          name: result.subscription.description,
          target: result.target.name,
          targetKind: result.targetKind,
        };
        deps.daemon.chatEvents.notice(
          chatId,
          `This chat asks to subscribe to ${line.target}: ${line.name}. Allow it in Jobs → Webhooks → Chat access.`,
          line,
        );
      }
      return result;
    });
  }
}
