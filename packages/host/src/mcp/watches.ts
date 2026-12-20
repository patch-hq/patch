import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerWatches(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_watch_webhook',
    {
      _meta: {
        blurb: 'Wakes this chat when a webhook fires, for a limited time, scoped to this chat.',
      },
      description:
        'Wake THIS chat when a webhook fires: each matching delivery arrives here as a new turn carrying the payload. You do NOT wait — call this and END your turn. It creates a new hook for this watch (the result gives `hookPath` and a bearer `secret`; the full URL is the server URL plus the path, see `patch hooks list`). `filter` is JSONata over `{ payload, headers, now }`. `until` (ISO 8601) or `for` ("2h", "90m") ends the watch; it also ends when this chat is archived. List with `patch_watch_webhook_list`, end early with `patch_watch_webhook_cancel`. Not for processes or files (that is `patch_watch`) and not for time (that is `patch_wake_me`).',
      inputSchema: {
        filter: z.string().optional(),
        message: z.string().optional(),
        until: z.string().optional(),
        for: z.union([z.string(), z.number()]).optional(),
      },
    },
    async (args) =>
      run(contract.webhookWatch, { body: definedOnly({ chatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_watch_webhook_list',
    {
      _meta: { blurb: "Lists this chat's webhook watches." },
      description:
        "List this chat's webhook watches: id, the hook it listens on, filter and expiry.",
      inputSchema: {},
    },
    async () => run(contract.webhookWatchList, { query: { chatId: caller.chatId } }),
  );

  server.registerTool(
    'patch_watch_webhook_cancel',
    {
      _meta: { blurb: "Ends one of this chat's webhook watches." },
      description:
        "End one of this chat's webhook watches by id (from `patch_watch_webhook` or `patch_watch_webhook_list`). A hook created for the watch stops existing with it.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      run(contract.webhookWatchCancel, {
        body: { chatId: caller.chatId, id },
      }),
  );

  server.registerTool(
    'patch_wake_status',
    {
      _meta: { blurb: "Reads this chat's pending self-wake or loop without changing it." },
      description:
        "Read this chat's pending self-wake or loop (next fire time, cadence, cutoff) without changing it. `pending` is null if none. Use this to confirm a loop is armed instead of re-calling patch_loop.",
      inputSchema: {},
    },
    async () => run(contract.wakeStatus, { body: { chatId: caller.chatId } }),
  );

  server.registerTool(
    'patch_cancel_wake',
    {
      _meta: { blurb: "Cancels this chat's pending self-wake." },
      description:
        "Cancel this chat's pending self-wake — a one-shot `patch_wake_me` OR a `patch_loop` (stop the loop). No-op if none is pending. Use when the reminder condition is satisfied and you should stop nagging.",
      inputSchema: {},
    },
    async () => run(contract.wakeCancel, { body: { chatId: caller.chatId } }),
  );
}
