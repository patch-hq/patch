import { z } from 'zod';
import { route } from './route.js';

/** The MCP child bakes `chatId` from PATCH_CHAT_ID, so a tool call only ever acts on its OWN chat. A goal with `items` is a checklist; the host gives every goal and item its id. */
const GoalSetBody = z
  .object({
    chatId: z.string().min(1),
    goals: z
      .array(
        z
          .object({
            text: z.string().min(1),
            items: z.array(z.string().min(1)).max(200).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

const answer = z.object({ ok: z.boolean() }).passthrough();

export const goalSet = route({
  method: 'POST',
  path: '/internal/goal',
  body: GoalSetBody,
  result: answer,
});

export const goalGet = route({
  method: 'GET',
  path: '/internal/goal',
  query: z.object({ chatId: z.string() }),
  result: answer,
});
