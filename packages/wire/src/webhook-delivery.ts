import { z } from 'zod';

/**
 * A chat's subscription or watch delivering a webhook request (spec/08 § Subscriptions): who sent
 * it and the one line the chat gave for what it waits for. Rides on the `job` source so the host
 * writes a typed `webhook` trigger line instead of the surface guessing from the message's text.
 */
export const WebhookDelivery = z
  .object({
    /** The webhook that took the request ("Phone"). */
    sender: z.string().min(1),
    /** The subscription's line, or the watch's name. */
    line: z.string(),
  })
  .strict();
export type WebhookDelivery = z.infer<typeof WebhookDelivery>;
