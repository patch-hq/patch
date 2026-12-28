// REST for what sits around webhooks (spec/08 § Addresses … § Chat access):
// creating and deleting addresses, rotating a secret, groups, the request log,
// the chat access list and a chat's pending subscription. The user's own
// surfaces call these; a chat's tools reach the same service through the host.

import { needsPerson } from '@patch/wire';
import { PERSONS_APP, shownTo } from '../outside-access.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  WebhookAccess,
  WebhookAddressCreate,
  WebhookGroupCreate,
  WebhookGroupMembers,
  WebhookGroupPatch,
  WebhookRequestQuery,
  WebhookRotate,
} from '@patch/wire/jobs';
import { authed } from '../../http/authed.js';
import type { Registry } from '../../registry.js';
import type { AddressBook } from './addresses.js';
import { asServiceError, WebhookServiceError, type WebhookService } from './service.js';

export interface WebhookRoutesDeps {
  registry: Registry;
  service: WebhookService;
  jobs: AddressBook;
  /** Told when the user answers a chat's Allow card, so the chat can hear it. */
  onSubscriptionAnswered?: (chatId: string, jobId: string, allowed: boolean) => void;
}

const STATUS: Record<WebhookServiceError['code'], number> = {
  not_found: 404,
  invalid_input: 400,
  forbidden: 403,
  conflict: 409,
};

/** The service's refusals as the status they mean; anything else is a bug and is thrown. */
function send(reply: FastifyReply, run: () => unknown): unknown {
  try {
    return reply.code(200).send(run());
  } catch (err) {
    if (err instanceof WebhookServiceError) {
      return reply.code(STATUS[err.code]).send({ error: err.message, code: err.code });
    }
    throw err;
  }
}

async function sendAsync(reply: FastifyReply, run: () => Promise<unknown>): Promise<unknown> {
  try {
    return reply.code(200).send(await run());
  } catch (err) {
    if (err instanceof WebhookServiceError) {
      return reply.code(STATUS[err.code]).send({ error: err.message, code: err.code });
    }
    throw err;
  }
}

function invalid(reply: FastifyReply, error: z.ZodError): unknown {
  return reply.code(400).send({ error: 'invalid body', issues: error.issues });
}

/** Whether a person in the app is asking: anyone else who widens what reaches a job drops its full access. */
const by = (auth: { surfaceKind: string }): { person: boolean } => ({
  person: PERSONS_APP.has(auth.surfaceKind),
});

export function registerWebhookManagementRoutes(
  app: FastifyInstance,
  deps: WebhookRoutesDeps,
): void {
  const { service, registry } = deps;
  const rl = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  type Id = { Params: { id: string } };

  // Addresses made on their own, and what changes their secret.
  app.post(
    '/api/addresses',
    rl,
    authed(registry, async (req, reply, auth) => {
      const parsed = WebhookAddressCreate.safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () => ({ ...service.createAddress(parsed.data, by(auth)) }));
    }),
  );
  app.delete(
    '/api/addresses/:id',
    rl,
    authed<Id>(registry, async (req, reply) =>
      send(reply, () => ({ ok: true, ...service.deleteAddress(req.params.id) })),
    ),
  );
  app.post(
    '/api/addresses/:id/rotate-secret',
    rl,
    authed<Id>(registry, async (req, reply, auth) => {
      const parsed = WebhookRotate.safeParse(req.body ?? {});
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () => {
        const made = service.rotate(req.params.id, parsed.data.keepOldFor, by(auth));
        return { ...made, address: shownTo(made.address, auth) };
      });
    }),
  );
  app.post(
    '/api/addresses/:id/end-previous-secret',
    rl,
    authed<Id>(registry, async (req, reply, auth) =>
      send(reply, () => shownTo(service.endPreviousSecret(req.params.id), auth)),
    ),
  );
  app.post(
    '/api/addresses/:id/arm-handshake',
    rl,
    authed<Id>(registry, async (req, reply, auth) => {
      if (!PERSONS_APP.has(auth.surfaceKind)) {
        return reply.code(403).send(needsPerson('POST /api/addresses/:id/arm-handshake'));
      }
      return send(reply, () => service.armHandshake(req.params.id));
    }),
  );
  app.put(
    '/api/addresses/:id/groups',
    rl,
    authed<Id>(registry, async (req, reply, auth) => {
      const parsed = z
        .object({ groups: z.array(z.string().min(1)) })
        .strict()
        .safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () =>
        shownTo(service.setAddressGroups(req.params.id, parsed.data.groups, by(auth)), auth),
      );
    }),
  );

  // The request log.
  const query = (raw: unknown): z.SafeParseReturnType<unknown, WebhookRequestQuery> =>
    WebhookRequestQuery.safeParse(raw ?? {});
  app.get(
    '/api/addresses/:id/requests',
    authed<Id>(registry, async (req, reply, auth) => {
      const q = query(req.query);
      if (!q.success) return invalid(reply, q.error);
      return sendAsync(reply, () => service.requestsOfAddress(req.params.id, q.data, by(auth)));
    }),
  );
  app.get(
    '/api/webhook-groups/:id/requests',
    authed<Id>(registry, async (req, reply, auth) => {
      const q = query(req.query);
      if (!q.success) return invalid(reply, q.error);
      return sendAsync(reply, () => service.requestsOfGroup(req.params.id, q.data, by(auth)));
    }),
  );
  app.get(
    '/api/webhook-requests/:requestId',
    authed<{ Params: { requestId: string } }>(registry, async (req, reply, auth) =>
      send(reply, () => service.getRequest(req.params.requestId, by(auth))),
    ),
  );

  // Groups.
  app.get(
    '/api/webhook-groups',
    authed(registry, async () => ({ groups: deps.jobs.listGroups() })),
  );
  app.post(
    '/api/webhook-groups',
    rl,
    authed(registry, async (req, reply) => {
      const parsed = WebhookGroupCreate.safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () =>
        wrap(() => deps.jobs.createGroup(parsed.data.name, parsed.data.addresses ?? [])),
      );
    }),
  );
  app.patch(
    '/api/webhook-groups/:id',
    rl,
    authed<Id>(registry, async (req, reply) => {
      const parsed = WebhookGroupPatch.safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () => wrap(() => deps.jobs.renameGroup(req.params.id, parsed.data.name)));
    }),
  );
  app.delete(
    '/api/webhook-groups/:id',
    rl,
    authed<Id>(registry, async (req, reply) =>
      send(reply, () => ({ ok: true, ...service.deleteGroup(req.params.id) })),
    ),
  );
  app.post(
    '/api/webhook-groups/:id/addresses',
    rl,
    authed<Id>(registry, async (req, reply, auth) => {
      const parsed = WebhookGroupMembers.safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () =>
        wrap(() => deps.jobs.addToGroup(req.params.id, parsed.data.addresses, by(auth))),
      );
    }),
  );
  app.post(
    '/api/webhook-groups/:id/addresses/remove',
    rl,
    authed<Id>(registry, async (req, reply) => {
      const parsed = WebhookGroupMembers.safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () =>
        wrap(() => deps.jobs.removeFromGroup(req.params.id, parsed.data.addresses)),
      );
    }),
  );

  // Which chats may use webhooks.
  app.get(
    '/api/webhook-access',
    authed(registry, async () => service.getAccess()),
  );
  app.put(
    '/api/webhook-access',
    rl,
    authed(registry, async (req, reply, auth) => {
      if (!PERSONS_APP.has(auth.surfaceKind)) {
        return reply.code(403).send(needsPerson('PUT /api/webhook-access'));
      }
      const parsed = WebhookAccess.safeParse(req.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      return send(reply, () => service.setAccess(parsed.data));
    }),
  );

  // Every chat's subscriptions, for the apps' Listening lists and a chat's Subscribed rows.
  app.get(
    '/api/webhook-subscriptions',
    authed(registry, async (_req, reply) =>
      send(reply, () => ({
        subscriptions: deps.jobs.subscriptions.list().map((s) => ({
          ...service.viewSubscription(s),
          chatId: s.chatId,
          ...(s.outsideAccess !== undefined ? { outsideAccess: s.outsideAccess } : {}),
          ...(s.expiresAt !== undefined ? { expiresAt: s.expiresAt } : {}),
        })),
      })),
    ),
  );

  // A chat's Allow card.
  type Job = { Params: { jobId: string } };
  app.delete(
    '/api/webhook-subscriptions/:jobId',
    rl,
    authed<Job>(registry, async (req, reply) =>
      send(reply, () => {
        if (!deps.jobs.unsubscribe(req.params.jobId)) {
          throw new WebhookServiceError('not_found', `no subscription ${req.params.jobId}`);
        }
        return { state: 'gone' };
      }),
    ),
  );
  app.get(
    '/api/webhook-subscriptions/:jobId',
    authed<Job>(registry, async (req, reply) =>
      send(reply, () => service.subscriptionState(req.params.jobId)),
    ),
  );
  app.post(
    '/api/webhook-subscriptions/:jobId/allow',
    rl,
    authed<Job>(registry, async (req, reply, auth) => {
      if (!PERSONS_APP.has(auth.surfaceKind)) {
        return reply.code(403).send(needsPerson('POST /api/webhook-subscriptions/:jobId/allow'));
      }
      return send(reply, () => {
        const r = service.allowSubscription(req.params.jobId);
        deps.onSubscriptionAnswered?.(r.chatId, req.params.jobId, true);
        return { state: 'allowed', chatId: r.chatId, access: r.access };
      });
    }),
  );
  app.post(
    '/api/webhook-subscriptions/:jobId/deny',
    rl,
    authed<Job>(registry, async (req, reply) =>
      send(reply, () => {
        const chatId = service.subscriptionState(req.params.jobId).chatId;
        service.denySubscription(req.params.jobId);
        if (chatId !== undefined) deps.onSubscriptionAnswered?.(chatId, req.params.jobId, false);
        return { state: 'gone' };
      }),
    ),
  );
}

/** A store's validation refusal as the service's. */
function wrap<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    throw asServiceError(err);
  }
}
