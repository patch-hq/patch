// Server side of a chat's webhook tools (spec/08 § Webhook tools): answers
// `patch.webhooks.request` from the host. `needOf` says what each tool needs a
// person's word for, in one place, so no tool can forget to. Webhooks and
// groups arrive as the chat named them.

import { z } from 'zod';
import type { Logger } from 'pino';
import type { ApprovalRequired, SensitiveRefusal, WireEvent } from '@patch/wire';
import {
  armsHandshake,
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
import type { Permissions } from '../../permissions/permit.js';
import { wordsFor } from '../../permissions/answer.js';
import {
  askingAll,
  named,
  need,
  use,
  without,
  wordsOf,
  type Need,
} from '../../permissions/stance.js';
import { askedByHost } from '../outside-access.js';
import type { AddressBook } from './addresses.js';
import { hideSecrets } from './redact.js';
import {
  asServiceError,
  BEARER_CHECK,
  WebhookServiceError,
  type WebhookService,
} from './service.js';

const BRIDGE_SURFACE_ID = 'webhooks-rpc-bridge';

const name = z.string().min(1);
const names = z.array(name);
export const Bodies = {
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

/** The operations that only read what their card names. */
const READS: ReadonlySet<Op> = new Set(['list', 'groups', 'get', 'requests', 'request']);

export interface WebhooksBridgeOptions {
  link: HostLink;
  service: WebhookService;
  jobs: AddressBook;
  permissions: Pick<Permissions, 'permit' | 'isItself' | 'refusal'>;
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
  const { link, service, jobs, permissions, logger } = opts;

  const info = (a: WebhookAddressView, secrets: boolean, listeners = true): unknown => {
    const d = service.describe(a, secrets);
    if (!listeners) delete d.listeners;
    return d;
  };

  const webhookNamed = (ref: string): string => {
    const { name, id } = service.resolveAddress(ref);
    return named(name, id);
  };
  const groupNamed = (ref: string): string => {
    const { name, id } = service.resolveGroup(ref);
    return named(name, id);
  };

  const hide = (text: string): string => hideSecrets(text, jobs.listAddresses());

  /** What a person must allow for this; nothing for what any chat may do with its own subscriptions. */
  function needOf(chatId: string, op: Op, body: Body): Need | undefined {
    const change = (
      webhook: string | undefined,
      does: string,
      shows: NonNullable<Need['shows']>,
      value?: unknown,
    ): Need =>
      need(
        'webhook.change',
        { webhook, change: does, value: wordsOf(without(value, ['secret'])) },
        { shows },
      );
    switch (op) {
      case 'subscriptions':
      case 'unsubscribe':
        return undefined;
      case 'list':
      case 'groups':
        return need(
          'webhook.read',
          { what: 'The webhooks and their settings' },
          { freeInOrdinary: true },
        );
      case 'get':
        return body['showSecret'] === true
          ? need(
              'webhook.secret',
              { webhook: webhookNamed(body['webhook']) },
              { showsQuery: ['webhook', 'showSecret'] },
            )
          : need(
              'webhook.read',
              { webhook: webhookNamed(body['webhook']), what: 'Its settings' },
              { showsQuery: ['webhook', 'showSecret'], freeInOrdinary: true },
            );
      case 'create': {
        const made = change(body['name'], 'Create a webhook', 'all', body);
        const arms = armsHandshake({
          ...service.senderToCheck(body['sender'], body['check']),
          handshake: body['handshake'],
          secret: body['secret'],
        });
        return arms
          ? { ...made, uses: [...made.uses, use('webhook.handshake', { webhook: body['name'] })] }
          : made;
      }
      case 'update': {
        const { webhook, ...rest } = body;
        return change(webhookNamed(webhook), 'Change its settings', 'all', rest);
      }
      case 'rotate':
        return change(
          webhookNamed(body['webhook']),
          'Make a new secret',
          ['webhook', 'keepOldFor'],
          body['keepOldFor'],
        );
      case 'end_previous_secret':
        return change(webhookNamed(body['webhook']), 'Stop accepting its previous secret', [
          'webhook',
        ]);
      case 'delete':
        return change(webhookNamed(body['webhook']), 'Delete it', ['webhook']);
      case 'group_create':
        return change(
          body['name'],
          'Create a group',
          ['name', 'webhooks'],
          (body['webhooks'] ?? []).map(webhookNamed),
        );
      case 'group_rename':
        return change(groupNamed(body['group']), 'Rename a group', ['group', 'name'], body['name']);
      case 'group_delete':
        return change(groupNamed(body['group']), 'Delete a group', ['group']);
      case 'group_add':
      case 'group_remove':
        return change(
          groupNamed(body['group']),
          op === 'group_add' ? 'Add webhooks to a group' : 'Take webhooks out of a group',
          ['group', 'webhooks'],
          body['webhooks'].map(webhookNamed),
        );
      case 'requests': {
        oneOf(body['webhook'], body['group'], '`webhook` and `group`');
        const webhook =
          body['webhook'] !== undefined ? webhookNamed(body['webhook']) : groupNamed(body['group']);
        return need(
          'webhook.read',
          { webhook, what: 'The requests it received' },
          { showsQuery: ['webhook', 'group'] },
        );
      }
      case 'request':
        return need(
          'webhook.read',
          { webhook: service.getRequest(body['id']).addressName, what: `Request ${body['id']}` },
          { showsQuery: ['id'] },
        );
      case 'subscribe': {
        oneOf(body['webhook'], body['group'], '`webhook` and `group`');
        const target =
          body['webhook'] !== undefined ? webhookNamed(body['webhook']) : groupNamed(body['group']);
        const { filter, description } = body;
        return need(
          'webhook.subscribe',
          { target, filter: hide(filter), description },
          { shows: ['webhook', 'group', 'filter', 'description'] },
        );
      }
      // What was approved is one filter: a changed one lets other requests start this chat.
      case 'subscription_update': {
        const now = service.subscription(chatId, body['subscription']);
        const filter: string | null = body['filter'] ?? now.filter;
        return need(
          'webhook.subscribe',
          {
            target: named(now.target?.name, now.target?.id ?? now.id),
            filter: filter === null ? undefined : hide(filter),
            description: body['description'] ?? now.description,
          },
          { shows: ['subscription', 'filter', 'description'] },
        );
      }
    }
  }

  function parse(op: Op, raw: unknown): Body {
    const parsed = Bodies[op].safeParse(raw ?? {});
    if (!parsed.success) {
      throw new WebhookServiceError(
        'invalid_input',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    return parsed.data as Body;
  }

  async function run(
    chatId: string,
    op: Op,
    body: Body,
    restricted: true | undefined,
  ): Promise<unknown> {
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
        return info(a, body['showSecret'] === true);
      }
      case 'create': {
        const groups = (body['groups'] ?? []).map((g: string) => service.resolveGroup(g).id);
        const input = {
          name: body['name'],
          ...service.senderToCheck(body['sender'], body['check']),
          ...(body['secret'] !== undefined ? { secret: body['secret'] } : {}),
          ...(body['handshake'] !== undefined ? { handshake: body['handshake'] } : {}),
          ...(groups.length > 0 ? { groups } : {}),
        };
        const made = service.createAddress(input, askedByHost);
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
        const a = service.resolveAddress(body['webhook']);
        return info(jobs.patchAddress(a.id, updatePatch(service, a, body)), false);
      }
      case 'rotate': {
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
        return info(service.endPreviousSecret(body['webhook']), false);
      }
      case 'delete': {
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
        const ids = (body['webhooks'] ?? []).map((w: string) => service.resolveAddress(w).id);
        return jobs.createGroup(body['name'], ids);
      }
      case 'group_rename': {
        return jobs.renameGroup(service.resolveGroup(body['group']).id, body['name']);
      }
      case 'group_delete': {
        const r = service.deleteGroup(body['group']);
        return { ok: true, endedSubscriptions: r.endedSubscriptions };
      }
      case 'group_add':
      case 'group_remove': {
        const g = service.resolveGroup(body['group']);
        const ids = body['webhooks'].map((w: string) => service.resolveAddress(w).id);
        return op === 'group_add' ? jobs.addToGroup(g.id, ids) : jobs.removeFromGroup(g.id, ids);
      }
      case 'requests': {
        const { webhook, group, ...query } = body;
        return webhook !== undefined
          ? service.requestsOfAddress(webhook, query)
          : service.requestsOfGroup(group, query);
      }
      case 'request': {
        return service.getRequest(body['id']);
      }
      case 'subscribe': {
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
          target: r.target,
          targetKind: body['webhook'] !== undefined ? 'webhook' : 'group',
        };
      }
      case 'subscription_update':
        return service.updateSubscription(chatId, body['subscription'], {
          filter: body['filter'],
          description: body['description'],
          restricted,
        });
      case 'subscriptions':
        // Asked by nobody, so a webhook goes by name: its id is the address its sender posts to.
        return {
          subscriptions: service.subscriptions(chatId).map(({ webhook, ...s }) => ({
            ...s,
            ...(webhook ? { webhook: { name: webhook.name } } : {}),
          })),
        };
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
    const { chatId, op, requestId, approvalId, restricted } = event;
    const send = (
      answer: Omit<Extract<WireEvent, { type: 'patch.webhooks.response' }>, 'type' | 'requestId'>,
    ): void => {
      link.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.webhooks.response',
        requestId,
        ...answer,
      });
    };
    const refuse = (code: ReplyError['code'], message: string): void =>
      send({ ok: false, error: { code, message } });
    const refuseSensitive = (sensitive: ApprovalRequired | SensitiveRefusal): void =>
      send({ ok: false, error: { code: 'forbidden', message: wordsFor(sensitive) }, sensitive });

    const answer = async (): Promise<void> => {
      const asker = { hostId: fromHostId, chatId, approvalId, restricted };
      if (!(await permissions.isItself(asker))) {
        return refuseSensitive(permissions.refusal('never_for_agents'));
      }
      const body = parse(op, event.body);
      const wants = needOf(chatId, op, body);
      const reads = READS.has(op);
      const sent = { reads, method: 'webhooks', path: op, [reads ? 'query' : 'body']: body };
      const asking = wants && askingAll(wants, sent, hide);
      const permission =
        asking && (await permissions.permit({ asker, ...asking, runs: { op, body } }));
      if (permission?.ok === false) return refuseSensitive(permission.refusal);
      send({ ok: true, result: await run(chatId, op, body, restricted) });
    };
    void answer().catch((raw: unknown) => {
      const err = asServiceError(raw);
      if (err instanceof WebhookServiceError) return refuse(err.code, err.message);
      logger.error({ err: err.message, op, requestId }, 'webhooks-rpc-bridge: handler threw');
      refuse('internal', err.message);
    });
  });
}

type Op = keyof typeof Bodies;
type Body = Record<string, any>;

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
