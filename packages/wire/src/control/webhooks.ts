// A chat's webhook tools (spec/08 § Webhook tools). Each route carries the
// calling chat's id (`chatId`, put there by the MCP child, never by the model)
// and the tool's arguments; the host relays it to the server, which checks the
// chat against the access list and does the work.

import { z } from 'zod';
import { WebhookCheck, WebhookHandshake } from '../webhook.js';
import { route } from './route.js';

const chat = { chatId: z.string().min(1) };
const name = z.string().min(1);
const names = z.array(name);
const keepOldFor = z.enum(['none', '1h', '24h', '7d']);

const body = <S extends z.ZodRawShape>(shape: S) => z.object({ ...chat, ...shape }).strict();
const post = <B extends z.ZodTypeAny>(op: string, b: B) =>
  route({
    method: 'POST',
    path: `/internal/webhooks/${op}`,
    body: b,
    // The server's answer, passed on as it came.
    result: z.unknown(),
  });

export const webhookList = post('list', body({ group: name.optional() }));
export const webhookGet = post('get', body({ webhook: name, showSecret: z.boolean().optional() }));
export const webhookCreate = post(
  'create',
  body({
    name,
    sender: name,
    secret: name.optional(),
    check: WebhookCheck.optional(),
    handshake: WebhookHandshake.optional(),
    groups: names.optional(),
  }),
);
export const webhookUpdate = post(
  'update',
  body({
    webhook: name,
    name: name.optional(),
    sender: name.optional(),
    secret: name.optional(),
    check: WebhookCheck.optional(),
    /** `null` removes the handshake. */
    handshake: WebhookHandshake.nullable().optional(),
  }),
);
export const webhookRotate = post(
  'rotate',
  body({ webhook: name, keepOldFor: keepOldFor.optional() }),
);
export const webhookEndPrevious = post('end_previous_secret', body({ webhook: name }));
export const webhookDelete = post('delete', body({ webhook: name }));

export const webhookGroups = post('groups', body({}));
export const webhookGroupCreate = post('group_create', body({ name, webhooks: names.optional() }));
export const webhookGroupRename = post('group_rename', body({ group: name, name }));
export const webhookGroupDelete = post('group_delete', body({ group: name }));
export const webhookGroupAdd = post('group_add', body({ group: name, webhooks: names.min(1) }));
export const webhookGroupRemove = post(
  'group_remove',
  body({ group: name, webhooks: names.min(1) }),
);

export const webhookRequests = post(
  'requests',
  body({
    webhook: name.optional(),
    group: name.optional(),
    filter: name.optional(),
    since: name.optional(),
    last: z.number().int().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: name.optional(),
  }),
);
export const webhookRequest = post('request', body({ id: name }));

export const webhookSubscribe = post(
  'subscribe',
  body({
    webhook: name.optional(),
    group: name.optional(),
    filter: name,
    description: name,
  }),
);
export const webhookSubscriptionUpdate = post(
  'subscription_update',
  body({ subscription: name, filter: name.optional(), description: name.optional() }),
);
export const webhookSubscriptions = post('subscriptions', body({}));
export const webhookUnsubscribe = post('unsubscribe', body({ subscription: name }));

/** Every webhook tool route, by the op the server answers it as. */
export const WEBHOOK_ROUTES = {
  list: webhookList,
  get: webhookGet,
  create: webhookCreate,
  update: webhookUpdate,
  rotate: webhookRotate,
  end_previous_secret: webhookEndPrevious,
  delete: webhookDelete,
  groups: webhookGroups,
  group_create: webhookGroupCreate,
  group_rename: webhookGroupRename,
  group_delete: webhookGroupDelete,
  group_add: webhookGroupAdd,
  group_remove: webhookGroupRemove,
  requests: webhookRequests,
  request: webhookRequest,
  subscribe: webhookSubscribe,
  subscription_update: webhookSubscriptionUpdate,
  subscriptions: webhookSubscriptions,
  unsubscribe: webhookUnsubscribe,
} as const;
