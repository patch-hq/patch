// Server side of a chat's webhook tools (spec/08 § Webhook tools): answers
// `patch.webhooks.request` from the host. The calling chat's id comes with
// every request: it must be a chat on the host that sent it, and it is checked
// against the access list here, in one place, so no tool can forget to.
// Webhooks and groups arrive as the chat named them.

import { z } from 'zod';
import type { Logger } from 'pino';
import { needsPerson, type WireEvent } from '@patch/wire';
import {
  KeepOldFor,
  WebhookCheck as WebhookCheckSchema,
  WebhookHandshake as WebhookHandshakeSchema,
  webhookPreset,
  WebhookRequestQuery,
  type WebhookAddressPatch,
  type WebhookAddressView,
  type WebhookCheck,
} from '@patch/wire/jobs';
import type { HostLink } from '../../host-link.js';
import type { AddressBook } from './addresses.js';
import {
  asServiceError,
  BEARER_CHECK,
  WebhookServiceError,
  type WebhookService,
} from './service.js';

const BRIDGE_SURFACE_ID = 'webhooks-rpc-bridge';

const name = z.string().min(1);
const names = z.array(name);
const Bodies = {
  list: z.object({ group: name.optional() }).strict(),
  get: z.object({ webhook: name, showSecret: z.boolean().optional() }).strict(),
  create: z
    .object({
      name,
      sender: name,
      secret: name.optional(),
      check: WebhookCheckSchema.optional(),
      handshake: WebhookHandshakeSchema.optional(),
      groups: names.optional(),
    })
    .strict(),
  update: z
    .object({
      webhook: name,
      name: name.optional(),
      sender: name.optional(),
      secret: name.optional(),
      check: WebhookCheckSchema.optional(),
      handshake: WebhookHandshakeSchema.nullable().optional(),
    })
    .strict(),
  rotate: z.object({ webhook: name, keepOldFor: KeepOldFor.optional() }).strict(),
  end_previous_secret: z.object({ webhook: name }).strict(),
  delete: z.object({ webhook: name }).strict(),
  groups: z.object({}).strict(),
  group_create: z.object({ name, webhooks: names.optional() }).strict(),
  group_rename: z.object({ group: name, name }).strict(),
  group_delete: z.object({ group: name }).strict(),
  group_add: z.object({ group: name, webhooks: names.min(1) }).strict(),
  group_remove: z.object({ group: name, webhooks: names.min(1) }).strict(),
  requests: WebhookRequestQuery.extend({
    webhook: name.optional(),
    group: name.optional(),
  }).strict(),
  request: z.object({ id: name }).strict(),
  subscribe: z
    .object({ webhook: name.optional(), group: name.optional(), filter: name, description: name })
    .strict(),
  subscription_update: z
    .object({ subscription: name, filter: name.optional(), description: name.optional() })
    .strict(),
  subscriptions: z.object({}).strict(),
  unsubscribe: z.object({ subscription: name }).strict(),
} as const;

export interface WebhooksBridgeOptions {
  link: HostLink;
  service: WebhookService;
  jobs: AddressBook;
  /** The host a chat lives on. */
  chatHost: (chatId: string) => Promise<string | null>;
  logger: Logger;
}

type ReplyError = NonNullable<Extract<WireEvent, { type: 'patch.webhooks.response' }>['error']>;

/** Exactly one of two names: the tool's "one of". */
function oneOf(a: string | undefined, b: string | undefined, what: string): void {
  if ((a === undefined) === (b === undefined)) {
    throw new WebhookServiceError('invalid_input', `give exactly one of ${what}`);
  }
}

export function attachWebhooksRpcBridge(opts: WebhooksBridgeOptions): () => void {
  const { link, service, jobs, chatHost, logger } = opts;

  const info = (a: WebhookAddressView, secrets: boolean, listeners = true): unknown => {
    const d = service.describe(a, secrets);
    if (!listeners) delete d.listeners;
    return d;
  };

  async function run(
    chatId: string,
    op: Op,
    raw: unknown,
    restricted: true | undefined,
  ): Promise<unknown> {
    const parsed = Bodies[op].safeParse(raw ?? {});
    if (!parsed.success) {
      throw new WebhookServiceError(
        'invalid_input',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    const body = parsed.data as Record<string, any>;
    switch (op) {
      case 'list': {
        const group = body['group'] ? service.resolveGroup(body['group']) : undefined;
        const all = jobs
          .listAddresses()
          .filter((a) => group === undefined || a.groups?.includes(group.id));
        return { webhooks: all.map((a) => info(a, false, false)) };
      }
      case 'get': {
        const a = service.resolveAddress(body['webhook']);
        // An existing secret is a person's only: holding one sends as the sender.
        if (body['showSecret'] === true) {
          throw new WebhookServiceError(
            'forbidden',
            needsPerson("see a webhook's existing secret (rotate it to get a new one)").message,
          );
        }
        return info(a, false);
      }
      case 'create': {
        service.requireAccess(chatId);
        const groups = (body['groups'] ?? []).map((g: string) => service.resolveGroup(g).id);
        const made = service.createAddress({
          name: body['name'],
          ...service.senderToCheck(body['sender'], body['check']),
          ...(body['secret'] !== undefined ? { secret: body['secret'] } : {}),
          ...(body['handshake'] !== undefined ? { handshake: body['handshake'] } : {}),
          ...(groups.length > 0 ? { groups } : {}),
        });
        return {
          webhook: info(made.address, true),
          path: `/api/webhooks/${made.address.id}`,
          ...(made.secret !== undefined ? { secret: made.secret } : {}),
          ...(made.address.preset &&
          body['secret'] === undefined &&
          webhookNeedsOwnSecret(made.address)
            ? {
                note: 'This sender makes its own signing secret: give it to this webhook with patch_webhook_update (secret).',
              }
            : {}),
        };
      }
      case 'update': {
        service.requireAccess(chatId);
        const a = service.resolveAddress(body['webhook']);
        return info(jobs.patchAddress(a.id, updatePatch(service, a, body)), false);
      }
      case 'rotate': {
        service.requireAccess(chatId);
        const r = service.rotate(body['webhook'], body['keepOldFor']);
        return {
          webhook: info(r.address, false),
          secret: r.secret,
          ...(r.address.previousSecret
            ? { oldSecretValidUntil: new Date(r.address.previousSecret.until).toISOString() }
            : {}),
        };
      }
      case 'end_previous_secret': {
        service.requireAccess(chatId);
        return info(service.endPreviousSecret(body['webhook']), false);
      }
      case 'delete': {
        service.requireAccess(chatId);
        const r = service.deleteAddress(body['webhook']);
        return { ok: true, endedSubscriptions: r.endedSubscriptions };
      }
      case 'groups':
        return {
          groups: jobs.listGroups().map((g) => ({
            id: g.id,
            name: g.name,
            webhooks: g.addresses.map((id) => jobs.getAddress(id)?.name ?? id),
          })),
        };
      case 'group_create': {
        service.requireAccess(chatId);
        const ids = (body['webhooks'] ?? []).map((w: string) => service.resolveAddress(w).id);
        return jobs.createGroup(body['name'], ids);
      }
      case 'group_rename': {
        service.requireAccess(chatId);
        return jobs.renameGroup(service.resolveGroup(body['group']).id, body['name']);
      }
      case 'group_delete': {
        service.requireAccess(chatId);
        const r = service.deleteGroup(body['group']);
        return { ok: true, endedSubscriptions: r.endedSubscriptions };
      }
      case 'group_add':
      case 'group_remove': {
        service.requireAccess(chatId);
        const g = service.resolveGroup(body['group']);
        const ids = body['webhooks'].map((w: string) => service.resolveAddress(w).id);
        return op === 'group_add' ? jobs.addToGroup(g.id, ids) : jobs.removeFromGroup(g.id, ids);
      }
      case 'requests': {
        service.requireAccess(chatId);
        oneOf(body['webhook'], body['group'], '`webhook` and `group`');
        const { webhook, group, ...query } = body;
        return webhook !== undefined
          ? service.requestsOfAddress(webhook, query)
          : service.requestsOfGroup(group, query);
      }
      case 'request': {
        service.requireAccess(chatId);
        return service.getRequest(body['id']);
      }
      case 'subscribe': {
        oneOf(body['webhook'], body['group'], '`webhook` and `group`');
        const r = service.subscribe(
          chatId,
          body['webhook'] !== undefined
            ? { kind: 'webhook', id: body['webhook'] }
            : { kind: 'group', id: body['group'] },
          body['filter'],
          body['description'],
          restricted,
        );
        return {
          subscription: r.subscription,
          pending: r.pending,
          target: r.target,
          targetKind: body['webhook'] !== undefined ? 'webhook' : 'group',
          ...(r.pending
            ? {
                message:
                  'This chat is not on the webhook access list, so the subscription is switched off until the user allows it. They have been asked in the chat.',
              }
            : {}),
        };
      }
      case 'subscription_update':
        return service.updateSubscription(chatId, body['subscription'], {
          filter: body['filter'],
          description: body['description'],
          restricted,
        });
      case 'subscriptions':
        return { subscriptions: service.subscriptions(chatId) };
      case 'unsubscribe':
        service.unsubscribe(chatId, body['subscription']);
        return { ok: true };
    }
  }

  return link.onEvent((event, fromHostId) => {
    if (event.type !== 'patch.webhooks.request') return;
    if (fromHostId === null) {
      logger.error(
        { requestId: event.requestId, op: event.op },
        'webhooks-rpc-bridge: request with no originating host; dropping (cannot route a reply)',
      );
      return;
    }
    const send = (response: WireEvent): void => {
      link.sendTo(fromHostId, BRIDGE_SURFACE_ID, response);
    };
    const refuse = (code: ReplyError['code'], message: string): void =>
      send({
        type: 'patch.webhooks.response',
        requestId: event.requestId,
        ok: false,
        error: { code, message },
      });
    void chatHost(event.chatId)
      .then((host) => {
        if (host !== fromHostId) {
          return refuse('forbidden', needsPerson('use webhooks as a chat on another host').message);
        }
        return run(event.chatId, event.op, event.body, event.restricted).then((result) =>
          send({ type: 'patch.webhooks.response', requestId: event.requestId, ok: true, result }),
        );
      })
      .catch((raw: unknown) => {
        const err = asServiceError(raw);
        if (err instanceof WebhookServiceError) return refuse(err.code, err.message);
        logger.error(
          { err: err.message, op: event.op, requestId: event.requestId },
          'webhooks-rpc-bridge: handler threw',
        );
        refuse('internal', err.message);
      });
  });
}

type Op = keyof typeof Bodies;

/**
 * What `patch_webhook_update` writes. A sender change replaces the check and handshake with the
 * new sender's; without one, `check` and `handshake` change only a webhook that is already
 * "other". `secret` is refused where nothing is checked.
 */
function updatePatch(
  service: WebhookService,
  current: WebhookAddressView,
  body: Record<string, any>,
): WebhookAddressPatch {
  const sender: string = body['sender'] ?? service.senderLabel(current);
  const isOther = sender.trim().toLowerCase() === 'other';
  const keepsOther =
    isOther && body['check'] === undefined && service.senderLabel(current) === 'other';
  const patch: WebhookAddressPatch = {};
  if (body['name'] !== undefined) patch.name = body['name'];
  if (body['handshake'] !== undefined && !isOther) {
    throw new WebhookServiceError('invalid_input', '`handshake` goes only with sender "other"');
  }
  if (body['sender'] !== undefined && !keepsOther) {
    Object.assign(patch, senderPatch(service.senderToCheck(sender, body['check'])));
  } else if (body['check'] !== undefined) {
    if (!isOther) {
      throw new WebhookServiceError('invalid_input', '`check` goes only with sender "other"');
    }
    patch.check = body['check'];
  }
  if (body['handshake'] !== undefined) patch.handshake = body['handshake'];
  if (body['secret'] !== undefined) {
    const check = patch.check ?? current.check;
    if (check.type === 'none') {
      throw new WebhookServiceError('invalid_input', 'a webhook with no check has no secret');
    }
    patch.secret = body['secret'];
  }
  return patch;
}

/** What a sender change writes: the check, and the preset it came from (or none). */
function senderPatch(s: { preset?: string; bearer?: true; check?: WebhookCheck }): {
  preset: string | null;
  check: WebhookCheck;
  handshake: NonNullable<ReturnType<typeof webhookPreset>>['handshake'] | null;
} {
  if (s.preset !== undefined) {
    const p = webhookPreset(s.preset)!;
    return { preset: p.id, check: p.check, handshake: p.handshake ?? null };
  }
  return {
    preset: null,
    handshake: null,
    check: s.bearer ? BEARER_CHECK : (s.check as WebhookCheck),
  };
}

/** A sender that picks its own signing secret, so the one generated here is not the one to use. */
function webhookNeedsOwnSecret(a: WebhookAddressView): boolean {
  return webhookPreset(a.preset)?.secret === 'provided';
}
