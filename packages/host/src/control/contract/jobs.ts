import { z } from 'zod';
import { route } from './route.js';

/** `chatId` is baked in by the MCP child, so a watch only ever belongs to the calling chat. */
const WebhookWatchBody = z
  .object({
    chatId: z.string().min(1),
    jobId: z.string().min(1).optional(),
    filter: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    until: z.string().optional(),
    for: z.union([z.string(), z.number()]).optional(),
  })
  .strict();
const WebhookWatchListQuery = z.object({ chatId: z.string().min(1) }).strict();
const WebhookWatchCancelBody = z
  .object({ chatId: z.string().min(1), id: z.string().min(1) })
  .strict();

export const webhookWatch = route({
  method: 'POST',
  path: '/internal/webhook-watch',
  body: WebhookWatchBody,
  result: z.object({
    ok: z.boolean(),
    id: z.string(),
    hookPath: z.string().optional(),
    secret: z.string().optional(),
    tapping: z.string().optional(),
    expiresAt: z.string().optional(),
  }),
});

export const webhookWatchList = route({
  method: 'GET',
  path: '/internal/webhook-watch',
  query: WebhookWatchListQuery,
  result: z.object({ ok: z.boolean(), watches: z.array(z.unknown()) }),
});

export const webhookWatchCancel = route({
  method: 'POST',
  path: '/internal/webhook-watch/cancel',
  body: WebhookWatchCancelBody,
  result: z.object({ ok: z.boolean() }),
});
