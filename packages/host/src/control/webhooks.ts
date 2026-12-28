import type { FastifyInstance } from 'fastify';
import type { PatchWebhooksOp } from '@patch/wire';
import { WEBHOOK_ROUTES, type webhookList } from '@patch/wire/control';
import type { Asking } from '../permission/asking.js';
import { WebhooksError, type WebhooksClient } from '../webhooksRemote.js';
import { callerChat } from './caller.js';
import { refuse } from './errors.js';
import { serverDecides, type RouteKit } from './kit.js';

export interface WebhooksDeps {
  /** The server's webhooks: addresses, groups, the request log and the access list. */
  webhooks: WebhooksClient;
}

/** A code this host does not know comes from a newer server: it is passed on, code and message, as a 502. */
const STATUS: Record<string, number> = {
  not_found: 404,
  invalid_input: 400,
  forbidden: 403,
  conflict: 409,
  offline: 503,
  internal: 500,
};

/** One call to the server's webhooks, its refusal answered as this socket's. */
export async function callWebhooks(
  webhooks: WebhooksClient,
  op: PatchWebhooksOp,
  chatId: string,
  args: object,
  asking: Asking,
): Promise<unknown> {
  try {
    return await webhooks.call(op, chatId, args, asking);
  } catch (err) {
    if (err instanceof WebhooksError) throw refuse(STATUS[err.code] ?? 502, err.code, err);
    throw err;
  }
}

export function registerWebhooks(app: FastifyInstance, kit: RouteKit, deps: WebhooksDeps): void {
  for (const [op, def] of Object.entries(WEBHOOK_ROUTES) as [
    PatchWebhooksOp,
    typeof webhookList,
  ][]) {
    kit.route(
      app,
      def,
      serverDecides(({ body: args, req, attempt }) =>
        attempt((asking) => callWebhooks(deps.webhooks, op, callerChat(req), args, asking)),
      ),
    );
  }
}
