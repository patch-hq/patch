import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';
import { WEBHOOK_TOOL_TEXT as T } from './webhookToolText.js';

/** The argument types here; the words for each are in `webhookToolText.ts`. */
export function registerWebhooks(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;
  const chatId = caller.chatId;
  const words = (tool: keyof typeof T, p: string): string =>
    (T[tool].params as Record<string, string>)[p] as string;
  const str = (tool: keyof typeof T, p: string) => z.string().min(1).describe(words(tool, p));
  const strs = (tool: keyof typeof T, p: string) =>
    z.array(z.string().min(1)).describe(words(tool, p));
  const num = (tool: keyof typeof T, p: string) =>
    z.number().int().describe(words(tool, p)).optional();

  server.registerTool(
    'patch_webhooks',
    {
      description: T.patch_webhooks.description,
      inputSchema: { group: str('patch_webhooks', 'group').optional() },
    },
    async (a) => run(contract.webhookList, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_webhook_get',
    {
      description: T.patch_webhook_get.description,
      inputSchema: { webhook: str('patch_webhook_get', 'webhook') },
    },
    async (a) => run(contract.webhookGet, { body: { chatId, ...a } }),
  );
  server.registerTool(
    'patch_webhook_create',
    {
      description: T.patch_webhook_create.description,
      inputSchema: {
        name: str('patch_webhook_create', 'name'),
        sender: str('patch_webhook_create', 'sender'),
        groups: strs('patch_webhook_create', 'groups').optional(),
      },
    },
    async (a) => run(contract.webhookCreate, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_webhook_update',
    {
      description: T.patch_webhook_update.description,
      inputSchema: {
        webhook: str('patch_webhook_update', 'webhook'),
        name: str('patch_webhook_update', 'name').optional(),
        sender: str('patch_webhook_update', 'sender').optional(),
      },
    },
    async (a) => run(contract.webhookUpdate, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_webhook_rotate_secret',
    {
      description: T.patch_webhook_rotate_secret.description,
      inputSchema: {
        webhook: str('patch_webhook_rotate_secret', 'webhook'),
        keep_old_for: z
          .enum(['none', '1h', '24h', '7d'])
          .describe(T.patch_webhook_rotate_secret.params.keep_old_for)
          .optional(),
      },
    },
    async ({ webhook, keep_old_for }) =>
      run(contract.webhookRotate, {
        body: definedOnly({ chatId, webhook, keepOldFor: keep_old_for }),
      }),
  );
  server.registerTool(
    'patch_webhook_delete',
    {
      description: T.patch_webhook_delete.description,
      inputSchema: { webhook: str('patch_webhook_delete', 'webhook') },
    },
    async (a) => run(contract.webhookDelete, { body: { chatId, ...a } }),
  );

  server.registerTool(
    'patch_webhook_groups',
    { description: T.patch_webhook_groups.description, inputSchema: {} },
    async () => run(contract.webhookGroups, { body: { chatId } }),
  );
  server.registerTool(
    'patch_webhook_group_create',
    {
      description: T.patch_webhook_group_create.description,
      inputSchema: {
        name: str('patch_webhook_group_create', 'name'),
        webhooks: strs('patch_webhook_group_create', 'webhooks').optional(),
      },
    },
    async (a) => run(contract.webhookGroupCreate, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_webhook_group_rename',
    {
      description: T.patch_webhook_group_rename.description,
      inputSchema: {
        group: str('patch_webhook_group_rename', 'group'),
        name: str('patch_webhook_group_rename', 'name'),
      },
    },
    async (a) => run(contract.webhookGroupRename, { body: { chatId, ...a } }),
  );
  server.registerTool(
    'patch_webhook_group_delete',
    {
      description: T.patch_webhook_group_delete.description,
      inputSchema: { group: str('patch_webhook_group_delete', 'group') },
    },
    async (a) => run(contract.webhookGroupDelete, { body: { chatId, ...a } }),
  );
  server.registerTool(
    'patch_webhook_group_add',
    {
      description: T.patch_webhook_group_add.description,
      inputSchema: {
        group: str('patch_webhook_group_add', 'group'),
        webhooks: strs('patch_webhook_group_add', 'webhooks'),
      },
    },
    async (a) => run(contract.webhookGroupAdd, { body: { chatId, ...a } }),
  );
  server.registerTool(
    'patch_webhook_group_remove',
    {
      description: T.patch_webhook_group_remove.description,
      inputSchema: {
        group: str('patch_webhook_group_remove', 'group'),
        webhooks: strs('patch_webhook_group_remove', 'webhooks'),
      },
    },
    async (a) => run(contract.webhookGroupRemove, { body: { chatId, ...a } }),
  );

  server.registerTool(
    'patch_webhook_requests',
    {
      description: T.patch_webhook_requests.description,
      inputSchema: {
        webhook: str('patch_webhook_requests', 'webhook').optional(),
        group: str('patch_webhook_requests', 'group').optional(),
        filter: str('patch_webhook_requests', 'filter').optional(),
        since: str('patch_webhook_requests', 'since').optional(),
        last: num('patch_webhook_requests', 'last'),
        limit: num('patch_webhook_requests', 'limit'),
        cursor: str('patch_webhook_requests', 'cursor').optional(),
      },
    },
    async (a) => run(contract.webhookRequests, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_webhook_request',
    {
      description: T.patch_webhook_request.description,
      inputSchema: { id: str('patch_webhook_request', 'id') },
    },
    async (a) => run(contract.webhookRequest, { body: { chatId, ...a } }),
  );

  server.registerTool(
    'patch_subscribe',
    {
      description: T.patch_subscribe.description,
      inputSchema: {
        webhook: str('patch_subscribe', 'webhook').optional(),
        group: str('patch_subscribe', 'group').optional(),
        filter: str('patch_subscribe', 'filter'),
        description: str('patch_subscribe', 'description'),
      },
    },
    async (a) => run(contract.webhookSubscribe, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_subscription_update',
    {
      description: T.patch_subscription_update.description,
      inputSchema: {
        subscription: str('patch_subscription_update', 'subscription'),
        filter: str('patch_subscription_update', 'filter').optional(),
        description: str('patch_subscription_update', 'description').optional(),
      },
    },
    async (a) => run(contract.webhookSubscriptionUpdate, { body: definedOnly({ chatId, ...a }) }),
  );
  server.registerTool(
    'patch_subscriptions',
    { description: T.patch_subscriptions.description, inputSchema: {} },
    async () => run(contract.webhookSubscriptions, { body: { chatId } }),
  );
  server.registerTool(
    'patch_unsubscribe',
    {
      description: T.patch_unsubscribe.description,
      inputSchema: { subscription: str('patch_unsubscribe', 'subscription') },
    },
    async (a) => run(contract.webhookUnsubscribe, { body: { chatId, ...a } }),
  );
}
